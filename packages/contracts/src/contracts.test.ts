import { runInNewContext } from "node:vm";
import { PRODUCT_NAME } from "@duoflow/brand";
import { describe, expect, it } from "vitest";

import {
  AgentEnvironmentContextSchema,
  AgentRunSchema,
  AgentStopRequestSchema,
  ANNOTATION_V3_COLORS,
  ANNOTATION_V3_PICKABLE_COLORS,
  AnnotationRecordSchema,
  ArtifactIdSchema,
  BrowserTabSummarySchema,
  BrowserTargetClassSchema,
  CanonicalMessageSchema,
  ContextCalibrationMapSchema,
  ConversationAutomationStateSchema,
  ConversationSchema,
  CustomToolSchema,
  contextCalibrationModelKey,
  createId,
  DEFAULT_COMPACT_THRESHOLD_RATIO,
  DEFAULT_COMPACT_THRESHOLD_TOKENS,
  DomainErrorCodeSchema,
  LlmHeadersSchema,
  MAX_CONTEXT_WINDOW,
  MemoryEntrySchema,
  mergeLlmHeaders,
  NativeRequestSchema,
  nativeCapabilityForMethod,
  normalizeToolArgumentsToSchema,
  PageProvidedToolSchema,
  ProviderProfileSchema,
  ProviderSettingsSchema,
  QueuedInstructionSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RunEventSchema,
  RunIdSchema,
  RunModeSchema,
  RunSnapshotEnvelopeSchema,
  RuntimePluginSchema,
  RuntimeTaskSchema,
  recordContextCalibration,
  resolveContextCalibrationFactor,
  resolveProviderContextCompactionThreshold,
  resolveProviderContextWindow,
  SettingsSnapshotSchema,
  ShortcutSettingsSchema,
  ToolCallSchema,
  ToolCapabilitySchema,
  ToolDefinitionSchema,
  ToolOutputTrustSchema,
  ToolRuntimePolicySchema,
  ToolSurfaceSchema,
  validateToolArguments,
} from "./index";

