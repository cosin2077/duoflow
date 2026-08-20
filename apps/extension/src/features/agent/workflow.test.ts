import "fake-indexeddb/auto";

import type { ModelEvent, ModelProvider } from "@web-assist/agent-core";
import {
  AgentRunSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  ProviderProfileSchema,
  type ToolCall,
  ToolCallSchema,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationRepository } from "../../platform/storage/repositories";
import { AgentSupervisor } from "../supervisor/supervisor";
import type { DispatchContext, DispatchResult } from "../tools/dispatcher";
import { AgentWorkflow } from "./workflow";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-workflow-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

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

const pageSnapshot = ToolDefinitionSchema.parse({
  name: "page_snapshot",
  description: "Read the current page",
  parameters: { type: "object", additionalProperties: false },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
});

const browserNavigate = ToolDefinitionSchema.parse({
  name: "browser_navigate",
  description: "Navigate",
  parameters: { type: "object" },
  capability: {
    scope: "browser",
    effect: "reversible-write",
    risk: "medium",
    executor: "background",
    replay: "reconcile",
    permissions: ["tabs"],
  },
});

const enhancedScript = ToolDefinitionSchema.parse({
  name: "enhanced_execute_script",
  description: "Run an explicitly approved user script",
  parameters: { type: "object" },
  capability: {
    scope: "page",
    effect: "external-write",
    risk: "critical",
    executor: "user-script",
    replay: "never",
    permissions: ["userScripts"],
  },
});

function provider(rounds: ModelEvent[][]): ModelProvider {
  let index = 0;
  return {
    profile,
    async *stream(_request, signal) {
      if (signal.aborted) throw new DOMException("aborted", "AbortError");
      for (const event of rounds[index++] ?? []) yield event;
    },
  };
}

function target() {
  return {
    tabId: 7,
    windowId: 2,
    frameId: 0,
    documentId: "document-1",
    url: "https://example.test/article",
    navigationEpoch: 1,
  };
}

