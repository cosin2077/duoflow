import "fake-indexeddb/auto";

import type { ModelEvent, ModelProvider } from "@web-assist/agent-core";
import {
  AgentRunSchema,
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  type MessageId,
  ProviderProfileSchema,
  ResearchAnchorRecordSchema,
  type ToolCall,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import {
  ConversationAutomationRepository,
  ConversationRepository,
} from "../../platform/storage/repositories";
import { ArtifactService } from "../artifacts/service";
import { AgentSupervisor } from "../supervisor/supervisor";
import type { DispatchContext, DispatchResult } from "../tools/dispatcher";
import { ModelCapabilityRepository } from "./model-capabilities";
import { MultimodalFallback } from "./multimodal-fallback";
import { RunQueueRepository } from "./run-queue";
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
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
});

const browserNavigate = ToolDefinitionSchema.parse({
  name: "navigate",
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
  runtime: { outputTrust: "trusted-status", timeoutMs: 60_000, surfaces: ["agent"] },
});

const enhancedScript = ToolDefinitionSchema.parse({
  name: "run_js",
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
  runtime: { outputTrust: "page", timeoutMs: 180_000, surfaces: ["agent"] },
});
const pageSnapshotDigest = await toolDefinitionDigest(pageSnapshot);
const browserNavigateDigest = await toolDefinitionDigest(browserNavigate);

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
  it("uses the current execution setting for new runs and drafts", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({ executionMode: "read_only" }),
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "只读完成" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "读取页面", target: target() });
    const draft = await workflow.createDraft(target());

    expect(started.run.mode).toBe("read_only");
    expect(draft.run.mode).toBe("read_only");
    await workflow.waitForIdle(started.run.id);
  });

  it("persists a user stop freeze and aborted event before aborting the active model stream", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let entered = false;
    let stateAtAbort: unknown;
    let eventAtAbort: unknown;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream(_request, signal) {
          entered = true;
          yield { type: "text" as const, delta: "处理中" };
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                void Promise.all([
                  database.conversationAutomationStates.toArray(),
                  database.runEvents.toArray(),
                ]).then(([states, events]) => {
                  stateAtAbort = states[0];
                  eventAtAbort = events.find((event) => event.type === "aborted");
                  resolve();
                });
              },
              { once: true },
            );
          });
          throw new DOMException("aborted", "AbortError");
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "执行任务", target: target() });
    await vi.waitFor(() => expect(entered).toBe(true));

    await workflow.stop(started.run.id, { kind: "user", code: "USER_STOPPED" });

    expect(stateAtAbort).toMatchObject({
      conversationId: started.conversation.id,
      frozen: true,
      stopCode: "USER_STOPPED",
    });
    expect(eventAtAbort).toMatchObject({
      runId: started.run.id,
      type: "aborted",
      payload: { kind: "user", code: "USER_STOPPED" },
    });
  });

  it("records a programmatic stop without freezing conversation automation", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let entered = false;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream(_request, signal) {
          entered = true;
          yield { type: "text" as const, delta: "处理中" };
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          throw new DOMException("aborted", "AbortError");
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "执行任务", target: target() });
    await vi.waitFor(() => expect(entered).toBe(true));

    await workflow.stop(started.run.id, { kind: "programmatic", code: "CLAIM_LOST" });

    await expect(
      database.conversationAutomationStates.get(started.conversation.id),
    ).resolves.toBeUndefined();
    await expect(
      database.runEvents.where("runId").equals(started.run.id).sortBy("sequence"),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "aborted",
          payload: { kind: "programmatic", code: "CLAIM_LOST" },
        }),
      ]),
    );
  });

  it("keeps automatic queue recovery frozen until an explicit user resume", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let modelCalls = 0;
    const options = {
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          modelCalls += 1;
          yield { type: "text" as const, delta: `回答 ${modelCalls}` };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    };
    const first = new AgentWorkflow(options);
    const started = await first.start({ prompt: "初始任务", target: target() });
    await first.waitForIdle(started.run.id);
    await new RunQueueRepository(database).enqueue(started.conversation.id, "自动续跑任务");
    await new ConversationAutomationRepository(database).freeze(
      started.conversation.id,
      "USER_STOPPED",
    );

    const recovered = new AgentWorkflow(options);
    await recovered.recover();

    expect(modelCalls).toBe(1);
    await expect(recovered.listQueuedInstructions(started.run.id)).resolves.toHaveLength(1);

    await recovered.resumeAutomation(started.conversation.id);
    await recovered.recover();
    await vi.waitFor(() => expect(modelCalls).toBe(2));
  });

  it("persists a caller-provided conversation ID for the initial run", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => provider([[{ type: "finish", reason: "stop" }]]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const conversationId = createId("conversation");

    const started = await workflow.start({
      prompt: "使用已有草稿启动",
      target: target(),
      conversationId,
    });
    await workflow.waitForIdle(started.run.id);

    expect(started).toMatchObject({
      run: { conversationId },
      conversation: { id: conversationId },
      messages: [expect.objectContaining({ conversationId })],
    });
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { conversationId },
      conversation: { id: conversationId },
    });
  });

  it("persists a fallback description through the real workflow aggregate", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const artifacts = new ArtifactService(database, () => 10);
    const artifact = await artifacts.create({
      kind: "file",
      mimeType: "image/png",
      blob: new Blob(["image"], { type: "image/png" }),
    });
    const conversations = new ConversationRepository(database);
    const fallback = new MultimodalFallback({
      capabilities: new ModelCapabilityRepository(database, () => 20),
      getArtifact: (id) => artifacts.get(id),
      describeImage: async () => ({ ok: true, text: "页面显示一张数据仪表盘" }),
      saveDescriptions: (messageId, descriptions, signal) =>
        conversations.saveArtifactDescriptions(messageId, descriptions, 20, signal).then(() => {}),
    });
    let attempts = 0;
    const requests: Array<Parameters<ModelProvider["stream"]>[0]> = [];
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream(request) {
          requests.push(request);
          attempts += 1;
          if (attempts === 1) throw new Error("This model does not support image input");
          yield { type: "text", delta: "已理解附件" };
          yield { type: "finish", reason: "stop" };
        },
      }),
      prepareModelMessages: async (messages, context) => {
        const prepared = await fallback.prepare(messages, context);
        return prepared.map((message) => ({
          role: message.role,
          content:
            message.modelArtifactIds.length === 0
              ? message.content
              : [
                  { type: "text" as const, text: message.content },
                  { type: "image" as const, mediaType: "image/png", data: "aW1hZ2U=" },
                ],
        }));
      },
      recoverModelInput: async (error, messages, context) => {
        return (await fallback.recover(error, messages, context))?.messages;
      },
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({
      prompt: "分析附件",
      target: target(),
      artifactIds: [artifact.id],
    });
    await workflow.waitForIdle(started.run.id);

    const snapshot = await workflow.getSnapshot(started.run.id);
    expect(requests).toHaveLength(2);
    expect(snapshot?.run.status).toBe("completed");
    expect(requests[1]?.messages[0]?.content).toContain("页面显示一张数据仪表盘");
    expect(snapshot?.messages[0]).toMatchObject({
      artifactDescriptions: { [artifact.id]: "页面显示一张数据仪表盘" },
    });
    expect(snapshot?.conversation.revision).toBe(3);
  });

  it("reports a failed run to the failure reflection hook exactly once", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const reflectOnFailure = vi.fn(async () => undefined);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        // biome-ignore lint/correctness/useYield: this provider exercises failure before the first stream event.
        async *stream() {
          throw new Error("页面结构与预期不一致");
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
      reflectOnFailure,
    });

    const started = await workflow.start({ prompt: "完成页面任务", target: target() });
    await workflow.waitForIdle(started.run.id);

    expect(reflectOnFailure).toHaveBeenCalledOnce();
    expect(reflectOnFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: started.run.id, status: "failed" }),
      expect.arrayContaining([expect.objectContaining({ role: "user", content: "完成页面任务" })]),
      "页面结构与预期不一致",
      profile,
    );
    const snapshot = await workflow.getSnapshot(started.run.id);
    expect(snapshot?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          kind: "notice",
          noticeLevel: "error",
          content: "请求失败：页面结构与预期不一致",
        }),
      ]),
    );
  });

  it("adds page selection only to transient model input", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const requests: Array<Parameters<ModelProvider["stream"]>[0]> = [];
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream(request) {
          requests.push(request);
          yield { type: "text" as const, delta: "这段内容描述了测试目标" };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({
      prompt: "解释这段",
      target: target(),
      environment: {
        selection: {
          text: "页面中的关键证据",
          elementTag: "p",
          elementText: "页面中的关键证据与补充说明",
        },
      },
    });
    await workflow.waitForIdle(started.run.id);

    expect(requests[0]?.messages.at(-1)).toMatchObject({
      role: "user",
      content: expect.stringContaining("页面中的关键证据"),
    });
    expect(requests[0]?.messages.at(-1)?.content).toContain("<p>");
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      conversation: { title: "解释这段" },
      messages: [
        { role: "user", content: "解释这段" },
        { role: "assistant", content: "这段内容描述了测试目标" },
      ],
    });
  });

  it("adds ephemeral runtime instructions and tools to model requests", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const requests: Array<Parameters<ModelProvider["stream"]>[0]> = [];
    const customTool = ToolDefinitionSchema.parse({
      name: "collect_headings",
      description: "Collect headings",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      capability: {
        scope: "page",
        effect: "external-write",
        risk: "critical",
        executor: "user-script",
        replay: "never",
        permissions: ["userScripts"],
      },
      runtime: { outputTrust: "page", timeoutMs: 180_000, surfaces: ["agent"] },
    });
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadRuntimeContext: async () => ({
        systemPrompt: "Runtime system instructions",
        tools: [customTool],
      }),
      createProvider: () => ({
        profile,
        async *stream(request) {
          requests.push(request);
          yield { type: "text" as const, delta: "完成" };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [pageSnapshot],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "检查页面", target: target() });
    await workflow.waitForIdle(started.run.id);

    expect(requests[0]?.messages[0]).toMatchObject({
      role: "system",
      content: "Runtime system instructions",
    });
    expect(requests[0]?.tools.map(({ name }) => name)).toEqual([
      "page_snapshot",
      "collect_headings",
    ]);
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      messages: [
        { role: "user", content: "检查页面" },
        { role: "assistant", content: "完成" },
      ],
    });
  });

  it("persists cumulative model usage on the run snapshot", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "完成" },
            { type: "usage", inputTokens: 120, outputTokens: 30, totalTokens: 150 },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "统计用量", target: target() });
    await workflow.waitForIdle(started.run.id);

    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: {
        usage: {
          turns: 1,
          inputTokens: 120,
          outputTokens: 30,
          totalTokens: 150,
          lastTurnMs: expect.any(Number),
        },
      },
    });
  });

  it("keeps running when usage exceeds the display-only provider turn limit", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const limitedProfile = ProviderProfileSchema.parse({ ...profile, maxTurns: 1 });
    const limitedProvider = provider([
      [
        { type: "tool-call", id: "limit-call-1", name: "page_snapshot", arguments: {} },
        { type: "finish", reason: "tool_calls" },
      ],
      [
        { type: "text", delta: "页面检查完成" },
        { type: "finish", reason: "stop" },
      ],
    ]);
    const dispatchTool = vi.fn(
      async (): Promise<DispatchResult> => ({
        ok: true,
        observation: "页面仍需继续检查",
        outputTrust: "page",
      }),
    );
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => limitedProfile,
      createProvider: () => ({ ...limitedProvider, profile: limitedProfile }),
      tools: [pageSnapshot],
      dispatchTool,
    });

    const started = await workflow.start({ prompt: "检查页面", target: target() });
    await workflow.waitForIdle(started.run.id);

    expect(dispatchTool).toHaveBeenCalledOnce();
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "completed", usage: { turns: 2 } },
      messages: [
        { role: "user", content: "检查页面" },
        { role: "assistant", toolCallIds: [expect.any(String)] },
        { role: "tool", content: "页面仍需继续检查" },
        { role: "assistant", content: "页面检查完成" },
      ],
    });
  });

  it("keeps Auto Steering independent from the display-only turn limit", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const limitedProfile = ProviderProfileSchema.parse({ ...profile, maxTurns: 1 });
    let judgeCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => limitedProfile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: true,
        compactTimeoutSec: 300,
        crossTabAutoRun: false,
        autoSteering: true,
        autoSteerOnComplete: true,
        autoSteeringModel: "judge-model",
        autoSteeringMax: 3,
        maxConversations: 10_000,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: (selected) => ({
        profile: selected,
        async *stream() {
          if (selected.model === "judge-model") {
            judgeCalls += 1;
            yield {
              type: "text" as const,
              delta: '{"continue":true,"instruction":"继续检查"}',
            };
          } else {
            yield { type: "text" as const, delta: "本轮完成" };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "检查页面", target: target() });
    await workflow.waitForIdle(started.run.id);

    expect(judgeCalls).toBe(3);
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "completed", usage: { turns: 4 } },
    });
  });

  it("does not judge a normally completed run unless Auto Steering completion checks are enabled", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let judgeCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: false,
        compactTimeoutSec: 300,
        crossTabAutoRun: false,
        autoSteering: true,
        autoSteerOnComplete: false,
        autoSteeringModel: "judge-model",
        autoSteeringMax: 3,
        maxConversations: 10_000,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: (selected) => ({
        profile: selected,
        async *stream() {
          if (selected.model === "judge-model") judgeCalls += 1;
          yield { type: "text" as const, delta: "任务完成" };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "检查页面", target: target() });
    await workflow.waitForIdle(started.run.id);

    expect(judgeCalls).toBe(0);
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "completed", autoSteeringCount: 0 },
    });
  });

  it("judges a tool-limit stop even when normal completion checks are disabled", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let judgeCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        autoSteering: true,
        autoSteerOnComplete: false,
        autoSteeringModel: "judge-model",
        autoSteeringMax: 3,
      }),
      createProvider: (selected) => ({
        profile: selected,
        async *stream() {
          if (selected.model === "judge-model") {
            judgeCalls += 1;
            yield { type: "text" as const, delta: '{"continue":false,"instruction":""}' };
          } else {
            yield {
              type: "tool-call" as const,
              id: crypto.randomUUID(),
              name: "page_snapshot",
              arguments: {},
            };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [pageSnapshot],
      dispatchTool: async () => ({ ok: true, observation: "snapshot", outputTrust: "page" }),
    });

    const started = await workflow.start({ prompt: "持续检查页面", target: target() });
    await workflow.waitForIdle(started.run.id);

    expect(judgeCalls).toBe(1);
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "failed" },
    });
  });

  it("drains one queued instruction after success and keeps the conversation", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const releases: Array<() => void> = [];
    let responseIndex = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          await new Promise<void>((resolve) => releases.push(resolve));
          yield { type: "text" as const, delta: responseIndex++ === 0 ? "首个结果" : "队列结果" };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "首个任务", target: target() });
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    await workflow.enqueueInstruction(started.run.id, "排队任务");
    releases.shift()?.();
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()?.();
    await vi.waitFor(async () => {
      const runs = await supervisor.listRuns();
      expect(runs.filter(({ status }) => status === "completed")).toHaveLength(2);
    });

    const latest = (await workflow.listForTab(target().tabId))[0];
    if (!latest) throw new Error("Queued run is missing");
    await Promise.all([workflow.waitForIdle(started.run.id), workflow.waitForIdle(latest.run.id)]);
    expect(latest?.conversation.id).toBe(started.conversation.id);
    expect(latest?.messages.map(({ content }) => content)).toEqual([
      "首个任务",
      "首个结果",
      "排队任务",
      "队列结果",
    ]);
    await expect(workflow.listQueuedInstructions(latest.run.id)).resolves.toEqual([]);
  });

  it("uses a strict judge decision for Auto Steering and persists the hard limit", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let agentCalls = 0;
    let judgeCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: true,
        autoSteering: true,
        autoSteerOnComplete: true,
        autoSteeringModel: "judge-model",
        autoSteeringMax: 2,
        maxConversations: 10_000,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: (selected) => ({
        profile: selected,
        async *stream() {
          if (selected.model === "judge-model") {
            judgeCalls += 1;
            yield {
              type: "text" as const,
              delta: JSON.stringify({ continue: true, instruction: `继续核对 ${judgeCalls}` }),
            };
          } else {
            agentCalls += 1;
            yield { type: "text" as const, delta: `Agent 回答 ${agentCalls}` };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "完整检查页面", target: target() });
    await workflow.waitForIdle(started.run.id);
    const snapshot = await workflow.getSnapshot(started.run.id);

    expect(agentCalls).toBe(3);
    expect(judgeCalls).toBe(2);
    expect(snapshot?.run).toMatchObject({
      status: "completed",
      autoSteeringCount: 2,
    });
    expect(snapshot?.run.pendingAutoSteering).toBeUndefined();
    expect(snapshot?.messages.map(({ content }) => content)).toEqual([
      "完整检查页面",
      "Agent 回答 1",
      "继续核对 1",
      "Agent 回答 2",
      "继续核对 2",
      "Agent 回答 3",
    ]);
  });

  it("treats malformed Auto Steering judge output as a terminal no-op", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let agentCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: true,
        autoSteering: true,
        autoSteerOnComplete: true,
        autoSteeringModel: "judge-model",
        autoSteeringMax: 3,
        maxConversations: 10_000,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: (selected) => ({
        profile: selected,
        async *stream() {
          if (selected.model === "judge-model") {
            yield { type: "text" as const, delta: "not-json" };
          } else {
            agentCalls += 1;
            yield { type: "text" as const, delta: "完成" };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "执行", target: target() });
    await workflow.waitForIdle(started.run.id);

    expect(agentCalls).toBe(1);
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "completed", autoSteeringCount: 0 },
      messages: [{ content: "执行" }, { content: "完成" }],
    });
  });

  it("runs a real queued instruction before asking the Auto Steering judge", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let releaseFirst: (() => void) | undefined;
    let agentCalls = 0;
    let judgeCalls = 0;
    const callOrder: string[] = [];
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: false,
        autoSteering: true,
        autoSteerOnComplete: true,
        autoSteeringModel: "judge-model",
        autoSteeringMax: 3,
        maxConversations: 10_000,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: (selected) => ({
        profile: selected,
        async *stream() {
          if (selected.model === "judge-model") {
            judgeCalls += 1;
            callOrder.push("judge");
            yield {
              type: "text" as const,
              delta: JSON.stringify({ continue: false, instruction: "" }),
            };
          } else {
            agentCalls += 1;
            callOrder.push(`agent:${agentCalls}`);
            if (agentCalls === 1) {
              await new Promise<void>((resolve) => {
                releaseFirst = resolve;
              });
            }
            yield { type: "text" as const, delta: `回答 ${agentCalls}` };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "初始任务", target: target() });
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    await workflow.enqueueInstruction(started.run.id, "用户排队任务");
    releaseFirst?.();
    await vi.waitFor(async () => {
      expect(
        (await supervisor.listRuns()).filter(({ status }) => status === "completed"),
      ).toHaveLength(2);
    });
    const continued = (await supervisor.listRuns()).find(({ id }) => id !== started.run.id);
    if (!continued) throw new Error("Queued continuation Run is missing");
    await Promise.all([workflow.waitForIdle(started.run.id), workflow.waitForIdle(continued.id)]);

    expect(agentCalls).toBe(2);
    expect(judgeCalls).toBe(1);
    expect(callOrder).toEqual(["agent:1", "agent:2", "judge"]);
  });

  it("retains queued instructions when the active run fails", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let release: () => void = () => undefined;
    let startedStreaming = false;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          startedStreaming = true;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          throw new Error("provider failed");
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "失败任务", target: target() });
    await vi.waitFor(() => expect(startedStreaming).toBe(true));
    await workflow.enqueueInstruction(started.run.id, "必须保留");
    release();
    await workflow.waitForIdle(started.run.id);

    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "failed" },
    });
    await expect(workflow.listQueuedInstructions(started.run.id)).resolves.toMatchObject([
      { content: "必须保留" },
    ]);
  });

  it("restores an auto-drained instruction when its queued continuation fails", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let releaseFirst: () => void = () => undefined;
    let providerCall = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          const call = providerCall++;
          if (call === 0) {
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
            yield { type: "text" as const, delta: "首轮完成" };
            yield { type: "finish" as const, reason: "stop" };
            return;
          }
          throw new Error("queued continuation failed");
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "首轮任务", target: target() });
    await vi.waitFor(() => expect(providerCall).toBe(1));
    await workflow.enqueueInstruction(started.run.id, "失败后仍需保留");
    releaseFirst();

    await vi.waitFor(async () => {
      expect((await supervisor.listRuns()).map(({ status }) => status)).toEqual(
        expect.arrayContaining(["completed", "failed"]),
      );
    });
    const continued = (await supervisor.listRuns()).find(({ id }) => id !== started.run.id);
    if (!continued) throw new Error("Queued continuation Run is missing");
    await workflow.waitForIdle(continued.id);
    await expect(workflow.listQueuedInstructions(started.run.id)).resolves.toMatchObject([
      { content: "失败后仍需保留" },
    ]);
  });

  it("retries a claimed queued instruction after the worker is recreated", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const firstWorkflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "首轮完成" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await firstWorkflow.start({ prompt: "首轮任务", target: target() });
    await firstWorkflow.waitForIdle(started.run.id);
    const queue = new RunQueueRepository(database);
    const instruction = await queue.enqueue(started.conversation.id, "恢复队列任务");
    await queue.claimNext(started.conversation.id, "worker-lost");

    const recoveredWorkflow = new AgentWorkflow({
      database,
      supervisor: await AgentSupervisor.open(database),
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "队列已恢复" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });

    await recoveredWorkflow.recover();

    await expect(recoveredWorkflow.listQueuedInstructions(started.run.id)).resolves.toEqual([]);
    await expect(recoveredWorkflow.listForTab(target().tabId)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          conversation: expect.objectContaining({ id: started.conversation.id }),
          messages: expect.arrayContaining([
            expect.objectContaining({ content: instruction.content }),
          ]),
        }),
      ]),
    );
  });

  it("does not half-commit a queued message when continuation run creation fails", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let releaseFirst: (() => void) | undefined;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          yield { type: "text" as const, delta: "首轮完成" };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "首轮任务", target: target() });
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    const instruction = await workflow.enqueueInstruction(started.run.id, "稍后重试");
    vi.spyOn(supervisor, "createRun").mockRejectedValueOnce(new Error("simulated worker loss"));

    releaseFirst?.();
    await expect(workflow.waitForIdle(started.run.id)).rejects.toThrow("simulated worker loss");

    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      messages: [{ content: "首轮任务" }, { content: "首轮完成" }],
    });
    await expect(database.queuedInstructions.get(instruction.id)).resolves.toBeDefined();
    await expect(database.queueClaims.get(started.conversation.id)).resolves.toBeUndefined();
  });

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

  it("appends a structured context summary without deleting canonical history", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const outputs = ["页面标题是 Example", "用户要求读取页面，页面标题为 Example。"];
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          yield { type: "text" as const, delta: outputs.shift() ?? "" };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "读取页面标题", target: target() });
    await workflow.waitForIdle(started.run.id);
    const before = await workflow.getSnapshot(started.run.id);
    if (!before) throw new Error("completed fixture is missing");

    const compacted = await workflow.compact(started.run.id);

    expect(compacted.messages.slice(0, -1).map(({ id }) => id)).toEqual(
      before.messages.map(({ id }) => id),
    );
    expect(compacted.messages.at(-1)).toMatchObject({
      role: "system",
      content: "用户要求读取页面，页面标题为 Example。",
      contextSummary: {
        throughMessageId: before.messages.at(-1)?.id,
        originalMessageCount: before.messages.length,
      },
    });

    await expect(workflow.compact(started.run.id)).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: "The conversation is already compacted through its latest complete message",
    });
  });

  it("excludes persistent notices from the compaction boundary, count, and model input", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const requests: Array<Parameters<ModelProvider["stream"]>[0]> = [];
    let modelCall = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream(request) {
          requests.push(request);
          modelCall += 1;
          yield {
            type: "text" as const,
            delta: modelCall === 1 ? "页面读取完成" : "仅包含真实对话的摘要",
          };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "读取页面", target: target() });
    await workflow.waitForIdle(started.run.id);
    const completed = await workflow.getSnapshot(started.run.id);
    if (!completed) throw new Error("completed fixture is missing");
    const now = Date.now();
    const notice = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: completed.conversation.id,
      role: "system",
      kind: "notice",
      noticeLevel: "error",
      content: "请求失败：该内容只能显示给用户",
      status: "complete",
      createdAt: now,
      updatedAt: now,
    });
    const firstMessage = completed.messages[0];
    if (!firstMessage) throw new Error("completed fixture has no user message");
    const messagesWithNotice = [firstMessage, notice, ...completed.messages.slice(1)];
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        ...completed.conversation,
        messageIds: messagesWithNotice.map((message) => message.id),
        revision: completed.conversation.revision + 1,
        updatedAt: now,
      }),
      messagesWithNotice,
    );

    const compacted = await workflow.compact(started.run.id);
    const assistant = completed.messages.findLast((message) => message.role === "assistant");

    expect(compacted.messages.at(-1)?.contextSummary).toMatchObject({
      throughMessageId: assistant?.id,
      originalMessageCount: completed.messages.length,
    });
    expect(requests[1]?.messages).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: "请求失败：该内容只能显示给用户" }),
      ]),
    );
  });

  it("does not persist a partial summary when compaction is interrupted", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let modelCall = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          modelCall += 1;
          if (modelCall === 1) {
            yield { type: "text" as const, delta: "完整回答" };
            yield { type: "finish" as const, reason: "stop" };
            return;
          }
          yield { type: "text" as const, delta: "不完整摘要" };
          throw new DOMException("aborted", "AbortError");
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "执行任务", target: target() });
    await workflow.waitForIdle(started.run.id);
    const before = await workflow.getSnapshot(started.run.id);

    await expect(workflow.compact(started.run.id)).rejects.toThrow("aborted");

    await expect(workflow.getSnapshot(started.run.id)).resolves.toEqual(before);
  });

  it("rejects history mutations while the conversation summary model call is active", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let modelCall = 0;
    let compactionStarted = false;
    let releaseCompaction: () => void = () => undefined;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          modelCall += 1;
          if (modelCall === 1) {
            yield { type: "text" as const, delta: "页面标题是 Example" };
          } else {
            compactionStarted = true;
            await new Promise<void>((resolve) => {
              releaseCompaction = resolve;
            });
            yield { type: "text" as const, delta: "持久摘要" };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "读取页面标题", target: target() });
    await workflow.waitForIdle(started.run.id);
    const completed = await workflow.getSnapshot(started.run.id);
    if (!completed) throw new Error("completed fixture is missing");
    const user = completed.messages.find((message) => message.role === "user");
    const assistant = completed.messages.find((message) => message.role === "assistant");
    if (!user || !assistant) throw new Error("history fixture is incomplete");
    const pendingCompaction = workflow.compact(started.run.id);
    await vi.waitFor(() => expect(compactionStarted).toBe(true));

    try {
      await expect(
        workflow.restartConversation(
          started.run.id,
          user.id,
          { action: "edit", prompt: "修改问题" },
          target(),
        ),
      ).rejects.toMatchObject({ code: "CONVERSATION_BUSY" });
      await expect(
        workflow.forkConversation(started.run.id, assistant.id, target()),
      ).rejects.toMatchObject({ code: "CONVERSATION_BUSY" });
      await expect(workflow.deleteConversation(started.run.id)).rejects.toMatchObject({
        code: "CONVERSATION_BUSY",
      });
    } finally {
      releaseCompaction();
      await pendingCompaction.catch(() => undefined);
    }
  });

  it("defers an Agent-requested compaction until the active run is terminal", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let release: () => void = () => undefined;
    let modelCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          modelCalls += 1;
          if (modelCalls === 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            yield { type: "text" as const, delta: "任务完成" };
          } else {
            yield { type: "text" as const, delta: "用户要求完成当前页面任务。" };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "完成页面任务", target: target() });
    await vi.waitFor(() => expect(modelCalls).toBe(1));
    const request = await workflow.requestCompaction(started.run.id);
    expect(request.throughMessageId).toBe(started.messages[0]?.id);
    expect(modelCalls).toBe(1);

    release();
    await workflow.waitForIdle(started.run.id);

    expect(modelCalls).toBe(2);
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      run: { status: "completed", compactionRequestedThroughMessageId: request.throughMessageId },
      messages: [
        { role: "user", content: "完成页面任务" },
        { role: "assistant", content: "任务完成" },
        {
          role: "system",
          content: "用户要求完成当前页面任务。",
          contextSummary: { throughMessageId: request.throughMessageId },
        },
      ],
    });
  });

  it("uses the configured timeout for deferred compaction", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let release: () => void = () => undefined;
    let modelCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: false,
        compactTimeoutSec: 420,
        crossTabAutoRun: false,
        autoSteering: false,
        autoSteerOnComplete: false,
        autoSteeringModel: "",
        autoSteeringMax: 3,
        maxConversations: 10_000,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: () => ({
        profile,
        async *stream() {
          modelCalls += 1;
          if (modelCalls === 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            yield { type: "text" as const, delta: "任务完成" };
          } else {
            yield { type: "text" as const, delta: "压缩摘要" };
          }
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "执行", target: target() });
    await vi.waitFor(() => expect(modelCalls).toBe(1));
    await workflow.requestCompaction(started.run.id);
    release();
    await workflow.waitForIdle(started.run.id);

    expect(timeout).toHaveBeenCalledWith(420_000);
    timeout.mockRestore();
  });

  it("persists an empty draft and starts it only after the user sends a message", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "草稿已执行" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const draft = await workflow.createDraft(target());
    expect(draft).toMatchObject({ run: { status: "created" }, messages: [] });
    await expect(workflow.listForTab(target().tabId)).resolves.toEqual([
      expect.objectContaining({ run: expect.objectContaining({ id: draft.run.id }) }),
    ]);

    const started = await workflow.continueDraft(draft.run.id, "从草稿开始", target());
    expect(started.messages).toEqual([expect.objectContaining({ content: "从草稿开始" })]);
    await workflow.waitForIdle(draft.run.id);
    await expect(workflow.getSnapshot(draft.run.id)).resolves.toMatchObject({
      run: { status: "completed" },
      messages: [{ content: "从草稿开始" }, { content: "草稿已执行" }],
    });
  });

  it("prunes the oldest idle conversation after creating above the configured limit", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let now = 100;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: false,
        autoSteering: false,
        autoSteeringModel: "",
        autoSteeringMax: 3,
        maxConversations: 1,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: () => provider([]),
      tools: [],
      dispatchTool: vi.fn(),
      now: () => now++,
    });

    const oldest = await workflow.createDraft(target());
    const newest = await workflow.createDraft(target());

    await expect(database.conversations.toArray()).resolves.toEqual([
      expect.objectContaining({ id: newest.conversation.id }),
    ]);
    await expect(workflow.getSnapshot(oldest.run.id)).resolves.toBeUndefined();
    await expect(workflow.getSnapshot(newest.run.id)).resolves.toMatchObject({
      conversation: { id: newest.conversation.id },
    });
  });

  it("prunes an orphan conversation that has no run metadata", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const orphan = ConversationSchema.parse({
      id: createId("conversation"),
      title: "孤立会话",
      messageIds: [],
      createdAt: 1,
      updatedAt: 1,
      revision: 0,
    });
    await new ConversationRepository(database).save(orphan, []);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: false,
        autoSteering: false,
        autoSteeringModel: "",
        autoSteeringMax: 3,
        maxConversations: 1,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: () => provider([]),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const retained = await workflow.createDraft(target());

    await expect(database.conversations.get(orphan.id)).resolves.toBeUndefined();
    await expect(database.conversations.get(retained.conversation.id)).resolves.toBeDefined();
  });

  it("removes a queued claim with the deleted conversation aggregate", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => provider([]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const draft = await workflow.createDraft(target());
    const queue = new RunQueueRepository(database);
    const instruction = await queue.enqueue(draft.conversation.id, "删除时应清理");
    await queue.claimNext(draft.conversation.id, "orphaned-claim");

    await workflow.deleteConversation(draft.run.id);

    await expect(database.queueClaims.get(draft.conversation.id)).resolves.toBeUndefined();
    await expect(database.queuedInstructions.get(instruction.id)).resolves.toBeUndefined();
  });

  it("discards only a prepared Draft Run from an existing conversation", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => provider([]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const original = await workflow.createDraft(target());
    const prepared = await workflow.createConversationDraft(original.conversation.id, target());

    await workflow.discardDraft(prepared.run.id);

    await expect(workflow.getSnapshot(prepared.run.id)).resolves.toBeUndefined();
    await expect(workflow.getSnapshot(original.run.id)).resolves.toMatchObject({
      conversation: { id: original.conversation.id },
    });
    await expect(database.conversations.get(original.conversation.id)).resolves.toBeDefined();
  });

  it("continues a terminal conversation with its full transcript and one visible list entry", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const outputs = ["第一页标题", "副标题是说明文字"];
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: outputs.shift() ?? "" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const started = await workflow.start({ prompt: "读取标题", target: target() });
    await workflow.waitForIdle(started.run.id);
    const continued = await workflow.continueDraft(started.run.id, "再读取副标题", target());
    await workflow.waitForIdle(continued.run.id);

    expect(continued.run.id).not.toBe(started.run.id);
    expect(continued.conversation.id).toBe(started.conversation.id);
    await expect(workflow.getSnapshot(continued.run.id)).resolves.toMatchObject({
      messages: [
        { content: "读取标题" },
        { content: "第一页标题" },
        { content: "再读取副标题" },
        { content: "副标题是说明文字" },
      ],
    });
    await expect(workflow.listForTab(target().tabId)).resolves.toMatchObject([
      { run: { id: continued.run.id }, conversation: { id: started.conversation.id } },
    ]);

    await workflow.deleteConversation(continued.run.id);
    await expect(workflow.getSnapshot(started.run.id)).resolves.toBeUndefined();
    await expect(workflow.getSnapshot(continued.run.id)).resolves.toBeUndefined();
    await expect(database.conversations.get(started.conversation.id)).resolves.toBeUndefined();
  });

  it("rejects a stale terminal run while the same conversation has a newer active run", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let releaseSecond: (() => void) | undefined;
    let call = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream() {
          call += 1;
          if (call === 2) {
            await new Promise<void>((resolve) => {
              releaseSecond = resolve;
            });
          }
          yield { type: "text" as const, delta: `回答 ${call}` };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    const first = await workflow.start({ prompt: "第一次", target: target() });
    await workflow.waitForIdle(first.run.id);
    const second = await workflow.continueDraft(first.run.id, "第二次", target());
    await vi.waitFor(() => expect(releaseSecond).toBeTypeOf("function"));

    await expect(workflow.continueDraft(first.run.id, "不应并发", target())).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: "The conversation already has an active run",
    });
    releaseSecond?.();
    await workflow.waitForIdle(second.run.id);
  });

  it("serializes concurrent continuations of one terminal conversation", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    let releaseProfile: (() => void) | undefined;
    let profileLoads = 0;
    const profileGate = new Promise<void>((resolve) => {
      releaseProfile = resolve;
    });
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => {
        profileLoads += 1;
        if (profileLoads >= 2) await profileGate;
        return profile;
      },
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "完成" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "初始任务", target: target() });
    await workflow.waitForIdle(started.run.id);

    const first = workflow.continueDraft(started.run.id, "并发一", target());
    const second = workflow.continueDraft(started.run.id, "并发二", target());
    await vi.waitFor(() => expect(profileLoads).toBeGreaterThanOrEqual(2));
    releaseProfile?.();

    const results = await Promise.allSettled([first, second]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const runs = await supervisor.listRuns();
    expect(runs.filter((run) => run.conversationId === started.conversation.id)).toHaveLength(2);
    const activeRun = runs.find((run) => run.id !== started.run.id);
    if (activeRun) await workflow.waitForIdle(activeRun.id);
  });

  it("serializes external outcomes so concurrent background tasks cannot overwrite messages", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "初始回答" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "启动后台任务", target: target() });
    await workflow.waitForIdle(started.run.id);

    await Promise.all([
      workflow.appendExternalOutcome(started.run.id, "后台任务 A 完成"),
      workflow.appendExternalOutcome(started.run.id, "后台任务 B 完成"),
    ]);

    const snapshot = await workflow.getSnapshot(started.run.id);
    expect(snapshot?.messages.map(({ content }) => content)).toEqual([
      "启动后台任务",
      "初始回答",
      "后台任务 A 完成",
      "后台任务 B 完成",
    ]);
    expect(snapshot?.messages.slice(-2).map(({ role, kind }) => ({ role, kind }))).toEqual([
      { role: "user", kind: "background-tab-outcome" },
      { role: "user", kind: "background-tab-outcome" },
    ]);
    const backgroundOutcome = snapshot?.messages.at(-1);
    if (!backgroundOutcome) throw new Error("background outcome missing");
    await expect(
      workflow.restartConversation(
        started.run.id,
        backgroundOutcome.id,
        { action: "edit", prompt: "篡改后台结果" },
        target(),
      ),
    ).rejects.toThrow("系统生成");
    expect(snapshot?.conversation.revision).toBe(4);
  });

  it("appends a recovered external outcome idempotently", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "初始回答" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "启动后台任务", target: target() });
    await workflow.waitForIdle(started.run.id);
    const outcomeMessageId = createId("message") as MessageId;

    await workflow.appendExternalOutcome(started.run.id, "后台任务完成", outcomeMessageId);
    await workflow.appendExternalOutcome(started.run.id, "后台任务完成", outcomeMessageId);

    const snapshot = await workflow.getSnapshot(started.run.id);
    expect(snapshot?.messages.filter(({ id }) => id === outcomeMessageId)).toHaveLength(1);
    expect(snapshot?.conversation.messageIds.filter((id) => id === outcomeMessageId)).toHaveLength(
      1,
    );
  });

  it("renames and forks a terminal conversation without changing its transcript", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "原始回答" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const started = await workflow.start({ prompt: "原始问题", target: target() });
    await workflow.waitForIdle(started.run.id);
    const completed = await workflow.getSnapshot(started.run.id);
    const assistant = completed?.messages.at(-1);
    if (!assistant) throw new Error("assistant fixture is missing");

    await expect(workflow.renameConversation(started.run.id, "页面研究")).resolves.toMatchObject({
      conversation: { title: "页面研究" },
    });
    const forked = await workflow.forkConversation(started.run.id, assistant.id, target());

    expect(forked).toMatchObject({
      run: { status: "created" },
      conversation: { title: "页面研究 · 分支" },
      messages: [{ content: "原始问题" }, { content: "原始回答" }],
    });
    expect(forked.conversation.id).not.toBe(completed?.conversation.id);
    expect(forked.messages.map(({ id }) => id)).not.toEqual(
      completed?.messages.map(({ id }) => id),
    );
    await expect(workflow.getSnapshot(started.run.id)).resolves.toMatchObject({
      conversation: { title: "页面研究" },
      messages: [{ content: "原始问题" }, { content: "原始回答" }],
    });
  });

  it("restarts from the correct transcript boundary for edit and regenerate", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const outputs = ["第一次回答", "编辑后的回答", "重新生成的回答"];
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: outputs.shift() ?? "" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const artifactId = ArtifactIdSchema.parse(createId("artifact"));
    const started = await workflow.start({
      prompt: "原始问题",
      target: target(),
      artifactIds: [artifactId],
    });
    await workflow.waitForIdle(started.run.id);
    const completed = await workflow.getSnapshot(started.run.id);
    const userMessage = completed?.messages[0];
    const assistantMessage = completed?.messages[1];
    if (!userMessage || !assistantMessage) throw new Error("message fixtures are missing");

    const edited = await workflow.restartConversation(
      started.run.id,
      userMessage.id,
      { action: "edit", prompt: "修改后的问题" },
      target(),
    );
    await workflow.waitForIdle(edited.run.id);
    await expect(workflow.getSnapshot(edited.run.id)).resolves.toMatchObject({
      messages: [
        { content: "修改后的问题", artifactIds: [artifactId] },
        { content: "编辑后的回答" },
      ],
    });

    const regenerated = await workflow.restartConversation(
      started.run.id,
      assistantMessage.id,
      { action: "regenerate" },
      target(),
    );
    await workflow.waitForIdle(regenerated.run.id);
    await expect(workflow.getSnapshot(regenerated.run.id)).resolves.toMatchObject({
      messages: [{ content: "原始问题", artifactIds: [artifactId] }, { content: "重新生成的回答" }],
    });
  });

  it("deletes a selected draft without affecting another conversation", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => provider([]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const retained = await workflow.createDraft(target());
    const removed = await workflow.createDraft(target());

    await workflow.deleteConversation(removed.run.id);

    await expect(workflow.getSnapshot(removed.run.id)).resolves.toBeUndefined();
    await expect(workflow.getSnapshot(retained.run.id)).resolves.toMatchObject({
      run: { id: retained.run.id },
    });
    await expect(database.conversations.get(removed.conversation.id)).resolves.toBeUndefined();
  });

  it("deletes research anchors bound to a removed conversation in the same aggregate", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => provider([]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const removed = await workflow.createDraft(target());
    const anchor = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      pageKey: "https://example.test/article",
      anchor: { exact: "绑定会话", prefix: "", suffix: "", start: 0, end: 4 },
      kind: "agent",
      conversationId: removed.conversation.id,
      createdAt: 1,
      updatedAt: 1,
    });
    await database.researchAnchors.put(anchor);

    await workflow.deleteConversation(removed.run.id);

    await expect(database.researchAnchors.get(anchor.id)).resolves.toBeUndefined();
  });

  it("deletes run-scoped state and only artifacts orphaned by the removed conversation", async () => {
    const database = createDatabase();
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () =>
        provider([
          [
            { type: "text", delta: "完成" },
            { type: "finish", reason: "stop" },
          ],
        ]),
      tools: [],
      dispatchTool: vi.fn(),
    });
    const sharedArtifactId = ArtifactIdSchema.parse(createId("artifact"));
    const orphanArtifactId = ArtifactIdSchema.parse(createId("artifact"));
    const retained = await workflow.start({
      prompt: "保留",
      target: target(),
      artifactIds: [sharedArtifactId],
    });
    const removed = await workflow.start({
      prompt: "删除",
      target: target(),
      artifactIds: [sharedArtifactId],
    });
    await Promise.all([
      workflow.waitForIdle(retained.run.id),
      workflow.waitForIdle(removed.run.id),
    ]);
    const sharedSha = "a".repeat(64);
    const orphanSha = "b".repeat(64);
    await database.artifactBlobs.bulkPut([
      { sha256: sharedSha, size: 6, blob: new Blob(["shared"]) },
      { sha256: orphanSha, size: 6, blob: new Blob(["orphan"]) },
    ]);
    await database.artifacts.bulkPut([
      {
        id: sharedArtifactId,
        kind: "file",
        mimeType: "text/plain",
        name: "shared.txt",
        size: 6,
        sha256: sharedSha,
        createdAt: 1,
      },
      {
        id: orphanArtifactId,
        kind: "file",
        mimeType: "text/plain",
        name: "orphan.txt",
        size: 6,
        sha256: orphanSha,
        createdAt: 1,
      },
    ]);
    await database.toolCalls.put(
      ToolCallSchema.parse({
        id: createId("tool"),
        runId: removed.run.id,
        name: "save_file",
        arguments: {},
        capability: pageSnapshot.capability,
        definitionDigest: "0".repeat(64),
        status: "committed",
        idempotencyKey: "removed-artifact",
        artifactIds: [orphanArtifactId],
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await database.toolVariables.put({
      id: `${removed.run.id}:token`,
      runId: removed.run.id,
      key: "token",
      value: "ephemeral",
      updatedAt: 1,
    });
    await database.crossPageMailbox.put({
      id: "mailbox-removed",
      sourceRunId: removed.run.id,
      sourceTabId: 7,
      sourceHost: "source.example",
      targetTabId: 8,
      targetHost: "target.example",
      mode: "notify",
      payload: "handoff",
      status: "pending",
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 604_800_001,
    });

    await workflow.deleteConversation(removed.run.id);

    await expect(
      database.toolVariables.where("runId").equals(removed.run.id).count(),
    ).resolves.toBe(0);
    await expect(
      database.crossPageMailbox.where("sourceRunId").equals(removed.run.id).count(),
    ).resolves.toBe(0);
    await expect(database.artifacts.get(orphanArtifactId)).resolves.toBeUndefined();
    await expect(database.artifactBlobs.get(orphanSha)).resolves.toBeUndefined();
    await expect(database.artifacts.get(sharedArtifactId)).resolves.toBeDefined();
    await expect(database.artifactBlobs.get(sharedSha)).resolves.toBeDefined();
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
      mode: "guarded",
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

    await expect(workflow.recoveryPending(interrupted.id)).resolves.toBe(true);
    await workflow.resolveRecovery(interrupted.id, "resume");
    await workflow.waitForIdle(interrupted.id);

    await expect(workflow.recoveryPending(interrupted.id)).resolves.toBe(false);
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

  it("discards an interrupted run without restarting the model", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "不再继续",
      createdAt: 1,
      updatedAt: 1,
    });
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "不再继续",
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
      mode: "guarded",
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
    const createProvider = vi.fn(() => provider([]));
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider,
      tools: [],
      dispatchTool: vi.fn(),
    });

    const discarded = await workflow.resolveRecovery(interrupted.id, "discard");

    expect(discarded.run.status).toBe("aborted");
    await expect(workflow.recoveryPending(interrupted.id)).resolves.toBe(false);
    expect(createProvider).not.toHaveBeenCalled();
  });

  it("allows an uncertain run to be discarded but not resumed", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "结果未知",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 0,
      }),
      [],
    );
    const uncertain = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "uncertain",
      target: target(),
      providerProfileId: profile.id,
      revision: 2,
      eventSequence: 2,
      createdAt: 1,
      updatedAt: 2,
    });
    await database.runs.put(uncertain);
    const supervisor = await AgentSupervisor.open(database);
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => provider([]),
      tools: [],
      dispatchTool: vi.fn(),
    });

    await expect(workflow.recoveryPending(uncertain.id)).resolves.toBe(true);
    await expect(workflow.resolveRecovery(uncertain.id, "resume")).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
    await expect(workflow.resolveRecovery(uncertain.id, "discard")).resolves.toMatchObject({
      run: { status: "aborted" },
    });
  });

  it("recovers a run even when usage exceeds the display-only turn limit", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "不要重复请求模型",
      createdAt: 1,
      updatedAt: 1,
    });
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "轮次耗尽",
        messageIds: [message.id],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      [message],
    );
    const exhausted = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "waiting_model",
      target: target(),
      providerProfileId: profile.id,
      usage: { turns: 1, inputTokens: 0, outputTokens: 0, totalTokens: 0, lastTurnMs: 0 },
      revision: 2,
      eventSequence: 2,
      createdAt: 1,
      updatedAt: 2,
    });
    await database.runs.put(exhausted);
    const supervisor = await AgentSupervisor.open(database);
    const stream = vi.fn(async function* () {
      yield { type: "text" as const, delta: "恢复后完成" };
      yield { type: "finish" as const, reason: "stop" };
    });
    const limitedProfile = ProviderProfileSchema.parse({ ...profile, maxTurns: 1 });
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => limitedProfile,
      createProvider: () => ({ profile: limitedProfile, stream }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    await workflow.recoverRun(exhausted.id);
    await workflow.waitForIdle(exhausted.id);

    expect(stream).toHaveBeenCalledOnce();
    await expect(supervisor.getRun(exhausted.id)).resolves.toMatchObject({
      status: "completed",
      usage: { turns: 2 },
    });
  });

  it("recovers a persisted Auto Steering decision exactly once after worker restart", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "完整检查",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "初步完成",
        createdAt: 2,
        updatedAt: 2,
      }),
    ];
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "完整检查",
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
      mode: "guarded",
      status: "running",
      target: target(),
      providerProfileId: profile.id,
      autoSteeringCount: 1,
      pendingAutoSteering: "继续检查遗漏",
      revision: 4,
      eventSequence: 4,
      createdAt: 1,
      updatedAt: 4,
    });
    await database.runs.put(interrupted);
    const supervisor = await AgentSupervisor.open(database);
    let judgeCalls = 0;
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      loadAgentSettings: async () => ({
        resumeInterruptedRuns: true,
        autoSteering: true,
        autoSteerOnComplete: true,
        autoSteeringModel: "judge-model",
        autoSteeringMax: 1,
        maxConversations: 10_000,
        historyDisplayMode: "context",
        reasoningBankEnabled: false,
        desktopNotifications: true,
      }),
      createProvider: (selected) => ({
        profile: selected,
        async *stream() {
          if (selected.model === "judge-model") judgeCalls += 1;
          yield { type: "text" as const, delta: "最终完成" };
          yield { type: "finish" as const, reason: "stop" };
        },
      }),
      tools: [],
      dispatchTool: vi.fn(),
    });

    await workflow.recoverRun(interrupted.id);
    await workflow.waitForIdle(interrupted.id);

    expect(judgeCalls).toBe(0);
    await expect(workflow.getSnapshot(interrupted.id)).resolves.toMatchObject({
      run: { status: "completed", autoSteeringCount: 1 },
      messages: [
        { content: "完整检查" },
        { content: "初步完成" },
        { content: "继续检查遗漏" },
        { content: "最终完成" },
      ],
    });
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
      definitionDigest: pageSnapshotDigest,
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
      mode: "guarded",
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
      outputTrust: "page" as const,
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

  it("deduplicates concurrent recovery without moving a model-waiting run backwards", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const tool = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "page_snapshot",
      arguments: {},
      capability: pageSnapshot.capability,
      definitionDigest: pageSnapshotDigest,
      status: "dispatched",
      idempotencyKey: "concurrent-safe-read",
      createdAt: 1,
      updatedAt: 2,
    });
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "并发恢复页面读取",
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
        title: "并发恢复页面读取",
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
      mode: "guarded",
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
    let releaseDispatch: () => void = () => undefined;
    const dispatchGate = new Promise<void>((resolve) => {
      releaseDispatch = resolve;
    });
    const dispatchTool = vi.fn(async () => {
      await dispatchGate;
      return {
        ok: true as const,
        observation: '{"title":"Recovered once"}',
        outputTrust: "page" as const,
      };
    });
    const stream = vi.fn(async function* () {
      yield { type: "text" as const, delta: "只恢复一次" };
      yield { type: "finish" as const, reason: "stop" };
    });
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => ({ profile, stream }),
      tools: [pageSnapshot],
      dispatchTool,
    });

    const firstRecovery = workflow.recoverRun(interrupted.id);
    const secondRecovery = workflow.recoverRun(interrupted.id);
    await vi.waitFor(() => expect(dispatchTool).toHaveBeenCalledOnce());
    releaseDispatch();
    await Promise.all([firstRecovery, secondRecovery]);
    await workflow.waitForIdle(interrupted.id);

    expect(dispatchTool).toHaveBeenCalledOnce();
    expect(stream).toHaveBeenCalledOnce();
    await expect(supervisor.getRun(interrupted.id)).resolves.toMatchObject({
      status: "completed",
    });
    const events = await database.runEvents.where("runId").equals(interrupted.id).toArray();
    expect(events.filter(({ type }) => type === "model_requested")).toHaveLength(1);
    expect(events.some(({ type }) => type === "failed")).toBe(false);
  });

  it("does not replay a safe read after its persisted tool definition becomes stale", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const tool = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "page_snapshot",
      arguments: {},
      capability: pageSnapshot.capability,
      definitionDigest: "0".repeat(64),
      status: "dispatched",
      idempotencyKey: "stale-safe-read",
      createdAt: 1,
      updatedAt: 2,
    });
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "读取页面",
      createdAt: 1,
      updatedAt: 1,
    });
    await new ConversationRepository(database).save(
      ConversationSchema.parse({
        id: conversationId,
        title: "读取页面",
        messageIds: [message.id],
        createdAt: 1,
        updatedAt: 2,
        revision: 1,
      }),
      [message],
    );
    await database.runs.put(
      AgentRunSchema.parse({
        id: tool.runId,
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "waiting_tool",
        target: target(),
        activeToolCallId: tool.id,
        providerProfileId: profile.id,
        revision: 3,
        eventSequence: 3,
        createdAt: 1,
        updatedAt: 3,
      }),
    );
    await database.toolCalls.put(tool);
    const supervisor = await AgentSupervisor.open(database);
    const dispatchTool = vi.fn();
    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => provider([]),
      tools: [pageSnapshot],
      dispatchTool,
    });

    await workflow.recoverRun(tool.runId);

    expect(dispatchTool).not.toHaveBeenCalled();
    await expect(supervisor.getRun(tool.runId)).resolves.toMatchObject({ status: "uncertain" });
  });

  it("reconciles an interrupted navigation after its replacement document binds", async () => {
    const database = createDatabase();
    const conversationId = createId("conversation");
    const tool = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "navigate",
      arguments: { url: "https://next.example/" },
      capability: browserNavigate.capability,
      definitionDigest: browserNavigateDigest,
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
      mode: "guarded",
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
      mode: "guarded",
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
        outputTrust: "page",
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
      expect.objectContaining({
        mode: "guarded",
        site: "https://example.test/article",
        target: target(),
        signal: expect.any(AbortSignal),
      }),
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
        outputTrust: "page",
      }),
    );
    const modelProvider = provider([
      [
        {
          type: "tool-call",
          id: "critical-tool-1",
          name: "run_js",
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
      name: "run_js",
      arguments: { world: "MAIN", code: "document.title" },
      status: "planned",
    });
    expect(dispatchTool).not.toHaveBeenCalled();

    await workflow.resolveApproval(started.run.id, "approve");
    await workflow.waitForIdle(started.run.id);

    expect(dispatchTool).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "run_js",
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
        {
          role: "tool",
          content: "script completed",
          toolResult: {
            toolCallId: "critical-tool-1",
            name: "run_js",
            result: "script completed",
            outputTrust: "page",
          },
        },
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
          name: "run_js",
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
