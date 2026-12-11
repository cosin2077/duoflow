import "fake-indexeddb/auto";

import type { ModelProvider } from "@duoflow/agent-core";
import { CanonicalMessageSchema, createId, ProviderProfileSchema } from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { SubAgentRunRepository } from "../../platform/storage/repositories";
import type { RegisteredTool } from "../tools/registry";
import { createSubAgentRunner } from "./sub-agent";
import { defineTool, objectParameters } from "./tool-definition";

const profile = ProviderProfileSchema.parse({
  id: "sub-agent",
  name: "Sub Agent",
  kind: "openai-compatible",
  baseUrl: "https://api.example.test/v1",
  model: "research-model",
  apiKey: "test-key",
});

const databases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function pendingProvider(onSignal: (signal: AbortSignal) => void): ModelProvider {
  return {
    profile,
    async *stream(_request, signal) {
      onSignal(signal);
      yield { type: "text", delta: "等待子任务结束" };
      await new Promise<void>((_resolve, reject) => {
        const abort = () =>
          reject(signal.reason ?? new DOMException("Sub-agent stopped", "AbortError"));
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
      yield { type: "finish", reason: "stop" };
    },
  };
}

describe("createSubAgentRunner", () => {
  it("keeps one private model session ID across child-agent turns", async () => {
    const requests: string[] = [];
    const provider: ModelProvider = {
      profile,
      async *stream(request) {
        requests.push(request.sessionId ?? "");
        if (requests.length === 1) {
          yield { type: "tool-call", id: "call-1", name: "get_page_text", arguments: {} };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        yield { type: "text", delta: "完成" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const readTool: RegisteredTool = {
      definition: defineTool("get_page_text", "读取页面正文", objectParameters({}), {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
        runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
      }),
      execute: vi.fn(async () => ({ observation: "页面内容" })),
    };
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () => provider,
      resolveTool: (name) => (name === "get_page_text" ? readTool : undefined),
    });

    await expect(
      runner({ task: "读取页面", maxRounds: 2, timeoutSeconds: 30 }, new AbortController().signal, {
        site: "https://example.test",
        conversationId: "parent-conversation",
      }),
    ).resolves.toBe("完成");

    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatch(/^session_/u);
    expect(requests[1]).toBe(requests[0]);
    expect(requests[0]).not.toBe("parent-conversation");
  });

  it("holds delegated page resource leases until the child agent finishes", async () => {
    const release = vi.fn();
    const provider: ModelProvider = {
      profile,
      async *stream() {
        yield { type: "text", delta: "完成" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () => provider,
      resolveTool: () => undefined,
      validateResourceRefs: async (refs) => refs,
      retainResourceRefs: async () => release,
    });
    await expect(
      runner(
        { task: "分析", resourceRefs: ["snapshot_1"], maxRounds: 1, timeoutSeconds: 30 },
        new AbortController().signal,
        { site: "https://example.test", conversationId: "conversation-1" },
      ),
    ).resolves.toBe("完成");
    expect(release).toHaveBeenCalledTimes(1);
  });
  it("runs a read-only tool loop before returning the research conclusion", async () => {
    const execute = vi.fn(async () => ({ observation: "页面正文：扩展状态已持久化" }));
    const readTool: RegisteredTool = {
      definition: defineTool("get_page_text", "读取页面正文", objectParameters({}), {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
        runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
      }),
      execute,
    };
    let round = 0;
    const provider: ModelProvider = {
      profile,
      async *stream(request) {
        round += 1;
        expect(request.tools.map(({ name }) => name)).toContain("get_page_text");
        if (round === 1) {
          yield { type: "tool-call", id: "call-1", name: "get_page_text", arguments: {} };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        const toolMessage = request.messages.at(-1);
        expect(toolMessage).toMatchObject({ role: "tool" });
        expect(String(toolMessage?.content)).toBe("页面正文：扩展状态已持久化");
        yield { type: "text", delta: "结论：任务状态可恢复。" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const loadProvider = vi.fn(async () => profile);
    const runner = createSubAgentRunner({
      loadProvider,
      createProvider: () => provider,
      resolveTool: (name) => (name === "get_page_text" ? readTool : undefined),
    });
    const target = {
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/article",
    };

    await expect(
      runner(
        { task: "判断当前页面任务状态", maxRounds: 50, timeoutSeconds: 900 },
        new AbortController().signal,
        {
          site: target.url,
          target,
        },
      ),
    ).resolves.toBe("结论：任务状态可恢复。");
    expect(loadProvider).toHaveBeenCalledWith(target.url);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ name: "get_page_text" }), {
      readOnly: true,
      source: "subagent",
      surface: "subagent",
      site: target.url,
      sessionId: expect.stringMatching(/^session_/u),
      signal: expect.any(AbortSignal),
      target,
    });
  });

  it("honors the requested sub-agent turn limit", async () => {
    let rounds = 0;
    const execute = vi.fn(async () => ({ observation: "继续分析" }));
    const readTool: RegisteredTool = {
      definition: defineTool("get_page_text", "读取页面正文", objectParameters({}), {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
        runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
      }),
      execute,
    };
    const provider: ModelProvider = {
      profile,
      async *stream() {
        rounds += 1;
        yield { type: "text", delta: `第 ${rounds} 轮` };
        yield {
          type: "tool-call",
          id: `call-${rounds}`,
          name: "get_page_text",
          arguments: {},
        };
        yield { type: "finish", reason: "tool_calls" };
      },
    };
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () => provider,
      resolveTool: (name) => (name === "get_page_text" ? readTool : undefined),
    });

    const output = await runner(
      { task: "持续分析", maxRounds: 3, timeoutSeconds: 300 },
      new AbortController().signal,
      { site: "https://example.test" },
    );

    expect(rounds).toBe(3);
    expect(output).toContain("[子任务未完整结束：turn-limit]");
  });

  it("validates delegated refs before starting and forwards the validated scope", async () => {
    const execute = vi.fn(async () => ({ observation: "已读取授权内容" }));
    const readTool: RegisteredTool = {
      definition: defineTool("get_page_text", "读取页面正文", objectParameters({}), {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
        runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
      }),
      execute,
    };
    const validateResourceRefs = vi.fn(async (refs: readonly string[]) =>
      refs.map((ref) => `${ref}_validated`),
    );
    const provider: ModelProvider = {
      profile,
      async *stream(request) {
        if (request.messages.at(-1)?.role === "user") {
          yield { type: "tool-call", id: "call-refs", name: "get_page_text", arguments: {} };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        yield { type: "text", delta: "授权范围读取完成" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () => provider,
      resolveTool: (name) => (name === "get_page_text" ? readTool : undefined),
      validateResourceRefs,
    });
    const target = {
      tabId: 8,
      frameId: 0,
      documentId: "document-2",
      url: "https://example.test/article",
    };

    await expect(
      runner(
        {
          task: "读取授权内容",
          resourceRefs: ["snapshot_parent"],
          maxRounds: 3,
          timeoutSeconds: 30,
        },
        new AbortController().signal,
        { site: target.url, target },
      ),
    ).resolves.toBe("授权范围读取完成");
    expect(validateResourceRefs).toHaveBeenCalledWith(
      ["snapshot_parent"],
      expect.objectContaining({ target }),
    );
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ name: "get_page_text" }),
      expect.objectContaining({
        readOnly: true,
        subagentResourceRefs: ["snapshot_parent_validated"],
      }),
    );
  });

  it("fails closed when delegated resource validation rejects the scope", async () => {
    const providerFactory = vi.fn(
      (input: typeof profile): ModelProvider => ({
        profile: input,
        async *stream() {
          yield { type: "finish", reason: "stop" };
        },
      }),
    );
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: providerFactory,
      resolveTool: () => undefined,
      validateResourceRefs: vi.fn(async () => {
        throw new Error("resource_scope_denied");
      }),
    });

    await expect(
      runner(
        {
          task: "读取未授权内容",
          resourceRefs: ["snapshot_unknown"],
          maxRounds: 3,
          timeoutSeconds: 30,
        },
        new AbortController().signal,
        { site: "https://example.test/article" },
      ),
    ).rejects.toThrow("resource_scope_denied");
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it("reuses a completed result for the same call and rejects changed request arguments", async () => {
    const database = new DuoFlowDatabase(`sub-agent-${crypto.randomUUID()}`);
    databases.push(database);
    const archive = new SubAgentRunRepository(database);
    const stream = vi.fn(async function* () {
      yield { type: "text" as const, delta: "完成" };
      yield { type: "finish" as const, reason: "stop" as const };
    });
    const provider: ModelProvider = { profile, stream };
    const createProvider = vi.fn(() => provider);
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider,
      resolveTool: () => undefined,
      archive,
    });
    const context = {
      site: "https://example.test",
      conversationId: createId("conversation"),
      parentRunId: createId("run"),
      toolCallId: createId("tool"),
    };
    const input = { task: "研究当前页面", maxRounds: 2, timeoutSeconds: 30 };

    await expect(runner(input, new AbortController().signal, context)).resolves.toBe("完成");
    await expect(runner(input, new AbortController().signal, context)).resolves.toBe("完成");
    await expect(
      runner({ ...input, task: "研究另一个页面" }, new AbortController().signal, context),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });

    expect(stream).toHaveBeenCalledTimes(1);
    expect(createProvider).toHaveBeenCalledTimes(1);
    await expect(archive.get(context.conversationId, context.toolCallId)).resolves.toMatchObject({
      status: "completed",
      summary: "完成",
      requestFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
      messages: expect.arrayContaining([
        expect.objectContaining({ role: "assistant", traceDurationMs: expect.any(Number) }),
      ]),
    });
  });

  it("recovers an interrupted tool call before resuming a persisted transcript", async () => {
    const database = new DuoFlowDatabase(`sub-agent-${crypto.randomUUID()}`);
    databases.push(database);
    const archive = new SubAgentRunRepository(database);
    const ownerConversationId = createId("conversation");
    const transcriptConversationId = createId("conversation");
    const toolCallId = createId("tool");
    const parentRunId = createId("run");
    const task = "研究当前页面";
    const interruptedCallId = createId("tool");
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: transcriptConversationId,
        role: "system",
        content: "private prompt",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: transcriptConversationId,
        role: "user",
        content: task,
        createdAt: 2,
        updatedAt: 2,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: transcriptConversationId,
        role: "assistant",
        content: "正在读取页面",
        toolCalls: [{ id: interruptedCallId, name: "get_page_text", arguments: {} }],
        status: "streaming",
        createdAt: 3,
        updatedAt: 3,
      }),
    ];
    await archive.save({
      ownerConversationId,
      parentRunId,
      toolCallId,
      runId: createId("run"),
      sessionId: createId("session"),
      task,
      status: "running",
      stopReason: "",
      summary: "",
      artifactRefs: [],
      messages,
      startedAt: 1,
    });
    let calls = 0;
    const provider: ModelProvider = {
      profile,
      async *stream(request) {
        calls += 1;
        expect(request.messages).toContainEqual(
          expect.objectContaining({
            role: "tool",
            toolResult: expect.objectContaining({
              toolCallId: interruptedCallId,
              status: "failed",
            }),
          }),
        );
        yield { type: "text", delta: "恢复完成" };
        yield { type: "finish", reason: "stop" };
      },
    };
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () => provider,
      resolveTool: () => undefined,
      archive,
    });

    await expect(
      runner({ task, maxRounds: 2, timeoutSeconds: 30 }, new AbortController().signal, {
        site: "https://example.test",
        conversationId: ownerConversationId,
        parentRunId,
        toolCallId,
      }),
    ).resolves.toBe("恢复完成");
    expect(calls).toBe(1);
    await expect(archive.get(ownerConversationId, toolCallId)).resolves.toMatchObject({
      status: "completed",
      summary: "恢复完成",
      messages: expect.arrayContaining([
        expect.objectContaining({ role: "assistant", status: "aborted" }),
      ]),
    });
  });

  it("aborts a running child with its parent and releases delegated page resources", async () => {
    const controller = new AbortController();
    const release = vi.fn();
    const terminal = vi.fn();
    let childSignal: AbortSignal | undefined;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () =>
        pendingProvider((signal) => {
          childSignal = signal;
          markStarted();
        }),
      resolveTool: () => undefined,
      retainResourceRefs: async () => release,
      onRunTerminal: terminal,
    });

    const result = runner(
      {
        task: "等待并取消只读子任务",
        resourceRefs: ["snapshot_parent"],
        maxRounds: 2,
        timeoutSeconds: 30,
      },
      controller.signal,
      { site: "https://example.test" },
    );
    await started;
    controller.abort(new DOMException("Parent stopped", "AbortError"));

    await expect(result).rejects.toBeTruthy();
    expect(childSignal?.aborted).toBe(true);
    expect(terminal).toHaveBeenCalledWith(expect.any(String), "cancelled");
    expect(release).toHaveBeenCalledOnce();
  });

  it("stops the provider and releases the child when its own deadline expires", async () => {
    const release = vi.fn();
    const terminal = vi.fn();
    let childSignal: AbortSignal | undefined;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () =>
        pendingProvider((signal) => {
          childSignal = signal;
          markStarted();
        }),
      resolveTool: () => undefined,
      retainResourceRefs: async () => release,
      onRunTerminal: terminal,
    });

    const result = runner(
      {
        task: "等待子任务超时",
        resourceRefs: ["snapshot_parent"],
        maxRounds: 2,
        timeoutSeconds: 1,
      },
      new AbortController().signal,
      { site: "https://example.test" },
    );
    await started;

    await expect(result).rejects.toBeTruthy();
    expect(childSignal?.aborted).toBe(true);
    expect(terminal).toHaveBeenCalledWith(expect.any(String), "cancelled");
    expect(release).toHaveBeenCalledOnce();
  });

  it("aborts an in-flight child tool and releases its resources when its deadline expires", async () => {
    const release = vi.fn();
    const terminal = vi.fn();
    let toolSignal: AbortSignal | undefined;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const provider: ModelProvider = {
      profile,
      async *stream() {
        yield { type: "tool-call", id: "child-tool-call", name: "get_page_text", arguments: {} };
        yield { type: "finish", reason: "tool_calls" };
      },
    };
    const readTool: RegisteredTool = {
      definition: defineTool("get_page_text", "读取页面正文", objectParameters({}), {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
        runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
      }),
      async execute(_call, context) {
        toolSignal = context.signal;
        markStarted();
        if (!context.signal) throw new Error("Child tool did not receive its execution signal");
        await new Promise<void>((_resolve, reject) => {
          const abort = () =>
            reject(context.signal?.reason ?? new DOMException("Child tool stopped", "AbortError"));
          if (context.signal?.aborted) abort();
          else context.signal?.addEventListener("abort", abort, { once: true });
        });
        return { observation: "不应在期限后返回" };
      },
    };
    const runner = createSubAgentRunner({
      loadProvider: async () => profile,
      createProvider: () => provider,
      resolveTool: (name) => (name === "get_page_text" ? readTool : undefined),
      retainResourceRefs: async () => release,
      onRunTerminal: terminal,
    });

    const result = runner(
      {
        task: "等待只读工具并取消",
        resourceRefs: ["snapshot_parent"],
        maxRounds: 2,
        timeoutSeconds: 1,
      },
      new AbortController().signal,
      {
        site: "https://example.test",
        target: { tabId: 7, frameId: 0, documentId: "doc-1", url: "https://example.test" },
      },
    );
    await started;

    await expect(result).rejects.toBeTruthy();
    expect(toolSignal?.aborted).toBe(true);
    expect(terminal).toHaveBeenCalledWith(expect.any(String), "cancelled");
    expect(release).toHaveBeenCalledOnce();
  });

  it("passes requested model and reasoningEffort to provider and runAgent, falling back to parent reasoningEffort", async () => {
    const receivedRequests: Array<{ reasoningEffort?: string }> = [];
    const loadProvider = vi.fn(
      async (_site: string, options?: { model?: string; conversationId?: string }) => ({
        ...profile,
        model: options?.model ?? profile.model,
      }),
    );
    const resolveReasoningEffort = vi.fn(async () => "medium" as const);
    const runner = createSubAgentRunner({
      loadProvider,
      resolveReasoningEffort,
      createProvider: (resolvedProfile) => ({
        profile: resolvedProfile,
        async *stream(request) {
          receivedRequests.push({
            ...(request.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: request.reasoningEffort }),
          });
          yield { type: "text", delta: `using ${resolvedProfile.model}` };
          yield { type: "finish", reason: "stop" };
        },
      }),
      resolveTool: () => undefined,
    });

    const convId = createId("conversation");
    const explicit = await runner(
      {
        task: "深度分析",
        model: "gpt-5.4",
        reasoningEffort: "high",
        maxRounds: 2,
        timeoutSeconds: 30,
      },
      new AbortController().signal,
      { site: "https://example.test", conversationId: convId },
    );
    expect(explicit).toBe("using gpt-5.4");
    expect(loadProvider).toHaveBeenCalledWith("https://example.test", {
      model: "gpt-5.4",
      conversationId: convId,
    });
    expect(receivedRequests[0]).toEqual({ reasoningEffort: "high" });

    const inherited = await runner(
      {
        task: "继承父会话思考强度",
        maxRounds: 2,
        timeoutSeconds: 30,
      },
      new AbortController().signal,
      { site: "https://example.test", conversationId: convId },
    );
    expect(inherited).toBe(`using ${profile.model}`);
    expect(receivedRequests[1]).toEqual({ reasoningEffort: "medium" });
  });
});