describe("AgentWorkflow", () => {
  it("persists a complete conversation and run around a real model round", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const onRunTerminal = vi.fn(async () => undefined);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "页面标题是 Example" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: async () => ({
        ok: false,
        error: { code: "INTERNAL", message: "unused", retryable: false },
      }),
      onRunTerminal,
    });

    const started = await workflow.start({ prompt: "读取页面标题", target: target() });
    await workflow.waitForIdle(started.run.id);
    const snapshot = await workflow.getSnapshot(started.run.id);

    expect(snapshot?.run).toMatchObject({ status: "completed", providerProfileId: "primary" });
    expect(onRunTerminal).toHaveBeenCalledWith(started.run.id, "completed");
    expect(snapshot?.messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: "user", content: "读取页面标题" },
      { role: "assistant", content: "页面标题是 Example" },
    ]);
    await expect(
      database.runEvents
        .where("[runId+sequence]")
        .between([started.run.id, 1], [started.run.id, Number.MAX_SAFE_INTEGER])
        .sortBy("sequence"),
    ).resolves.toMatchObject([
      { type: "created" },
      { type: "started" },
      { type: "model_requested" },
      { type: "model_completed" },
      { type: "completed" },
    ]);
  });

  it("recovers a model-waiting run from its durable transcript after worker restart", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "恢复后继续",
      createdAt: 1,
      updatedAt: 1,
    });
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "恢复后继续",
        messageIds: [message.id],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      [message],
    );
    const interrupted = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "autonomous",
      status: "waiting_model",
      target: target(),
      providerProfileId: profile.id,
      revision: 2,
      eventSequence: 2,
      createdAt: 1,
      updatedAt: 2,
    });
    await database.runs.put(interrupted);
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "已从后台恢复" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: async () => ({
        ok: false,
        error: { code: "INTERNAL", message: "unused", retryable: false },
      }),
    });

    await workflow.recover();
    await workflow.waitForIdle(interrupted.id);

    await expect(workflow.getSnapshot(interrupted.id)).resolves.toMatchObject({
      run: { status: "completed" },
      messages: [{ content: "恢复后继续" }, { content: "已从后台恢复" }],
    });
    await expect(
      database.runEvents.where("runId").equals(interrupted.id).toArray(),
    ).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "runtime_recovered" })]),
    );
  });

  it("replays a dispatched safe read tool and continues after worker restart", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const tool = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "page_snapshot",
      arguments: {},
      capability: pageSnapshot.capability,
      status: "dispatched",
      idempotencyKey: "safe-read",
      createdAt: 1,
      updatedAt: 2,
    });
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "读取页面",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "",
        toolCallIds: [tool.id],
        createdAt: 2,
        updatedAt: 2,
      }),
    ];
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "读取页面",
        messageIds: messages.map(({ id }) => id),
        createdAt: 1,
        updatedAt: 2,
        revision: 2,
      }),
      messages,
    );
    const interrupted = AgentRunSchema.parse({
      id: tool.runId,
      sessionId: createId("session"),
      conversationId,
      mode: "autonomous",
      status: "waiting_tool",
      target: target(),
      activeToolCallId: tool.id,
      providerProfileId: profile.id,
      revision: 3,
      eventSequence: 3,
      createdAt: 1,
      updatedAt: 3,
    });
    await database.runs.put(interrupted);
    await database.toolCalls.put(tool);
    const supervisor = await AgentSupervisor.open(database);
    const dispatchTool = vi.fn(async () => ({
      ok: true as const,
      observation: '{"title":"Recovered"}',
    }));
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "恢复后标题是 Recovered" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [pageSnapshot],
      dispatchTool,
    });

    await workflow.recover();
    await workflow.waitForIdle(interrupted.id);

    expect(dispatchTool).toHaveBeenCalledOnce();
    await expect(workflow.getSnapshot(interrupted.id)).resolves.toMatchObject({
      run: { status: "completed" },
      messages: [
        { role: "user" },
        { role: "assistant" },
        { role: "tool", content: '{"title":"Recovered"}' },
        { role: "assistant", content: "恢复后标题是 Recovered" },
      ],
    });
  });

  it("reconciles an interrupted navigation after its replacement document binds", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const tool = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "browser_navigate",
      arguments: { url: "https://next.example/" },
      capability: browserNavigate.capability,
      status: "dispatched",
      idempotencyKey: "navigate-once",
      createdAt: 1,
      updatedAt: 2,
    });
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "打开下一页",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "",
        toolCallIds: [tool.id],
        createdAt: 2,
        updatedAt: 2,
      }),
    ];
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "打开下一页",
      messageIds: messages.map(({ id }) => id),
      createdAt: 1,
      updatedAt: 2,
      revision: 2,
    });
    await new ConversationRepository(database).save(conversation, messages);
    const rebound = AgentRunSchema.parse({
      id: tool.runId,
      sessionId: createId("session"),
      conversationId,
      mode: "autonomous",
      status: "running",
      target: {
        ...target(),
        documentId: "document-after-navigation",
        url: "https://next.example/",
        navigationEpoch: 2,
      },
      activeToolCallId: tool.id,
      providerProfileId: profile.id,
      revision: 5,
      eventSequence: 5,
      createdAt: 1,
      updatedAt: 5,
    });
    await database.runs.put(rebound);
    await database.toolCalls.put(tool);
    const supervisor = await AgentSupervisor.open(database);
    const dispatchTool = vi.fn();
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "已到下一页" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [browserNavigate],
      dispatchTool,
    });

    await workflow.recoverRun(rebound.id);
    await workflow.waitForIdle(rebound.id);

    expect(dispatchTool).not.toHaveBeenCalled();
    await expect(workflow.getSnapshot(rebound.id)).resolves.toMatchObject({
      run: { status: "completed", target: { documentId: "document-after-navigation" } },
      messages: [
        { role: "user" },
        { role: "assistant" },
        { role: "tool", content: "Navigation reconciled after document binding" },
        { role: "assistant", content: "已到下一页" },
      ],
    });
  });

  it("finalizes a checkpointed terminal assistant response without asking the model twice", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "读取标题",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "标题是 Example",
        createdAt: 2,
        updatedAt: 2,
      }),
    ];
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "读取标题",
        messageIds: messages.map(({ id }) => id),
        createdAt: 1,
        updatedAt: 2,
        revision: 2,
      }),
      messages,
    );
    const interrupted = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "autonomous",
      status: "running",
      target: target(),
      providerProfileId: profile.id,
      revision: 4,
      eventSequence: 4,
      createdAt: 1,
      updatedAt: 4,
    });
    await database.runs.put(interrupted);
    const stream = vi.fn();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({ profile, stream }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    await workflow.recoverRun(interrupted.id);
    await workflow.waitForIdle(interrupted.id);

    expect(stream).not.toHaveBeenCalled();
    await expect(supervisor.getRun(interrupted.id)).resolves.toMatchObject({ status: "completed" });
  });

  it("dispatches page tools and durably checkpoints tool calls and observations", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const dispatchTool = vi.fn(
      async (_call: ToolCall, _context: DispatchContext): Promise<DispatchResult> => ({
        ok: true,
        observation: '{"title":"Example"}',
      }),
    );
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "tool-call", id: "provider-tool-1", name: "page_snapshot", arguments: {} },
            { type: "finish", reason: "tool_calls" },
          ],
          [
            { type: "text", delta: "标题为 Example" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [pageSnapshot],
      dispatchTool,
    });

    const started = await workflow.start({ prompt: "读取标题", target: target() });
    await workflow.waitForIdle(started.run.id);
    const snapshot = await workflow.getSnapshot(started.run.id);

    expect(dispatchTool).toHaveBeenCalledOnce();
    expect(dispatchTool).toHaveBeenCalledWith(
      expect.objectContaining({ name: "page_snapshot", status: "planned" }),
      { mode: "autonomous", site: "https://example.test/article", target: target() },
    );
    expect(snapshot?.messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    await expect(
      database.toolCalls.where("runId").equals(started.run.id).first(),
    ).resolves.toMatchObject({
      name: "page_snapshot",
      status: "committed",
      observation: '{"title":"Example"}',
    });
    expect(snapshot?.run.status).toBe("completed");
  });

  it("pauses a critical tool until trusted UI grants and resumes the exact call", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const dispatchTool = vi.fn(
      async (_call: ToolCall, _context: DispatchContext): Promise<DispatchResult> => ({
        ok: true,
        observation: "script completed",
      }),
    );
    const modelProvider = provider([
      [
        {
          type: "tool-call",
          id: "critical-tool-1",
          name: "enhanced_execute_script",
          arguments: { world: "MAIN", code: "document.title" },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "脚本已完成" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => modelProvider,
      tools: [enhancedScript],
      dispatchTool,
      requiresToolApproval: async () => true,
      authorizeTool: async (call) =>
        ToolCallSchema.parse({
          ...call,
          approvalGrantId: createId("grant"),
          status: "approved",
          updatedAt: 20,
        }),
    });

    const started = await workflow.start({ prompt: "运行脚本", target: target() });
    await workflow.waitForIdle(started.run.id);

    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "paused" },
    });
    await expect(workflow.getPendingApproval(started.run.id)).resolves.toMatchObject({
      name: "enhanced_execute_script",
      arguments: { world: "MAIN", code: "document.title" },
      status: "planned",
    });
    expect(dispatchTool).not.toHaveBeenCalled();

    await workflow.resolveApproval(started.run.id, "approve");
    await workflow.waitForIdle(started.run.id);

    expect(dispatchTool).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "enhanced_execute_script",
        status: "approved",
        approvalGrantId: expect.stringMatching(/^grant_/),
      }),
      expect.objectContaining({ site: "https://example.test/article" }),
    );
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "completed" },
      messages: [
        { role: "user" },
        { role: "assistant" },
        { role: "tool", content: "script completed" },
        { role: "assistant", content: "脚本已完成" },
      ],
    });
  });

  it("records a rejected critical tool and continues without dispatching it", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const dispatchTool = vi.fn();
    const modelProvider = provider([
      [
        {
          type: "tool-call",
          id: "critical-tool-2",
          name: "enhanced_execute_script",
          arguments: { world: "MAIN", code: "document.title" },
        },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "已取消该操作" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => modelProvider,
      tools: [enhancedScript],
      dispatchTool,
      requiresToolApproval: async () => true,
      authorizeTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "运行脚本", target: target() });
    await workflow.waitForIdle(started.run.id);
    await workflow.resolveApproval(started.run.id, "reject");
    await workflow.waitForIdle(started.run.id);

    expect(dispatchTool).not.toHaveBeenCalled();
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "completed" },
      messages: expect.arrayContaining([
        expect.objectContaining({ role: "tool", content: "用户拒绝了此工具调用" }),
      ]),
    });
  });
});
