import { describe, expect, it } from "vitest";

import {
  AgentRunSchema,
  AnnotationRecordSchema,
  ArtifactIdSchema,
  CanonicalMessageSchema,
  CustomToolSchema,
  createId,
  EnhancedControlSettingsSchema,
  MemoryEntrySchema,
  NativeRequestSchema,
  nativeCapabilityForMethod,
  ProviderProfileSchema,
  ProviderSettingsSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RunIdSchema,
  RunSnapshotEnvelopeSchema,
  RuntimePluginSchema,
  RuntimeTaskSchema,
  SettingsSnapshotSchema,
  ShortcutSettingsSchema,
  ToolCapabilitySchema,
} from "./index";

describe("shared contracts", () => {
  it("rejects an unversioned RPC request", () => {
    const parsed = RpcRequestSchema.safeParse({ id: "request-1", method: "run.list", params: {} });

    expect(parsed.success).toBe(false);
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

  it("stores a structured context summary boundary on a system message", () => {
    const throughMessageId = createId("message");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "system",
      content: "Earlier context summary",
      contextSummary: {
        throughMessageId,
        originalMessageCount: 24,
        estimatedTokens: 6400,
      },
      createdAt: 1,
      updatedAt: 1,
    });

    expect(message.contextSummary).toEqual({
      throughMessageId,
      originalMessageCount: 24,
      estimatedTokens: 6400,
    });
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
      toolCalls: [
        {
          id: "provider-call-1",
          name: "page_snapshot",
          arguments: { depth: 2 },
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
      },
    });

    expect(assistant.toolCalls).toEqual([
      {
        id: "provider-call-1",
        name: "page_snapshot",
        arguments: { depth: 2 },
      },
    ]);
    expect(tool.toolResult).toEqual({
      toolCallId: "provider-call-1",
      name: "page_snapshot",
      result: '{"title":"Fixture"}',
    });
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

  it("rejects a running run without a target document", () => {
    const parsed = AgentRunSchema.safeParse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "autonomous",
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
      mode: "autonomous",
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

  it("rejects Enhanced Page Control enabled without a recorded acknowledgement", () => {
    expect(
      EnhancedControlSettingsSchema.safeParse({ enabled: true, acknowledgedAt: undefined }).success,
    ).toBe(false);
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

  it("materializes the complete product settings without inventing a provider", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: false },
    });

    expect(settings.providers.profiles).toEqual([]);
    expect(settings.capabilities).toEqual({
      domToolsEnabled: true,
      runJsEnabled: false,
      showUsageStats: false,
      pageRuntimePluginsEnabled: false,
    });
    expect(settings.shortcuts).toMatchObject({
      panel: "a",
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
    expect(settings.services.drive.autoBackup).toBe(false);
    expect(settings.pageLayout).toEqual({});
    expect(settings.agent).toEqual({
      resumeInterruptedRuns: false,
      autoSteering: false,
      autoSteeringModel: "",
      autoSteeringMax: 3,
      maxConversations: 10_000,
      historyDisplayMode: "context",
      reasoningBankEnabled: false,
      desktopNotifications: true,
    });
  });

  it("uses the same canonical shortcut defaults for standalone domain parsing", () => {
    expect(ShortcutSettingsSchema.parse({})).toMatchObject({
      panel: "a",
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

  it("requires authenticated HTTP Server settings by default", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: false },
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
      enhancedControl: { enabled: false },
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
    ).toMatchObject({ name: "collect_headings" });
    expect(
      CustomToolSchema.safeParse({
        name: "page_snapshot",
        description: "",
        parameters: {},
        implementation: "",
      }).success,
    ).toBe(false);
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
      mode: "autonomous",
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
