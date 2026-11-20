import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import "fake-indexeddb/auto";

import { runInNewContext } from "node:vm";
import type { ModelProvider } from "@web-assist/agent-core";
import {
  AgentBehaviorSettingsSchema,
  AgentRunSchema,
  CanonicalMessageSchema,
  createId,
  ProviderProfileSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { MemoryService } from "../research/memory";
import { createFailureReflector } from "./failure-reflection";

const upstreamSource = (await tryReadUpstreamFile())?.toString("utf8") ?? "";

function extractFunction(source: string, name: string): string {
  const match = new RegExp(`^  function ${name}\\b`, "mu").exec(source);
  if (match?.index === undefined) throw new Error(`上游函数 ${name} 不存在`);
  const start = match.index;
  const bodyStart = source.indexOf("{", start);
  if (bodyStart < 0) throw new Error(`上游函数 ${name} 缺少函数体`);
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = bodyStart; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === "{") depth += 1;
    else if (character === "}" && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`上游函数 ${name} 括号未闭合`);
}

const upstreamShouldReflectOnFailure = (
  upstreamSource
    ? runInNewContext(`(${extractFunction(upstreamSource, "shouldReflectOnFailure")})`)
    : () => false
) as (errorMessage: unknown) => boolean;
const upstreamFormatRecentApiMessages = (
  upstreamSource
    ? runInNewContext(`(${extractFunction(upstreamSource, "formatRecentApiMessages")})`)
    : () => ""
) as (messages: Array<Record<string, unknown>>, limit: number, maxChars?: number) => string;

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "agent-model",
  apiKey: "secret",
});

function fixture() {
  const database = new WebAssistDatabase(`failure-reflection-${crypto.randomUUID()}`);
  databases.push(database);
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: "failed",
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "document-1",
      url: "https://docs.example.test/article",
    },
    revision: 2,
    eventSequence: 2,
    createdAt: 1,
    updatedAt: 2,
  });
  const messages = [
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: run.conversationId,
      role: "user",
      content: "提交页面表单",
      createdAt: 1,
      updatedAt: 1,
    }),
  ];
  return { database, run, messages };
}

function providerReturning(content: string): ModelProvider {
  return {
    profile,
    async *stream() {
      yield { type: "text" as const, delta: content };
      yield { type: "finish" as const, reason: "stop" };
    },
  };
}