describe("shared contracts", () => {
  it("preserves explicit research mode in queued instructions", () => {
    const instruction = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "比较浏览器 Agent 架构",
      researchMode: true,
      position: 0,
      createdAt: 10,
      updatedAt: 10,
    });

    expect(instruction.researchMode).toBe(true);
    expect(
      QueuedInstructionSchema.parse({ ...instruction, researchMode: undefined }).researchMode,
    ).toBeUndefined();
  });

  it("persists the research execution mode on a run", () => {
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "created",
      researchMode: true,
      revision: 0,
      eventSequence: 0,
      createdAt: 10,
      updatedAt: 10,
    });

    expect(run.researchMode).toBe(true);
    expect(AgentRunSchema.parse({ ...run, researchMode: undefined }).researchMode).toBeUndefined();
  });

  it("persists a sanitized task error with an explicit recovery action on a run", () => {
    const messageId = createId("message");
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "failed",
      taskError: {
        message: "模型请求超时",
        at: 20,
        retry: { kind: "rerun", messageId },
      },
      revision: 2,
      eventSequence: 1,
      createdAt: 10,
      updatedAt: 20,
    });

    expect(run.taskError).toEqual({
      message: "模型请求超时",
      at: 20,
      retry: { kind: "rerun", messageId },
    });
  });

  it("accepts durable task-error lifecycle events", () => {
    const runId = createId("run");
    expect(
      RunEventSchema.parse({
        id: createId("event"),
        runId,
        sequence: 1,
        type: "task_error_recorded",
        payload: {
          taskError: {
            message: "会话最终状态未确认保存",
            at: 20,
            retry: { kind: "save" },
          },
        },
        createdAt: 20,
      }),
    ).toMatchObject({ type: "task_error_recorded" });
  });

  it("requires explicit stop provenance and validates durable automation freeze state", () => {
    expect(AgentStopRequestSchema.parse({ kind: "user", code: "USER_STOPPED" })).toEqual({
      kind: "user",
      code: "USER_STOPPED",
    });
    expect(AgentStopRequestSchema.safeParse({ code: "USER_STOPPED" }).success).toBe(false);

    const conversationId = createId("conversation");
    expect(
      ConversationAutomationStateSchema.parse({
        conversationId,
        frozen: true,
        stopCode: "USER_STOPPED",
        frozenAt: 10,
        updatedAt: 10,
      }),
    ).toMatchObject({ conversationId, frozen: true, stopCode: "USER_STOPPED" });
    expect(
      ConversationAutomationStateSchema.safeParse({
        conversationId,
        frozen: true,
        updatedAt: 10,
      }).success,
    ).toBe(false);
  });

  it("validates normalized browser tab summaries and target classes", () => {
    expect(BrowserTargetClassSchema.parse("protected")).toBe("protected");
    expect(
      BrowserTabSummarySchema.parse({
        id: 7,
        windowId: 2,
        index: 0,
        active: true,
        pinned: false,
        muted: false,
        discarded: false,
        groupId: -1,
        url: "chrome://extensions/",
        title: "Extensions",
        targetClass: "protected",
      }),
    ).toMatchObject({ id: 7, targetClass: "protected" });
  });
  it("rejects an unversioned RPC request", () => {
    const parsed = RpcRequestSchema.safeParse({ id: "request-1", method: "run.list", params: {} });

    expect(parsed.success).toBe(false);
  });

  it("accepts namespaced kebab-case RPC methods used by extension routes", () => {
    for (const method of [
      "settings.lifecycle-hooks.load",
      "settings.page-layout.save",
      "agent.ui.run-tool",
      "apps.auth-profiles.list",
      "research.anchor.update-translation",
    ]) {
      expect(
        RpcRequestSchema.safeParse({
          version: 1,
          id: createId("request"),
          method,
          params: {},
        }).success,
      ).toBe(true);
    }
  });

  it("rejects malformed RPC method segments", () => {
    for (const method of ["settings..load", "settings.-load", "settings.load-", "settings/load"]) {
      expect(
        RpcRequestSchema.safeParse({
          version: 1,
          id: createId("request"),
          method,
          params: {},
        }).success,
      ).toBe(false);
    }
  });

  it("creates a run ID accepted by the run schema", () => {
    const id = createId("run");

    expect(RunIdSchema.parse(id)).toBe(id);
  });

  it("accepts a durable interval task with an explicitly authorized steer action", () => {
    const task = RuntimeTaskSchema.parse({
      id: "runtime-task-1",
      pluginId: "daily-review",
      conversationId: createId("conversation"),
      schedule: { type: "interval", intervalMs: 60_000 },
      action: { type: "agent", instruction: "检查页面变化", trigger: "steer", allowSteer: true },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 60_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    expect(task.action).toMatchObject({ trigger: "steer", allowSteer: true });
  });

  it("rejects a steer task without explicit authorization", () => {
    expect(
      RuntimeTaskSchema.safeParse({
        id: "runtime-task-1",
        pluginId: "daily-review",
        conversationId: createId("conversation"),
        schedule: { type: "once", runAt: 60_000 },
        action: { type: "agent", instruction: "改变当前任务", trigger: "steer" },
        misfire: "run-once",
        enabled: true,
        nextRunAt: 60_000,
        failureCount: 0,
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
  });

  it("keeps runtime plugins declarative and rejects executable setup functions", () => {
    const valid = RuntimePluginSchema.safeParse({
      id: "daily-review",
      name: "每日检查",
      enabled: true,
      subscriptions: [{ event: "document.ready", instruction: "总结页面", trigger: "queue" }],
      taskIds: ["runtime-task-1"],
      createdAt: 1,
      updatedAt: 1,
    });
    const executable = RuntimePluginSchema.safeParse({
      id: "unsafe-plugin",
      name: "Unsafe",
      enabled: true,
      setup: () => undefined,
      subscriptions: [],
      taskIds: [],
      createdAt: 1,
      updatedAt: 1,
    });

    expect(valid.success).toBe(true);
    expect(executable.success).toBe(false);
  });

  it("keeps artifact references on messages without embedding file payloads", () => {
    const artifactId = ArtifactIdSchema.parse(createId("artifact"));
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "user",
      content: "请分析附件",
      artifactIds: [artifactId],
      modelArtifactIds: [artifactId],
      createdAt: 1,
      updatedAt: 1,
    });

    expect(message.artifactIds).toEqual([artifactId]);
    expect(message.modelArtifactIds).toEqual([artifactId]);
    expect(JSON.stringify(message)).not.toContain("data:");
  });

  it("persists task cycle identity only on user messages", () => {
    const taskCycleId = createId("message");
    const user = CanonicalMessageSchema.parse({
      id: createId("message"),
      taskCycleId,
      conversationId: createId("conversation"),
      role: "user",
      content: "继续",
      createdAt: 1,
      updatedAt: 1,
    });
    expect(user.taskCycleId).toBe(taskCycleId);
    expect(CanonicalMessageSchema.safeParse({ ...user, role: "assistant" }).success).toBe(false);
  });

  it("stores a collapsed preference only on assistant messages", () => {
    const assistant = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "assistant",
      content: "A long answer",
      collapsed: true,
      createdAt: 1,
      updatedAt: 1,
    });
    const user = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: assistant.conversationId,
      role: "user",
      content: "Question",
      createdAt: 1,
      updatedAt: 1,
    });

    expect(assistant.collapsed).toBe(true);
    expect(CanonicalMessageSchema.safeParse({ ...user, collapsed: false }).success).toBe(false);
  });

  it("stores a structured context summary boundary on a system message", () => {
    const throughMessageId = createId("message");
    const sourceLastMessageId = createId("message");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "system",
      content: "Earlier context summary",
      contextSummary: {
        throughMessageId,
        originalMessageCount: 24,
        estimatedTokens: 6400,
        sourceLastMessageId,
        historyProjectionBudget: 32_000,
      },
      createdAt: 1,
      updatedAt: 1,
    });

    expect(message.contextSummary).toEqual({
      throughMessageId,
      originalMessageCount: 24,
      estimatedTokens: 6400,
      sourceLastMessageId,
      historyProjectionBudget: 32_000,
    });
    expect(
      CanonicalMessageSchema.safeParse({
        ...message,
        contextSummary: { ...message.contextSummary, historyProjectionBudget: -1 },
      }).success,
    ).toBe(false);
  });

  it("keeps a typed prompt projection beside the human-readable transcript", () => {
    const parsed = CanonicalMessageSchema.safeParse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "user",
      content: "继续检查遗漏",
      promptEnvelope: {
        kind: "control",
        source: "user-steer",
        trust: "user",
        payload: {
          type: "steer",
          message: "继续检查遗漏",
          instruction: "据此调整当前任务方向，并在完成当前步骤后优先处理与回应",
        },
        meta: { ephemeral: true },
      },
      createdAt: 1,
      updatedAt: 1,
    });

    expect(parsed.success).toBe(true);
  });

  it("stores a persistent UI notice as a system-owned canonical message", () => {
    const notice = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "system",
      kind: "notice",
      noticeLevel: "error",
      content: "请求失败：模型服务暂时不可用",
      createdAt: 1,
      updatedAt: 1,
    });

    expect(notice).toMatchObject({ kind: "notice", noticeLevel: "error" });
    expect(CanonicalMessageSchema.safeParse({ ...notice, role: "user" }).success).toBe(false);
  });

  it("preserves provider tool calls and their linked results on canonical messages", () => {
    const base = {
      conversationId: createId("conversation"),
      createdAt: 1,
      updatedAt: 1,
    };
    const assistant = CanonicalMessageSchema.parse({
      ...base,
      id: createId("message"),
      role: "assistant",
      content: "",
      runOutcome: "error",
      toolCalls: [
        {
          id: "provider-call-1",
          name: "page_snapshot",
          arguments: { depth: 2 },
          status: "planned",
        },
      ],
    });
    const tool = CanonicalMessageSchema.parse({
      ...base,
      id: createId("message"),
      role: "tool",
      content: '{"title":"Fixture"}',
      toolResult: {
        toolCallId: "provider-call-1",
        name: "page_snapshot",
        result: '{"title":"Fixture"}',
        outputTrust: "page",
        status: "failed",
      },
    });

    expect(assistant.toolCalls).toEqual([
      {
        id: "provider-call-1",
        name: "page_snapshot",
        arguments: { depth: 2 },
        status: "planned",
      },
    ]);
    expect(tool.toolResult).toEqual({
      toolCallId: "provider-call-1",
      name: "page_snapshot",
      result: '{"title":"Fixture"}',
      outputTrust: "page",
      status: "failed",
    });
    expect(assistant.runOutcome).toBe("error");
  });

  it("bounds persisted execution trace metadata and keeps it assistant scoped", () => {
    const assistant = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "assistant",
      content: "部分回答",
      traceError: "模型连接已断开",
      traceDurationMs: 12_500,
      runDurationMs: 30_000,
      toolCalls: [
        {
          id: "trace-call",
          name: "call_tool",
          targetName: "get_page_text",
          arguments: {},
          status: "failed",
          durationMs: 1_250,
        },
      ],
      createdAt: 1,
      updatedAt: 1,
    });

    expect(assistant.traceError).toBe("模型连接已断开");
    expect(assistant.traceDurationMs).toBe(12_500);
    expect(assistant.runDurationMs).toBe(30_000);
    expect(assistant.toolCalls?.[0]).toMatchObject({
      targetName: "get_page_text",
      durationMs: 1_250,
    });
    expect(
      CanonicalMessageSchema.safeParse({
        ...assistant,
        traceDurationMs: 86_400_001,
      }).success,
    ).toBe(false);
    expect(
      CanonicalMessageSchema.safeParse({
        ...assistant,
        runDurationMs: 86_400_001,
      }).success,
    ).toBe(false);
    expect(CanonicalMessageSchema.safeParse({ ...assistant, role: "user" }).success).toBe(false);
    expect(
      CanonicalMessageSchema.safeParse({
        ...assistant,
        role: "user",
        traceError: undefined,
        traceDurationMs: undefined,
        runDurationMs: 30_000,
      }).success,
    ).toBe(false);
  });

  it("rejects RPC responses that contain both a value and an error", () => {
    const parsed = RpcResponseSchema.safeParse({
      version: 1,
      id: "request-1",
      ok: true,
      value: { runs: [] },
      error: { code: "INTERNAL", message: "no", retryable: false },
    });

    expect(parsed.success).toBe(false);
  });

  it("rejects an unknown tool executor", () => {
    const parsed = ToolCapabilitySchema.safeParse({
      scope: "page",
      effect: "read",
      risk: "low",
      executor: "page-eval",
      replay: "safe",
      permissions: [],
    });

    expect(parsed.success).toBe(false);
  });

  it("keeps tool runtime policy strict and bounded", () => {
    const valid = {
      outputTrust: "page",
      timeoutMs: 100,
      surfaces: ["agent", "page-ui"],
    };

    expect(ToolOutputTrustSchema.safeParse("external").success).toBe(false);
    expect(ToolSurfaceSchema.safeParse("popup").success).toBe(false);
    expect(ToolRuntimePolicySchema.parse(valid)).toEqual(valid);
    expect(ToolRuntimePolicySchema.safeParse({ ...valid, timeoutMs: 99 }).success).toBe(false);
    expect(ToolRuntimePolicySchema.safeParse({ ...valid, timeoutMs: 300_001 }).success).toBe(false);
    expect(ToolRuntimePolicySchema.safeParse({ ...valid, elevated: true }).success).toBe(false);
  });

  it("requires runtime policy on definitions and a full digest on durable calls", () => {
    const definition = {
      name: "page_snapshot",
      description: "读取页面快照",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "content",
        replay: "safe",
        permissions: [],
      },
    };
    const call = {
      id: createId("tool"),
      runId: createId("run"),
      name: definition.name,
      arguments: {},
      capability: definition.capability,
      status: "planned",
      idempotencyKey: "tool-call-1",
      createdAt: 1,
      updatedAt: 1,
    };

    expect(ToolDefinitionSchema.safeParse(definition).success).toBe(false);
    expect(ToolCallSchema.safeParse(call).success).toBe(false);
    expect(ToolCallSchema.safeParse({ ...call, definitionDigest: "a".repeat(63) }).success).toBe(
      false,
    );
    expect(ToolCallSchema.safeParse({ ...call, definitionDigest: "a".repeat(64) }).success).toBe(
      true,
    );
  });

  it("recognizes stable tool-runtime terminal errors", () => {
    expect(DomainErrorCodeSchema.parse("STALE_TOOL_DEFINITION")).toBe("STALE_TOOL_DEFINITION");
    expect(DomainErrorCodeSchema.parse("STALE_CURSOR")).toBe("STALE_CURSOR");
    expect(DomainErrorCodeSchema.parse("TOOL_TIMEOUT")).toBe("TOOL_TIMEOUT");
    expect(DomainErrorCodeSchema.parse("USER_STOPPED")).toBe("USER_STOPPED");
    expect(DomainErrorCodeSchema.parse("CONVERSATION_BUSY")).toBe("CONVERSATION_BUSY");
  });

  it("rejects a running run without a target document", () => {
    const parsed = AgentRunSchema.safeParse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "running",
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    expect(parsed.success).toBe(false);
  });

  it("materializes durable zeroed run usage counters", () => {
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "created",
      revision: 0,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    expect(run.usage).toEqual({
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastTurnMs: 0,
    });
  });

  it("stores bounded context calibration by a credential-free API and model key", () => {
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "Primary",
      kind: "openai-compatible",
      baseUrl: "https://user:password@provider.example/v1?token=private",
      model: " model-a ",
      apiKey: "secret",
    });
    const key = contextCalibrationModelKey(profile);
    expect(key).toBe("https://provider.example/v1\nmodel-a");
    expect(key).not.toContain("password");
    expect(key).not.toContain("private");

    const calibration = recordContextCalibration(undefined, profile, 900, 100, 50);
    expect(resolveContextCalibrationFactor(calibration, profile)).toBe(9);
    expect(ContextCalibrationMapSchema.safeParse(calibration).success).toBe(true);
    expect(
      resolveContextCalibrationFactor(
        calibration,
        ProviderProfileSchema.parse({ ...profile, model: "model-b" }),
      ),
    ).toBe(1);

    const conversation = ConversationSchema.parse({
      id: createId("conversation"),
      title: "会话",
      messageIds: [],
      createdAt: 1,
      updatedAt: 1,
      revision: 0,
      stats: { contextCalibrationByModel: calibration },
    });
    expect(conversation.stats?.contextCalibrationByModel?.[key]?.factor).toBe(9);
  });

  it("rejects an active provider that is not present in the profile list", () => {
    expect(
      ProviderSettingsSchema.safeParse({ profiles: [], activeProfileId: "missing" }).success,
    ).toBe(false);
  });

  it("keeps an optional vision model on a provider profile", () => {
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "Primary",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "text-model",
      visionModel: "vision-model",
      apiKey: "secret",
    });

    expect(profile.visionModel).toBe("vision-model");
  });

  it("uses the default context window for an unseen model without reusing another limit", () => {
    const previous = ProviderProfileSchema.parse({
      id: "primary",
      name: "Primary",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "new-model",
      apiKey: "secret",
      contextWindow: 32_768,
      contextWindowByModel: { "https://provider.example/v1\nold-model": 32_768 },
    });
    expect(resolveProviderContextWindow(previous)).toBe(1_000_000);
    expect(resolveProviderContextWindow({ ...previous, model: "old-model" })).toBe(32_768);
  });

  it("clamps provider context windows to the upstream limit and keeps the latest 100 model entries", () => {
    const contextWindowByModel = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => [
        `https://provider.example/v1\nmodel-${index}`,
        index === 0 ? 16_000 : 9_000_000,
      ]),
    );
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "Primary",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "model-1",
      contextWindow: 9_000_000,
      contextWindowByModel,
      apiKey: "secret",
    });

    expect(profile.contextWindow).toBe(MAX_CONTEXT_WINDOW);
    expect(Object.keys(profile.contextWindowByModel ?? {})).toHaveLength(100);
    expect(profile.contextWindowByModel?.["https://provider.example/v1\nmodel-1"]).toBe(
      MAX_CONTEXT_WINDOW,
    );
    expect(resolveProviderContextWindow(profile)).toBe(MAX_CONTEXT_WINDOW);
    expect(profile.contextWindowByModel).not.toHaveProperty("https://provider.example/v1\nmodel-0");
  });

  it("computes auto-compaction thresholds from the stricter of ratio and token cap", () => {
    expect(DEFAULT_COMPACT_THRESHOLD_TOKENS).toBe(500_000);
    expect(DEFAULT_COMPACT_THRESHOLD_RATIO).toBe(0.8);

    // 1M window with defaults (8k output reserve): min(1_000_000 * 0.8, 500_000) - 8_192 = 491_808
    expect(resolveProviderContextCompactionThreshold(1_000_000)).toBe(491_808);
    // Explicit 8k output reserve: min(1_000_000 * 0.8, 500_000) - 8_192 = 491_808
    expect(resolveProviderContextCompactionThreshold(1_000_000, 8_192)).toBe(491_808);
    // 200k window with default output reserve (8k): min(200_000 * 0.8, 500_000) - 8_192 = 151_808
    expect(resolveProviderContextCompactionThreshold(200_000)).toBe(151_808);
    // 200k window with explicit 8k reserve: min(200_000 * 0.8, 500_000) - 8_192 = 151_808
    expect(resolveProviderContextCompactionThreshold(200_000, 8_192)).toBe(151_808);
    // compactThresholdTokens: 0 disables the fixed token cap and uses ratio only
    expect(
      resolveProviderContextCompactionThreshold(1_000_000, 8_192, {
        compactThresholdTokens: 0,
        compactThresholdRatio: 0.8,
      }),
    ).toBe(791_808);
    // Custom token cap and ratio
    expect(
      resolveProviderContextCompactionThreshold(500_000, 4_096, {
        compactThresholdTokens: 300_000,
        compactThresholdRatio: 0.5,
      }),
    ).toBe(245_904);

    // Schema validation for optional compaction threshold fields
    const valid = ProviderProfileSchema.parse({
      id: "primary",
      name: "Primary",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "model-1",
      apiKey: "secret",
      compactThresholdTokens: 500_000,
      compactThresholdRatio: 0.8,
    });
    expect(valid.compactThresholdTokens).toBe(500_000);
    expect(valid.compactThresholdRatio).toBe(0.8);

    expect(
      ProviderProfileSchema.safeParse({
        ...valid,
        compactThresholdRatio: 0.99,
      }).success,
    ).toBe(false);
    expect(
      ProviderProfileSchema.safeParse({
        ...valid,
        compactThresholdTokens: -1,
      }).success,
    ).toBe(false);
  });

  it("validates and merges optional LLM request headers without reserved fields", () => {
    expect(LlmHeadersSchema.parse({ "x-api-version": " 2024-01-01 " })).toEqual({
      "x-api-version": "2024-01-01",
    });
    expect(() => LlmHeadersSchema.parse({ Authorization: "Bearer secret" })).toThrow();
    expect(() => LlmHeadersSchema.parse({ "X-Token": "one", "x-token": "two" })).toThrow();
    expect(LlmHeadersSchema.parse(runInNewContext('({ "X-Trace": "trace-1" })'))).toEqual({
      "X-Trace": "trace-1",
    });
    expect(() =>
      LlmHeadersSchema.parse(
        Object.assign(Object.create({ inherited: true }), { "X-Trace": "trace-1" }),
      ),
    ).toThrow();
    expect(() => LlmHeadersSchema.parse({ "x-token": "bad\nvalue" })).toThrow();
    expect(() =>
      LlmHeadersSchema.parse(
        Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`x-${i}`, "v"])),
      ),
    ).toThrow();
    expect(
      mergeLlmHeaders(
        { "X-Provider": "one", "X-Version": "old" },
        { "x-version": "new", "X-Request": "single" },
      ),
    ).toEqual({ "X-Provider": "one", "x-version": "new", "X-Request": "single" });
  });

  it("materializes the complete product settings without inventing a provider", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
    });

    expect(settings.providers.profiles).toEqual([]);
    expect(settings.capabilities).toEqual({
      agentOperationPointerEnabled: true,
      agentOperationPointerPace: "normal",
      domToolsEnabled: true,
      showUsageStats: false,
    });
    expect(settings.shortcuts).toMatchObject({
      panel: "x",
      translate: "alt+t",
      highlight: "alt+y",
      note: "alt+n",
      screenshot: "alt+s",
      screenshotMode: "page",
      highlightEngine: "mark",
      highlightColor: "yellow",
      noteColor: "blue",
    });
    expect(settings.extensions.globalToolsRaw).toBe("");
    expect(settings.providers.siteOverrides).toEqual({});
    expect(settings.services.drive.autoBackup).toBe(false);
    expect(settings.pageLayout).toEqual({});
    expect(settings.agent).toEqual({
      uiLocale: "system",
      uiTheme: "system",
      executionMode: "guarded",
      fullAccessEnabled: false,
      resumeInterruptedRuns: false,
      compactTimeoutSec: 300,
      conversationExportFormat: "json",
      conversationExportIncludeExecution: false,
      conversationExportIncludeAttachments: false,
      crossTabAutoRun: false,
      defaultConversationExecutionMode: "inherit",
      autoSteering: false,
      autoSteerOnComplete: false,
      autoSteeringModel: "",
      autoSteeringMax: 3,
      autoSteerPrompt: "",
      maxConversations: 10_000,
      historyDisplayMode: "context",
      runningSendMode: "queue",
      uiMode: "full",
      miniAnswerExpanded: true,
      miniHudOpen: true,
      fabEnabled: true,
      selectionToolbarEnabled: true,
      attachActivePageByDefault: true,
      pageNetworkHookEnabled: false,
      excludedSitePatterns: [
        "*.alipay.com",
        "*.paypal.com",
        "*.stripe.com",
        "*.cmbchina.com",
        "*.icbc.com.cn",
        "*.ccb.com",
        "*.bankofchina.com",
        "*.abchina.com",
        "*.chase.com",
        "*.bankofamerica.com",
      ],
      starterTemplates: [
        {
          label: "精炼总结当前页面",
          prompt: "帮我总结当前页面的内容，用精炼、有条理的语言提炼核心观点和关键结论。",
        },
        {
          label: "认知脚手架精学",
          prompt:
            "帮我真正学懂当前页面的内容。请你作为我的“认知脚手架”，不要一次性把所有内容全盘输出，而是将复杂内容拆解成便于理解的小步骤，一步一步循序渐进地引导我学习。每完成一步都用简短提问或互动确认我是否已经理解，等我确认掌握后再推进到下一步。整体按以下层次展开：\n1. 全局直觉：先用 1～2 句大白话说清它在解决什么问题、最核心的思路是什么，并给出接下来的学习路线图；\n2. 由浅入深：按从易到难的顺序分步拆解关键概念和推理链（每次只讲 1 个核心点），遇到专业术语用通俗类比或具体例子说明，讲完后确认我是否理解再继续；\n3. 系统框架：等关键概念都弄懂后，再将核心要点串成清晰的知识结构（指出各部分关系、适用边界或易混淆点）；\n4. 巩固检验：最后给出 2～3 个简短思考题或下一步追问方向，帮我确认是否真正掌握。\n现在请先从第 1 步开始。",
        },
        {
          label: "深度调研当前主题",
          prompt:
            "/research 结合当前页面主题进行深度调研，梳理背景、核心亮点、局限性与同类对比，并标注可靠来源。",
        },
        {
          label: "提取关键信息与要点",
          prompt:
            "帮我提取当前页面里的关键信息、数据或表格，整理成结构清晰、方便直接复用的清单或表格。",
        },
      ],
      settingsDensity: "medium",
      showAdvancedSettings: false,
      skipSettingsCloseConfirmation: true,
      holdToExplainEnabled: true,
      reasoningBankEnabled: true,
      trajectoryEnabled: false,
      llmRequestRecordingEnabled: false,
      trajectoryServerUploadEnabled: false,
      trajectoryMaxMiB: 128,
      trajectoryRetentionDays: 7,
      trajectoryScope: "site",
      desktopNotifications: true,
      notificationSound: "background_only",
      autoTabGroup: true,
      extensionEnabled: true,
    });
  });

  it("normalizes compact deadlines to the upstream range and 300 second default", () => {
    expect(
      SettingsSnapshotSchema.parse({ providers: { profiles: [] } }).agent.compactTimeoutSec,
    ).toBe(300);
    expect(
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        agent: { compactTimeoutSec: 5 },
      }).agent.compactTimeoutSec,
    ).toBe(10);
    expect(
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        agent: { compactTimeoutSec: 3_601 },
      }).agent.compactTimeoutSec,
    ).toBe(3_600);
  });

  it("accepts only the provider fields that can be overridden for one site", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [],
        siteOverrides: {
          "docs.example.com": {
            baseUrl: "https://site-provider.example/v1",
            apiKey: "",
            model: "site-model",
            translationModel: "site-translate",
            visionModel: "site-vision",
          },
        },
      },
      extensions: {
        sitePrompts: { "docs.example.com": "仅在文档站引用原文" },
      },
    });

    expect(settings.providers.siteOverrides["docs.example.com"]).toEqual({
      baseUrl: "https://site-provider.example/v1",
      apiKey: "",
      model: "site-model",
      translationModel: "site-translate",
      visionModel: "site-vision",
    });
    expect(settings.extensions.sitePrompts["docs.example.com"]).toBe("仅在文档站引用原文");
    expect(
      ProviderSettingsSchema.safeParse({
        profiles: [],
        siteOverrides: { "docs.example.com": { contextWindow: 123 } },
      }).success,
    ).toBe(false);
  });

  it("uses the upstream execution modes and rejects the replaced run-mode names", () => {
    expect(RunModeSchema.options).toEqual(["guarded", "read_only", "autonomous"]);
    expect(RunModeSchema.safeParse("observe").success).toBe(false);
    expect(RunModeSchema.safeParse("full-control").success).toBe(false);
  });

  it("defaults each independent high-risk permission to revoked", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
    });

    expect(settings.permissions).toEqual({
      remoteControl: { enabled: false, clientName: `${PRODUCT_NAME} Browser` },
      browserControl: { enabled: false },
      pageSource: { enabled: false },
      enhancedControl: { enabled: false },
      pageExtensions: { enabled: false },
      companion: { enabled: false },
    });
  });

  it("requires acknowledgement for enabled permissions and keeps credentials outside them", () => {
    const base = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
    });

    expect(
      SettingsSnapshotSchema.safeParse({
        ...base,
        permissions: {
          ...base.permissions,
          pageSource: { enabled: true },
        },
      }).success,
    ).toBe(false);
    expect(
      SettingsSnapshotSchema.safeParse({
        ...base,
        permissions: {
          ...base.permissions,
          companion: { enabled: false, apiKey: "secret" },
        },
      }).success,
    ).toBe(false);
  });

  it("rejects legacy permission fields so permissions remain the only grant source", () => {
    expect(
      SettingsSnapshotSchema.safeParse({
        providers: { profiles: [] },
        enhancedControl: { enabled: false },
      }).success,
    ).toBe(false);
    expect(
      SettingsSnapshotSchema.safeParse({
        providers: { profiles: [] },
        capabilities: { pageExtensionsEnabled: true },
      }).success,
    ).toBe(false);
    expect(
      SettingsSnapshotSchema.safeParse({
        providers: { profiles: [] },
        services: { companion: { enabled: true } },
      }).success,
    ).toBe(false);
  });

  it("uses the same canonical shortcut defaults for standalone domain parsing", () => {
    expect(ShortcutSettingsSchema.parse({})).toMatchObject({
      maximizePanel: "alt+shift+m",
      panel: "x",
      translate: "alt+t",
      highlight: "alt+y",
      note: "alt+n",
      screenshot: "alt+s",
      screenshotMode: "page",
      highlightEngine: "mark",
      highlightColor: "yellow",
      noteColor: "blue",
    });
  });

  it("derives the settings palette from the single V3 color source of truth", () => {
    // A color added to the store must become pickable without a second list to update, and "auto"
    // is a presentation mode rather than a swatch, so it must never reach the picker.
    for (const color of ANNOTATION_V3_PICKABLE_COLORS) {
      expect(ShortcutSettingsSchema.parse({ highlightColor: color }).highlightColor).toBe(color);
      expect(ShortcutSettingsSchema.parse({ noteColor: color }).noteColor).toBe(color);
    }
    expect(ShortcutSettingsSchema.safeParse({ highlightColor: "auto" }).success).toBe(false);
    expect(ANNOTATION_V3_COLORS).toEqual([...ANNOTATION_V3_PICKABLE_COLORS, "auto"]);
  });

  it("requires authenticated HTTP Server settings by default", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
    });

    expect(settings.services.server.authMode).toBe("token");
    expect(
      SettingsSnapshotSchema.safeParse({
        ...settings,
        services: {
          ...settings.services,
          server: { ...settings.services.server, authMode: "none" },
        },
      }).success,
    ).toBe(false);
  });

  it("rejects malformed shortcuts and custom tool JSON", () => {
    const base = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
    });

    expect(
      SettingsSnapshotSchema.safeParse({
        ...base,
        shortcuts: { ...base.shortcuts, translate: "alt plus a" },
      }).success,
    ).toBe(false);
    expect(
      SettingsSnapshotSchema.safeParse({
        ...base,
        extensions: { ...base.extensions, globalToolsRaw: "{not-json}" },
      }).success,
    ).toBe(false);
  });

  it("validates executable custom tools as a shared contract", () => {
    expect(
      CustomToolSchema.parse({
        name: "collect_headings",
        description: "Collect visible headings",
        parameters: {
          type: "object",
          properties: { limit: { type: "integer" } },
          additionalProperties: false,
        },
        implementation:
          "async (args) => [...document.querySelectorAll('h1,h2')].slice(0, args.limit)",
      }),
    ).toMatchObject({ name: "collect_headings", runtime: "page", connectOrigins: [] });
    expect(
      CustomToolSchema.parse({
        name: "fetch_docs",
        description: "Fetch docs",
        implementation: "async () => 'ok'",
        runtime: "privileged",
        connectOrigins: ["https://docs.example.com"],
      }),
    ).toMatchObject({ runtime: "privileged", connectOrigins: ["https://docs.example.com"] });
    expect(
      CustomToolSchema.safeParse({
        name: "bad_origin",
        description: "Bad origin",
        implementation: "async () => 'no'",
        connectOrigins: ["https://docs.example.com/path"],
      }).success,
    ).toBe(false);
    expect(
      CustomToolSchema.safeParse({
        name: "page_snapshot",
        description: "",
        parameters: {},
        implementation: "",
      }).success,
    ).toBe(false);
  });

  it("keeps page-provided tool authority inside its manifest", () => {
    expect(
      PageProvidedToolSchema.parse({
        name: "inspect_page",
        description: "Inspect the current page",
        parameters: { type: "object", properties: {} },
        manifest: {
          dom: "read",
          connectOrigins: ["https://api.example.test"],
          storage: "none",
          surfaces: ["agent"],
          timeoutMs: 10_000,
        },
      }),
    ).toEqual({
      name: "inspect_page",
      description: "Inspect the current page",
      parameters: { type: "object", properties: {} },
      manifest: {
        dom: "read",
        connectOrigins: ["https://api.example.test"],
        storage: "none",
        surfaces: ["agent"],
        timeoutMs: 10_000,
      },
    });
  });

  it("rejects a run snapshot event without a valid run record", () => {
    expect(
      RunSnapshotEnvelopeSchema.safeParse({
        version: 1,
        type: "run.snapshot",
        run: { id: createId("run"), status: "running" },
      }).success,
    ).toBe(false);
  });

  it("accepts a live run snapshot carrying its committed event type", () => {
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "running",
      target: { tabId: 7, frameId: 0, documentId: "document-1" },
      revision: 2,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 2,
    });

    expect(
      RunSnapshotEnvelopeSchema.parse({
        version: 1,
        type: "run.snapshot",
        run,
        eventType: "runtime_recovered",
      }),
    ).toMatchObject({ run, eventType: "runtime_recovered" });
  });

  it("rejects an annotation without an exact quote", () => {
    expect(
      AnnotationRecordSchema.safeParse({
        id: createId("annotation"),
        pageKey: "https://example.test/article",
        anchor: { exact: "", prefix: "before", suffix: "after", start: 7, end: 8 },
        color: "yellow",
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
  });

  it("requires a site identifier only for site-scoped memories", () => {
    expect(
      MemoryEntrySchema.safeParse({
        id: createId("memory"),
        scope: "site",
        content: "偏好中文",
        provenance: "user",
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
    expect(
      MemoryEntrySchema.safeParse({
        id: createId("memory"),
        scope: "global",
        site: "example.test",
        content: "偏好中文",
        provenance: "user",
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
  });

  it("accepts only declared Native Companion methods and maps them to capabilities", () => {
    expect(
      NativeRequestSchema.safeParse({
        version: 1,
        id: "request_1",
        method: "shell.execute",
        params: {},
      }).success,
    ).toBe(false);
    expect(nativeCapabilityForMethod("health")).toBeUndefined();
    expect(nativeCapabilityForMethod("filesystem.read")).toBe("filesystem");
    expect(nativeCapabilityForMethod("tts.speak")).toBe("tts");
    expect(nativeCapabilityForMethod("backup.save")).toBe("backup");
    expect(nativeCapabilityForMethod("tools.list")).toBe("tools");
    expect(nativeCapabilityForMethod("tools.call")).toBe("tools");
    expect(nativeCapabilityForMethod("http.fetch")).toBe("http");
    expect(nativeCapabilityForMethod("http.fetch_batch")).toBe("http");
  });
});

describe("uiMode", () => {
  it("defaults to full and rejects unknown modes", () => {
    const base = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
    expect(base.agent.uiMode).toBe("full");
    expect(
      SettingsSnapshotSchema.parse({ providers: { profiles: [] }, agent: { uiMode: "mini" } }).agent
        .uiMode,
    ).toBe("mini");
    expect(
      SettingsSnapshotSchema.safeParse({ providers: { profiles: [] }, agent: { uiMode: "hud" } })
        .success,
    ).toBe(false);
  });
});

describe("unbound runs and context references", () => {
  it("allows running unbound runs without a page target and rejects unbound runs with a target", () => {
    const base = {
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded" as const,
      status: "running" as const,
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    };

    expect(AgentRunSchema.parse({ ...base, contextScope: "unbound" })).toMatchObject({
      contextScope: "unbound",
    });

    expect(
      AgentRunSchema.safeParse({
        ...base,
        contextScope: "unbound",
        target: { tabId: 1, frameId: 0, documentId: "doc-1", url: "https://example.test/" },
      }).success,
    ).toBe(false);

    expect(AgentRunSchema.safeParse({ ...base, contextScope: "page" }).success).toBe(false);
    expect(AgentRunSchema.safeParse(base).success).toBe(false);
  });

  it("validates structured composer context references on AgentEnvironmentContextSchema", () => {
    const replyMessageId = createId("message");
    const parsed = AgentEnvironmentContextSchema.parse({
      references: [
        {
          kind: "selection",
          label: "选中：摘录",
          text: "摘录正文",
          sourceTitle: "文章",
          sourceUrl: "https://example.test/post",
        },
        { kind: "link", label: "链接：example.test", url: "https://example.test/docs" },
        { kind: "image", label: "图片：chart.png", url: "https://example.test/chart.png" },
        { kind: "page", label: "页面：首页", url: "https://example.test/" },
        {
          kind: "reply",
          label: "回复：上下文管理",
          text: "上下文管理包含三层策略",
          sourceMessageId: replyMessageId,
        },
      ],
    });
    expect(parsed.references).toHaveLength(5);
    expect(parsed.references?.[4]?.sourceMessageId).toBe(replyMessageId);
    expect(
      AgentEnvironmentContextSchema.safeParse({
        references: Array.from({ length: 6 }, (_, index) => ({
          kind: "page",
          label: `页 ${index}`,
        })),
      }).success,
    ).toBe(false);
  });

  it("persists structured quote references on user messages only", () => {
    const conversationId = createId("conversation");
    const replyMessageId = createId("message");
    const userMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "展开说说这点",
      references: [
        {
          kind: "reply",
          label: "回复：上下文管理",
          text: "上下文管理包含三层策略",
          sourceMessageId: replyMessageId,
        },
      ],
      createdAt: 10,
      updatedAt: 10,
    });
    expect(userMessage.references).toHaveLength(1);
    expect(userMessage.references?.[0]?.sourceMessageId).toBe(replyMessageId);

    expect(
      CanonicalMessageSchema.safeParse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "回复内容",
        references: [
          {
            kind: "selection",
            label: "选中：摘录",
            text: "摘录正文",
          },
        ],
        createdAt: 11,
        updatedAt: 11,
      }).success,
    ).toBe(false);
  });

  it("includes expected and actual types when tool argument validation fails", () => {
    expect(() =>
      validateToolArguments(
        { idx: "11" },
        {
          type: "object",
          properties: { idx: { type: "integer", minimum: 1 } },
          required: ["idx"],
          additionalProperties: false,
        },
      ),
    ).toThrow(/类型不符合schema（期望 integer，实际为 string）/);
  });

  it("normalizes snake_case <-> camelCase argument keys to canonical schema properties without masking unknown keys", () => {
    const batchSchema = {
      type: "object",
      properties: {
        queries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              query: { type: "string" },
              subDomain: { type: "string" },
              contentTypes: { type: "array", items: { type: "string" } },
              maxResults: { type: "integer", minimum: 1, maximum: 10 },
            },
            required: ["query"],
            additionalProperties: false,
          },
        },
      },
      required: ["queries"],
      additionalProperties: false,
    };
    const normalized = normalizeToolArgumentsToSchema(
      {
        queries: [
          {
            query: "DuoFlow",
            max_results: 5,
            sub_domain: "tech",
            content_types: ["news"],
          },
        ],
      },
      batchSchema,
    );
    expect(normalized).toEqual({
      queries: [
        {
          query: "DuoFlow",
          maxResults: 5,
          subDomain: "tech",
          contentTypes: ["news"],
        },
      ],
    });
    expect(() => validateToolArguments(normalized, batchSchema)).not.toThrow();

    // Truly unknown keys are NOT silently stripped and still fail strict validation.
    const withUnknown = normalizeToolArgumentsToSchema(
      { queries: [{ query: "DuoFlow", bogus_field: 1 }] },
      batchSchema,
    );
    expect(() => validateToolArguments(withUnknown, batchSchema)).toThrow(/bogus_field/);
  });
});
