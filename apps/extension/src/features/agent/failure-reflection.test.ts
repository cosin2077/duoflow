import "fake-indexeddb/auto";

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

describe("failure reflection", () => {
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