describe.skipIf(!upstreamSource)("failure reflection", () => {
  it("skips reflection while disabled and for transient failures", async () => {
    const { database, run, messages } = fixture();
    const createProvider = vi.fn(() =>
      providerReturning(
        '{"scope":"global","skip":false,"title":"参数错误","cause":"字段遗漏","prevention":"提交前校验"}',
      ),
    );
    const memories = new MemoryService(database, () => 10);
    const disabled = createFailureReflector({
      memories,
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: false }),
      createProvider,
    });
    await disabled(run, messages, "字段不存在", profile);
    const enabled = createFailureReflector({
      memories,
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider,
    });
    await enabled(run, messages, "HTTP 503", profile);

    expect(createProvider).not.toHaveBeenCalled();
    await expect(database.memories.count()).resolves.toBe(0);
  });

  it("matches the current userscript transient-failure gate", async () => {
    const { database, run, messages } = fixture();
    const createProvider = vi.fn(() => providerReturning('{"skip":true}'));
    const reflector = createFailureReflector({
      memories: new MemoryService(database, () => 10),
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider,
    });
    const cases = [
      "",
      "AbortError: operation cancelled",
      "The request was aborted",
      "用户主动停止任务",
      "用户已中止",
      "HTTP 401 unauthorized",
      "HTTP 403 forbidden",
      "HTTP 429 rate limited",
      "HTTP 500 internal error",
      "HTTP 503 unavailable",
      "请求超时",
      "未收到首个数据",
      "网络错误",
      "请求失败",
      "CORS policy denied",
      "Failed to fetch",
      "fetch failed",
      "network error",
      "ECONNRESET",
      "timed out",
      "socket hang up",
      "HTTP 400 malformed request",
      "HTTP 404 not found",
      "目标元素不存在",
    ];
    let expectedProviderCalls = 0;

    for (const errorMessage of cases) {
      const shouldReflect = upstreamShouldReflectOnFailure(errorMessage);
      if (shouldReflect) expectedProviderCalls += 1;
      await reflector(run, messages, errorMessage, profile);
      expect(createProvider).toHaveBeenCalledTimes(expectedProviderCalls);
    }

    await expect(database.memories.count()).resolves.toBe(0);
  });

  it("projects failure-reflection history like the current userscript", async () => {
    const { database, run } = fixture();
    const transcript = Array.from({ length: 14 }, (_, index) =>
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: run.conversationId,
        role: index % 2 === 0 ? "user" : "assistant",
        content: `message-${index}: ${"content ".repeat(index === 13 ? 120 : 2)}`,
        ...(index % 2 === 1 ? { reasoning: `private reasoning ${index}` } : {}),
        createdAt: index + 1,
        updatedAt: index + 1,
      }),
    );
    const expected = upstreamFormatRecentApiMessages(
      transcript.map((message) => ({
        role: message.role,
        content: message.content,
        reasoning_content: message.reasoning,
      })),
      12,
    );
    let capturedMessages: Parameters<ModelProvider["stream"]>[0]["messages"] | undefined;
    const provider: ModelProvider = {
      profile,
      async *stream(request) {
        capturedMessages = request.messages;
        yield { type: "text", delta: '{"skip":true}' };
        yield { type: "finish", reason: "stop" };
      },
    };
    const reflector = createFailureReflector({
      memories: new MemoryService(database, () => 10),
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider: () => provider,
    });

    await reflector(run, transcript, "页面提交未成功", profile);

    const userMessage = capturedMessages?.find((message) => message.role === "user");
    const prompt = typeof userMessage?.content === "string" ? userMessage.content : "";
    const projected = prompt.split("失败轨迹：\n")[1]?.split("\n\n错误：")[0];
    expect(projected).toBe(expected);
    expect(projected).not.toContain("private reasoning");
  });

  it("stores one sanitized site lesson per failed run", async () => {
    const { database, run, messages } = fixture();
    const memories = new MemoryService(database, () => 10);
    const reflector = createFailureReflector({
      memories,
      loadSettings: async () =>
        AgentBehaviorSettingsSchema.parse({
          reasoningBankEnabled: true,
          autoSteeringModel: "judge-model",
        }),
      createProvider: (selected) => {
        expect(selected.model).toBe("judge-model");
        return providerReturning(
          '{"scope":"site","skip":false,"title":"<b>定位过期</b>","cause":"页面更新后仍使用旧索引","prevention":"每次操作前重新获取快照\\n并核对目标"}',
        );
      },
    });

    await reflector(run, messages, "目标元素不存在", profile);
    await reflector(run, messages, "目标元素不存在", profile);

    await expect(database.memories.toArray()).resolves.toMatchObject([
      {
        scope: "site",
        site: "docs.example.test",
        content:
          "[自动失败经验] 定位过期：页面更新后仍使用旧索引：每次操作前重新获取快照 并核对目标",
        provenance: `reasoning-bank:${run.id}`,
      },
    ]);
  });

  it("keeps failure reflection deduplication after its source entry is compacted", async () => {
    const { database, run, messages } = fixture();
    const provenance = `reasoning-bank:${run.id}`;
    const memories = new MemoryService(database, () => 10);
    await memories.remember({
      scope: "site",
      site: "docs.example.test",
      content: "较早的失败经验。".repeat(200),
      provenance,
    });
    await memories.remember({
      scope: "site",
      site: "docs.example.test",
      content: "中期站点经验。".repeat(260),
      provenance: "middle experience",
    });
    await memories.remember({
      scope: "site",
      site: "docs.example.test",
      content: "近期站点经验。".repeat(280),
      provenance: "recent experience",
    });
    const createProvider = vi.fn(() => providerReturning("{}"));
    const reflector = createFailureReflector({
      memories,
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider,
    });

    await reflector(run, messages, "失败仍然存在", profile);

    expect(createProvider).not.toHaveBeenCalled();
    await expect(memories.relevantTo("https://docs.example.test/")).resolves.toContainEqual(
      expect.objectContaining({
        provenance: "automatic-memory-compaction",
        compactedProvenance: expect.arrayContaining([provenance]),
      }),
    );
  });

  it("defaults an omitted reflection scope to the current site", async () => {
    const { database, run, messages } = fixture();
    const reflector = createFailureReflector({
      memories: new MemoryService(database, () => 10),
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider: () =>
        providerReturning(
          '{"skip":false,"title":"定位过期","cause":"复用旧索引","prevention":"重新获取快照"}',
        ),
    });

    await reflector(run, messages, "目标元素不存在", profile);

    await expect(database.memories.toArray()).resolves.toMatchObject([
      { scope: "site", site: "docs.example.test" },
    ]);
  });

  it("redacts provider credentials and bearer tokens before persisting a lesson", async () => {
    const { database, run, messages } = fixture();
    const memories = new MemoryService(database, () => 10);
    const reflector = createFailureReflector({
      memories,
      loadSettings: async () => AgentBehaviorSettingsSchema.parse({ reasoningBankEnabled: true }),
      createProvider: () =>
        providerReturning(
          '{"scope":"global","skip":false,"title":"凭据泄漏","cause":"复述 sensitive-provider-key","prevention":"不要保存 Bearer abc.def.ghi"}',
        ),
    });

    await reflector(
      run,
      messages,
      "工具失败",
      ProviderProfileSchema.parse({
        ...profile,
        apiKey: "sensitive-provider-key",
        customHeaders: { "x-service-token": "secondary-secret" },
      }),
    );

    const stored = await database.memories.toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.content).toBe(
      "[自动失败经验] 凭据泄漏：复述 [redacted]：不要保存 [redacted]",
    );
    expect(stored[0]?.content).not.toContain("sensitive-provider-key");
    expect(stored[0]?.content).not.toContain("abc.def.ghi");
  });
});
