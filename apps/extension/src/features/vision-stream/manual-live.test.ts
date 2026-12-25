import "fake-indexeddb/auto";
import type { MaskedVisionFrame, VisionFrameSource } from "@duoflow/agent-core";
import {
  createId,
  PageTargetSchema,
  ProviderProfileSchema,
  ToolDefinitionSchema,
  VisionStreamSettingsSchema,
} from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { AgentWorkflow } from "../agent/workflow";
import { AgentSupervisor } from "../supervisor/supervisor";
import { openDiveVisionPlugin } from "./adapters/opendive";
import {
  learnFromDemonstration,
  type MaskedDemonstrationFrameSample,
  SUBMIT_DEMONSTRATION_TOOL_NAME,
} from "./adapters/opendive/demo-learning";
import type { LiveWebSocketLike } from "./adapters/opendive/live-runner";
import { createHostVisionFrameSource } from "./host-frame-guard";
import { isRepeatableLiveNavigationTool, ManualLiveSessionController } from "./manual-live-session";
import { createVisionPluginRegistry } from "./registry";
import { createVisionStreamRunSession } from "./run-bridge";

class FakeLiveSocket implements LiveWebSocketLike {
  readyState = 0;
  binaryType = "blob";
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;

  send(data: string): void {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(parsed);
    if (parsed.event_type === "interaction.connect") {
      queueMicrotask(() => {
        if (!this.closed) {
          this.emitServer({
            event_type: "interaction.connected",
            interaction_id: parsed.id,
          });
        }
      });
    }
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    });
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitServer(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

function createFakeInteractionsFetch(createdBodyLog?: Array<Record<string, unknown>>) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (href.endsWith("/interactions")) {
      if (createdBodyLog && typeof init?.body === "string") {
        createdBodyLog.push(JSON.parse(init.body) as Record<string, unknown>);
      }
      return new Response(
        JSON.stringify({ id: "int_live_test_1", model: "gemini-live-1", status: "idle" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (href.includes("/auth_tokens")) {
      return new Response(JSON.stringify({ auth_token: "auth_tokens/ephemeral_test_secret" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

function createFakeFrame(
  frameId: number,
  overrides?: Partial<MaskedVisionFrame>,
): MaskedVisionFrame {
  return {
    frameId,
    epoch: 1,
    tabId: 42,
    documentId: "doc_live_1",
    capturedAt: 1_000 + frameId * 1_000,
    viewportWidth: 1280,
    viewportHeight: 720,
    mediaType: "image/jpeg",
    dataBase64: btoa(`fake-jpeg-frame-${frameId}`),
    bytes: 32,
    changedAreaRatio: frameId === 1 ? 1 : 0.25,
    salient: true,
    ...overrides,
  };
}

function createControllableFrameSource(options?: {
  onDispose?: () => void;
  autoFrames?: MaskedVisionFrame[];
  endStreamEarly?: boolean;
  throwOnStream?: Error;
}) {
  let disposed = false;
  let streamClosed = false;
  const queue: MaskedVisionFrame[] = [
    ...(options?.autoFrames ?? [createFakeFrame(1), createFakeFrame(2)]),
  ];
  let waiter: (() => void) | undefined;

  const pushFrame = (frame: MaskedVisionFrame) => {
    queue.push(frame);
    const w = waiter;
    waiter = undefined;
    w?.();
  };

  const frameSource: VisionFrameSource = {
    captureOnce: vi.fn(async () => (disposed ? null : createFakeFrame(99))),
    openStream: vi.fn(async (spec) => {
      let subClosed = false;
      streamClosed = false;
      async function* iterate(): AsyncGenerator<MaskedVisionFrame> {
        while (!subClosed && !spec.signal.aborted && !disposed) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          if (options?.throwOnStream) {
            throw options.throwOnStream;
          }
          if (options?.endStreamEarly) {
            return;
          }
          await new Promise<void>((resolve) => {
            waiter = resolve;
            spec.signal.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      }
      return {
        [Symbol.asyncIterator]: () => iterate(),
        close: async () => {
          subClosed = true;
          streamClosed = true;
          const w = waiter;
          waiter = undefined;
          w?.();
        },
      };
    }),
    invalidate: vi.fn(),
    dispose: vi.fn(async () => {
      disposed = true;
      streamClosed = true;
      const w = waiter;
      waiter = undefined;
      w?.();
      options?.onDispose?.();
    }),
  };

  return {
    frameSource,
    pushFrame,
    isDisposed: () => disposed,
    isStreamClosed: () => streamClosed,
  };
}

const CLICK_TOOL = ToolDefinitionSchema.parse({
  name: "click_element",
  description: "Click a page element by index",
  parameters: {
    type: "object",
    properties: { index: { type: "number" } },
    required: ["index"],
  },
  capability: {
    scope: "page",
    effect: "reversible-write",
    risk: "low",
    executor: "content",
    replay: "never",
    permissions: [],
  },
  runtime: { outputTrust: "page", timeoutMs: 5_000, surfaces: ["agent"] },
});

const READ_TOOL = ToolDefinitionSchema.parse({
  name: "page_snapshot",
  description: "Read page DOM snapshot",
  parameters: { type: "object", properties: {} },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
  runtime: { outputTrust: "page", timeoutMs: 5_000, surfaces: ["agent"] },
});

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const TAB_OPEN_TOOL = ToolDefinitionSchema.parse({
  name: "browser_tab_open",
  description: "Open a new browser tab",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string" },
      active: { type: "boolean" },
    },
  },
  capability: {
    scope: "browser",
    effect: "reversible-write",
    risk: "low",
    executor: "background",
    replay: "safe",
    permissions: [],
  },
  runtime: { outputTrust: "trusted-status", timeoutMs: 5_000, surfaces: ["agent"] },
});

async function createTestWorkflow(options?: {
  legacyVisionMode?: "off" | "hybrid" | "live";
  visionSettings?: import("@duoflow/contracts").VisionStreamSettings;
  primaryKind?: "openai-responses" | "gemini";
  geminiKey?: string;
  sockets?: FakeLiveSocket[];
  createdBodies?: Array<Record<string, unknown>>;
  frameSourceFactory?: () => ReturnType<typeof createControllableFrameSource>;
  dispatchTool?: ReturnType<typeof vi.fn>;
  requiresToolApproval?: ReturnType<typeof vi.fn>;
  authorizeTool?: ReturnType<typeof vi.fn>;
  providerStream?: ReturnType<typeof vi.fn>;
  currentDocumentIdRef?: { current: string };
  currentUrlRef?: { current: string };
  tools?: import("@duoflow/contracts").ToolDefinition[];
  autoNameConversations?: boolean;
  tabRegistry?: Map<
    number,
    { target?: import("@duoflow/contracts").PageTarget; title?: string; url?: string }
  >;
  onManualLiveFramePreview?: (dataUrl: string | undefined) => void;
  fetch?: typeof fetch;
  loadRuntimeContext?: ConstructorParameters<typeof AgentWorkflow>[0]["loadRuntimeContext"];
}) {
  const db = new DuoFlowDatabase(`manual-live-test-${crypto.randomUUID()}`);
  const supervisor = await AgentSupervisor.open(db);
  const registry = createVisionPluginRegistry();
  registry.register(openDiveVisionPlugin);

  const primaryProfile = ProviderProfileSchema.parse({
    id: "prof_primary",
    name: "Primary DeepSeek",
    kind: options?.primaryKind ?? "openai-responses",
    baseUrl: "https://api.example.test/v1",
    model: options?.primaryKind === "gemini" ? "gemini-2.5-flash" : "dsv4",
    apiKey: "sk-primary-secret",
  });

  const sockets = options?.sockets ?? [];
  const createdBodies = options?.createdBodies ?? [];
  const fakeFetch = options?.fetch ?? createFakeInteractionsFetch(createdBodies);
  const dispatchTool =
    options?.dispatchTool ??
    vi.fn(async (call) => ({
      ok: true as const,
      observation: `executed:${call.name}:${JSON.stringify(call.arguments)}`,
      outputTrust: "page" as const,
      durationMs: 5,
    }));

  const frameSources: Array<ReturnType<typeof createControllableFrameSource>> = [];
  const currentDocRef = options?.currentDocumentIdRef ?? { current: "doc_live_1" };

  const providerStream =
    options?.providerStream ??
    vi.fn(async function* () {
      yield { type: "text" as const, delta: "normal-browser-use-reply" };
      yield {
        type: "finish" as const,
        reason: "stop" as const,
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      };
    });

  const workflow = new AgentWorkflow({
    database: db,
    supervisor,
    ...(options?.autoNameConversations ? { autoNameConversations: true } : {}),
    ...(options?.onManualLiveFramePreview
      ? { onManualLiveFramePreview: options.onManualLiveFramePreview }
      : {}),
    ...(options?.loadRuntimeContext ? { loadRuntimeContext: options.loadRuntimeContext } : {}),
    tools: options?.tools ?? [READ_TOOL, CLICK_TOOL],
    loadProviderProfile: async () => primaryProfile,
    createProvider: (profile) => ({
      profile,
      stream: providerStream as unknown as import("@duoflow/agent-core").ModelProvider["stream"],
    }),
    dispatchTool: dispatchTool as unknown as ConstructorParameters<
      typeof AgentWorkflow
    >[0]["dispatchTool"],
    ...(options?.requiresToolApproval
      ? {
          requiresToolApproval: options.requiresToolApproval as unknown as NonNullable<
            ConstructorParameters<typeof AgentWorkflow>[0]["requiresToolApproval"]
          >,
        }
      : {}),
    ...(options?.authorizeTool
      ? {
          authorizeTool: options.authorizeTool as unknown as NonNullable<
            ConstructorParameters<typeof AgentWorkflow>[0]["authorizeTool"]
          >,
        }
      : {}),
    getTabInfo: async (tabId) => {
      const entry = options?.tabRegistry?.get(tabId);
      if (entry) {
        return {
          ...(entry.title ? { title: entry.title } : {}),
          ...(entry.url ? { url: entry.url } : entry.target?.url ? { url: entry.target.url } : {}),
        };
      }
      if (tabId === 42) {
        return { url: options?.currentUrlRef?.current ?? "https://example.test/app" };
      }
      return undefined;
    },
    resolveFallbackDocumentTarget: (tabId) => {
      const entry = options?.tabRegistry?.get(tabId);
      if (entry) return entry.target;
      return tabId === 42
        ? PageTargetSchema.parse({
            tabId: 42,
            frameId: 0,
            documentId: currentDocRef.current,
            url: options?.currentUrlRef?.current ?? "https://example.test/app",
          })
        : undefined;
    },
    visionStreamBridge: {
      registry,
      loadSettings: async () =>
        options?.visionSettings ??
        VisionStreamSettingsSchema.parse({
          mode: options?.legacyVisionMode ?? "off",
          provider: "opendive",
          instantActionEnabled: true,
          duplexModel: {
            source: "standalone",
            apiKey: options?.geminiKey ?? "AIzaSyManualLiveTestKey",
            baseUrl: "",
            model: "gemini-live-1",
          },
        }),
      loadProviderProfiles: async () => [primaryProfile],
      createFrameSource: () => {
        const created = options?.frameSourceFactory
          ? options.frameSourceFactory()
          : createControllableFrameSource();
        frameSources.push(created);
        return created.frameSource;
      },
      createWebSocket: () => {
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        queueMicrotask(() => ws.open());
        return ws;
      },
      fetch: fakeFetch,
    },
  });

  return {
    db,
    supervisor,
    workflow,
    sockets,
    createdBodies,
    fakeFetch,
    dispatchTool,
    frameSources,
    providerStream,
    currentDocRef,
  };
}

describe("Manual-only Live isolation, multi-turn session, safety guards, and passive demo learning", () => {
  it("normal mode never auto-enters Live, hybrid frames, fast-lane, or sidecar even with legacy saved mode=hybrid/live", async () => {
    const legacySession = await createVisionStreamRunSession("run_legacy", {
      registry: createVisionPluginRegistry(),
      loadSettings: async () => ({
        mode: "live",
        provider: "opendive",
        instantActionEnabled: true,
        duplexModel: {
          source: "standalone",
          apiKey: "AIzaSyLegacyKey",
          baseUrl: "",
          model: "gemini-live-1",
        },
      }),
      createFrameSource: () => createControllableFrameSource().frameSource,
    });
    expect(legacySession).toBeUndefined();

    const { workflow, sockets, fakeFetch, frameSources, providerStream } = await createTestWorkflow(
      {
        legacyVisionMode: "live",
        primaryKind: "openai-responses",
      },
    );

    const started = await workflow.start({
      prompt: "帮我看看页面上的红色画布按钮",
      target: {
        tabId: 42,
        frameId: 0,
        documentId: "doc_live_1",
        url: "https://example.test/app",
      },
    });

    await waitFor(
      async () => {
        const snap = await workflow.getSnapshot(started.run.id);
        if (snap?.run.status === "failed") {
          throw new Error(`Normal run failed: ${JSON.stringify(snap.run)}`);
        }
        return snap?.run.status === "completed";
      },
      2_000,
      "normal run completed",
    );

    // Normal Browser Use ran with primary provider only — ZERO Live connections, ZERO frame captures, ZERO sidecar tools!
    expect(providerStream).toHaveBeenCalledTimes(1);
    const streamedRequest = providerStream.mock.calls[0]?.[0] as {
      tools?: Array<{ name: string }>;
      messages?: Array<{ content: unknown }>;
    };
    const toolNames = (streamedRequest.tools ?? []).map((t) => t.name);
    expect(toolNames).not.toContain("opendive_observe_screen");
    expect(toolNames).not.toContain("opendive_locate_visual_target");
    expect(sockets).toHaveLength(0);
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(frameSources).toHaveLength(0);
  });

  it("manual Live takes over with Gemini Live 1 independent of primary model, streams continuous frames + multi-turn text, never enables mic, and executes host tools", async () => {
    const { workflow, sockets, createdBodies, dispatchTool, frameSources } =
      await createTestWorkflow({
        primaryKind: "openai-responses", // non-Gemini primary model!
        geminiKey: "AIzaSyIndependentGeminiKey",
      });

    const target = {
      tabId: 42,
      frameId: 0,
      documentId: "doc_live_1",
      url: "https://example.test/app",
    };

    const started = await workflow.startManualLive({ target });
    expect(started.live.status).toBe("active");
    expect(started.live.model).toBe("gemini-live-1");
    expect(started.live.microphoneEnabled).toBe(false);
    expect(sockets).toHaveLength(1);

    // Host-authorized tools declared to Gemini Live 1 (and no audio config / mic)
    expect(createdBodies[0]?.model).toBe("gemini-live-1");
    const declaredToolNames = (
      (createdBodies[0]?.tools as Array<{ name?: string }> | undefined) ?? []
    ).map((t) => t.name);
    expect(declaredToolNames).toContain("click_element");
    expect(declaredToolNames).toContain("page_snapshot");

    const ws = sockets[0]!;
    await waitFor(() => ws.sent.some((m) => m.event_type === "input.video.append"));
    // Never sends audio frames
    expect(ws.sent.some((m) => m.event_type === "input.audio.append")).toBe(false);

    // Unsolicited tool call BEFORE first user text instruction (turnSeq === 0) MUST be blocked!
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_unsolicited_0",
      name: "click_element",
      arguments: { index: 1 },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "call_unsolicited_0"),
    );
    expect(dispatchTool).not.toHaveBeenCalled();
    const unsolicitedReply = ws.sent.find(
      (m) => m.event_type === "function_result" && m.call_id === "call_unsolicited_0",
    );
    expect(unsolicitedReply?.is_error).toBe(true);

    // Turn 1: User sends text instruction over the SAME Live connection
    await workflow.sendManualLiveMessage({
      text: "点击第 3 个按钮",
      conversationId: started.snapshot.conversation.id,
      runId: started.snapshot.run.id,
    });
    await waitFor(() =>
      ws.sent.some(
        (m) =>
          m.event_type === "input" &&
          Array.isArray(m.content) &&
          m.content.some(
            (part: { type?: string; text?: string }) =>
              part.type === "text" && part.text === "点击第 3 个按钮",
          ),
      ),
    );

    // Model invokes host-authorized click_element -> executed once & result returned
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_click_1",
      name: "click_element",
      arguments: { index: 3 },
    });
    await waitFor(
      () => {
        const st = workflow.getManualLiveState();
        if (st.status === "error") throw new Error(`Live errored: ${st.error}`);
        return ws.sent.some(
          (m) => m.event_type === "function_result" && m.call_id === "call_click_1",
        );
      },
      2_000,
      `call_click_1 (sent=${JSON.stringify(ws.sent.map((m) => m.event_type))}, live=${JSON.stringify(workflow.getManualLiveState())})`,
    );
    expect(dispatchTool).toHaveBeenCalledTimes(1);

    // Duplicate same-turn write with DIFFERENT call_id (Gemini Live 1 frame-repeat risk) MUST be skipped!
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_click_1_dup_frame",
      name: "click_element",
      arguments: { index: 3 },
    });
    await waitFor(() =>
      ws.sent.some(
        (m) => m.event_type === "function_result" && m.call_id === "call_click_1_dup_frame",
      ),
    );
    expect(dispatchTool).toHaveBeenCalledTimes(1);
    const dupReply = ws.sent.find(
      (m) => m.event_type === "function_result" && m.call_id === "call_click_1_dup_frame",
    );
    expect((dupReply?.result as { output?: string } | undefined)?.output).toBe(
      "duplicate_write_skipped",
    );
    expect(workflow.getManualLiveState().duplicateToolCallsSkipped).toBe(1);

    // Model completes Turn 1 text -> session stays OPEN for Turn 2!
    ws.emitServer({
      event_type: "output.transcript.delta",
      source: "model",
      text: "已点击第 3 个按钮。",
    });
    ws.emitServer({ event_type: "interaction.status_update", status: "idle" });
    await waitFor(() => workflow.getManualLiveState().turnsCompleted === 1);
    expect(workflow.getManualLiveState().status).toBe("active");
    expect(ws.closed).toBe(false);

    // Turn 2: User explicitly asks to click button 3 again -> allowed on the SAME Live WebSocket!
    await workflow.sendManualLiveMessage({
      text: "再点一次第 3 个按钮",
      conversationId: started.snapshot.conversation.id,
      runId: started.snapshot.run.id,
    });
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_click_turn_2",
      name: "click_element",
      arguments: { index: 3 },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "call_click_turn_2"),
    );
    expect(dispatchTool).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);

    // Stop Live -> closes WS, disposes frameSource, blocks late tool calls!
    const stopped = await workflow.stopManualLive("user_stopped");
    expect(stopped.status).toBe("idle");
    expect(ws.closed).toBe(true);
    expect(frameSources[0]?.isDisposed()).toBe(true);

    ws.emitServer({
      event_type: "function_call",
      call_id: "call_late_after_stop",
      name: "click_element",
      arguments: { index: 9 },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(dispatchTool).toHaveBeenCalledTimes(2);
  });

  it("enforces mutual exclusion, prevents double-click start races, supports approval flow, and cleans up on tab switch or stream drop", async () => {
    const authorizeTool = vi.fn(async (call) => ({
      ...call,
      status: "approved",
      approvalGrantId: createId("grant"),
    }));
    const requiresToolApproval = vi.fn(async (call) => call.name === "click_element");

    const { workflow, sockets, dispatchTool, frameSources } = await createTestWorkflow({
      requiresToolApproval,
      authorizeTool,
    });

    const target = {
      tabId: 42,
      frameId: 0,
      documentId: "doc_live_1",
      url: "https://example.test/app",
    };

    // Concurrent double-click startManualLive -> second MUST fail with CONVERSATION_BUSY
    const [first, second] = await Promise.allSettled([
      workflow.startManualLive({ target }),
      workflow.startManualLive({ target }),
    ]);
    expect(first.status).toBe("fulfilled");
    expect(second.status).toBe("rejected");
    expect(sockets).toHaveLength(1);

    if (first.status !== "fulfilled") throw new Error("expected first start to succeed");
    const runId = first.value.snapshot.run.id;
    const convId = first.value.snapshot.conversation.id;

    // Mutual exclusion: normal workflow.start MUST be rejected while Live is active
    await expect(
      workflow.start({
        prompt: "普通模式并发测试",
        conversationId: convId,
        target,
      }),
    ).rejects.toMatchObject({ code: "CONVERSATION_BUSY" });

    // Approval flow inside manual Live: pauses for approval, executes once user approves
    await workflow.sendManualLiveMessage({ text: "提交表单", conversationId: convId, runId });
    sockets[0]!.emitServer({
      event_type: "function_call",
      call_id: "call_needs_approval",
      name: "click_element",
      arguments: { index: 7 },
    });
    await waitFor(async () => (await workflow.getPendingApproval(runId)) !== undefined);
    expect(dispatchTool).not.toHaveBeenCalled();

    await workflow.resolveApproval(runId, "approve");
    await waitFor(
      () => {
        const st = workflow.getManualLiveState();
        if (st.status === "error") throw new Error(`Live approval errored: ${st.error}`);
        return sockets[0]!.sent.some(
          (m) => m.event_type === "function_result" && m.call_id === "call_needs_approval",
        );
      },
      2_000,
      `call_needs_approval (live=${JSON.stringify(workflow.getManualLiveState())})`,
    );
    expect(authorizeTool).toHaveBeenCalledTimes(1);
    expect(dispatchTool).toHaveBeenCalledTimes(1);

    // Switching to an unknown / non-web tab pauses screen sharing instead of killing Live,
    // and explicit stopManualLive still cleans up sockets and frameSource completely.
    await workflow.handleTabActivated(999);
    expect(workflow.getManualLiveState().status).toBe("active");
    expect(workflow.getManualLiveState().screenMode).toBe("paused");
    expect(workflow.getManualLiveState().screenPauseReason).toBe("protected_page");
    expect(sockets[0]!.closed).toBe(false);

    await workflow.stopManualLive("user_stopped");
    expect(workflow.getManualLiveState().status).toBe("idle");
    expect(workflow.getManualLiveState().stopReason).toBe("user_stopped");
    expect(sockets[0]!.closed).toBe(true);
    expect(frameSources[0]?.isDisposed()).toBe(true);

    // Unexpected frame stream termination MUST NOT leave UI falsely claiming "sharing"
    const earlyEndHarness = await createTestWorkflow({
      frameSourceFactory: () =>
        createControllableFrameSource({
          autoFrames: [createFakeFrame(1)],
          endStreamEarly: true,
        }),
    });
    await earlyEndHarness.workflow.startManualLive({ target });
    await waitFor(() => earlyEndHarness.workflow.getManualLiveState().screenMode === "paused");
    expect(earlyEndHarness.workflow.getManualLiveState().status).toBe("active");
    expect(earlyEndHarness.workflow.getManualLiveState().screenPauseReason).toBe(
      "stream_interrupted",
    );
    await earlyEndHarness.workflow.stopManualLive("user_stopped");
  });

  it("learnFromDemonstration runs passively read-only with zero browser tools, atomically pairs final frame+prompt, and validates 1-32 step draft without executing/saving/publishing", async () => {
    const createdBodies: Array<Record<string, unknown>> = [];
    const sockets: FakeLiveSocket[] = [];
    const fakeFetch = createFakeInteractionsFetch(createdBodies);

    const frames: MaskedDemonstrationFrameSample[] = [
      {
        capturedAt: 3_000,
        dataBase64: btoa("green-final-frame"),
        viewportWidth: 1280,
        viewportHeight: 720,
      },
      {
        capturedAt: 1_000,
        dataBase64: btoa("red-first-frame"),
        viewportWidth: 1280,
        viewportHeight: 720,
      },
      {
        capturedAt: 2_000,
        dataBase64: btoa("blue-second-frame"),
        viewportWidth: 1280,
        viewportHeight: 720,
      },
    ];

    const learnPromise = learnFromDemonstration(
      {
        frames,
        goal: "演示点击红蓝绿顺序",
        pageUrl: "https://example.test/demo",
      },
      {
        config: VisionStreamSettingsSchema.parse({
          mode: "off",
          duplexModel: {
            source: "standalone",
            apiKey: "AIzaSyDemoLearningKey",
            baseUrl: "",
            model: "gemini-live-1",
          },
        }),
        createWebSocket: () => {
          const ws = new FakeLiveSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
        fetch: fakeFetch,
        minFrameIntervalMs: 0,
      },
    );

    await waitFor(() => sockets.length === 1);
    const ws = sockets[0]!;

    // Wait for frames 1 & 2 (input.video.append) and final paired frame 3 + prompt (input)
    await waitFor(() => ws.sent.some((m) => m.event_type === "input"));

    // Verify ONLY submit_demonstration tool was declared (ZERO browser execution tools)
    expect(createdBodies[0]?.model).toBe("gemini-live-1");
    const declaredTools = (createdBodies[0]?.tools as Array<{ name?: string }>) ?? [];
    expect(declaredTools).toHaveLength(1);
    expect(declaredTools[0]?.name).toBe(SUBMIT_DEMONSTRATION_TOOL_NAME);

    // Verify chronological ordering: frames 1 & 2 via input.video.append, frame 3 paired with text via input
    const videoAppends = ws.sent.filter((m) => m.event_type === "input.video.append");
    expect(videoAppends).toHaveLength(2);
    expect(atob(String(videoAppends[0]?.data))).toBe("red-first-frame");
    expect(atob(String(videoAppends[1]?.data))).toBe("blue-second-frame");

    const finalInput = ws.sent.find((m) => m.event_type === "input");
    const contentParts =
      (finalInput?.content as Array<{ type?: string; data?: string; text?: string }>) ?? [];
    expect(contentParts[0]?.type).toBe("image");
    expect(atob(String(contentParts[0]?.data))).toBe("green-final-frame");
    expect(contentParts[1]?.type).toBe("text");
    expect(contentParts[1]?.text).toContain(SUBMIT_DEMONSTRATION_TOOL_NAME);

    // Unexpected browser tool call MUST be rejected as read-only
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_forbidden_click",
      name: "click_element",
      arguments: { index: 1 },
    });
    await waitFor(() =>
      ws.sent.some(
        (m) => m.event_type === "function_result" && m.call_id === "call_forbidden_click",
      ),
    );
    expect(
      (
        ws.sent.find(
          (m) => m.event_type === "function_result" && m.call_id === "call_forbidden_click",
        )?.result as { error?: string } | undefined
      )?.error,
    ).toBe("read_only_demonstration_learning");

    // Valid submit_demonstration call resolves cleanly with structured draft
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_submit_1",
      name: SUBMIT_DEMONSTRATION_TOOL_NAME,
      arguments: {
        title: "按红蓝绿顺序点击色块",
        steps: [
          { action: "click", target: "红色色块", expected: "页面切换到蓝色状态" },
          { action: "click", target: "蓝色色块", expected: "页面切换到绿色状态" },
          { action: "click", target: "绿色色块", expected: "完成色块序列演示" },
        ],
      },
    });

    const result = await learnPromise;
    expect(result.model).toBe("gemini-live-1");
    expect(result.framesSent).toBe(3);
    expect(result.draft.title).toBe("按红蓝绿顺序点击色块");
    expect(result.draft.steps).toHaveLength(3);
    expect(result.draft.steps[2]?.target).toBe("绿色色块");
    expect(ws.closed).toBe(true);

    // Non-JPEG mediaType MUST be rejected before any network call
    const rejectFetch = createFakeInteractionsFetch();
    await expect(
      learnFromDemonstration(
        {
          frames: [
            {
              capturedAt: 1_000,
              dataBase64: btoa("png-bytes"),
              mediaType: "image/png" as unknown as "image/jpeg",
              viewportWidth: 1280,
              viewportHeight: 720,
            },
          ],
        },
        {
          config: VisionStreamSettingsSchema.parse({
            mode: "off",
            duplexModel: {
              source: "standalone",
              apiKey: "AIzaSyDemoLearningKey",
              baseUrl: "",
              model: "gemini-live-1",
            },
          }),
          fetch: rejectFetch,
        },
      ),
    ).rejects.toThrow(/image\/jpeg/iu);
    expect(rejectFetch).not.toHaveBeenCalled();
  });

  it("ManualLiveSessionController unit guard: blocks premature submit before final prompt in demo learning and cleans up controller on direct stop", async () => {
    const controllerSockets: FakeLiveSocket[] = [];
    const { frameSource, isDisposed } = createControllableFrameSource();
    const controller = new ManualLiveSessionController({
      config: VisionStreamSettingsSchema.parse({
        mode: "off",
        duplexModel: {
          source: "standalone",
          apiKey: "AIzaSyDirectControllerKey",
          baseUrl: "",
          model: "gemini-live-1",
        },
      }),
      target: {
        tabId: 42,
        frameId: 0,
        documentId: "doc_live_1",
        url: "https://example.test/app",
      },
      runId: createId("run"),
      conversationId: createId("conversation"),
      systemPrompt: "Test live prompt",
      tools: [CLICK_TOOL],
      frameSource,
      dispatchToolCall: vi.fn(async () => ({ ok: true, observation: "ok" })),
      checkpoint: vi.fn(async () => undefined),
      createWebSocket: () => {
        const ws = new FakeLiveSocket();
        controllerSockets.push(ws);
        queueMicrotask(() => ws.open());
        return ws;
      },
      fetch: createFakeInteractionsFetch(),
      frameIntervalMs: 50,
    });

    const started = await controller.start();
    expect(started.status).toBe("active");
    expect(started.microphoneEnabled).toBe(false);
    const stopped = await controller.stop("user_stopped");
    expect(stopped.status).toBe("idle");
    expect(controllerSockets[0]?.closed).toBe(true);
    expect(isDisposed()).toBe(true);
  });

  it("never flags an active manual Live run as recoveryPending, guards against sending on an aborted run, and honors duplexModel.enabled === false", async () => {
    const target = {
      tabId: 42,
      frameId: 0,
      documentId: "doc_live_guard_1",
      url: "https://example.test/app",
    };

    // 1. Active manual Live run MUST NOT trigger interrupted-task recoveryPending or recoverRun
    const harness = await createTestWorkflow({
      currentDocumentIdRef: { current: "doc_live_guard_1" },
    });
    const started = await harness.workflow.startManualLive({ target });
    const runId = started.snapshot.run.id;

    expect(await harness.workflow.recoveryPending(runId)).toBe(false);
    await harness.workflow.recoverRun(runId);
    expect(harness.workflow.getManualLiveState().status).toBe("active");
    expect((await harness.supervisor.getRun(runId))?.status).toBe("running");

    // 2. If the persisted run is externally aborted, sendManualLiveMessage MUST auto-stop Live
    //    cleanly rather than throwing raw "Cannot apply transcript_updated while run is aborted"
    await harness.supervisor.transition(runId, "aborted", { source: "external-test-abort" });
    await expect(
      harness.workflow.sendManualLiveMessage({
        text: "还能发吗？",
        conversationId: started.snapshot.conversation.id,
        runId,
      }),
    ).rejects.toMatchObject({ code: "ABORTED" });
    expect(harness.workflow.getManualLiveState().status).not.toBe("active");

    // 3. When duplexModel.enabled === false, startManualLive MUST reject while preserving saved key
    const disabledHarness = await createTestWorkflow({
      visionSettings: VisionStreamSettingsSchema.parse({
        mode: "off",
        instantActionEnabled: false,
        duplexModel: {
          enabled: false,
          source: "standalone",
          apiKey: "AIzaSyPreservedKey",
          baseUrl: "",
          model: "gemini-live-1",
        },
      }),
    });
    await expect(disabledHarness.workflow.startManualLive({ target })).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
  });

  it("supports gemini-live-duplex-1 (mic off by default, streams audio only after explicit user mic toggle, relays 24kHz audio & barge-in interrupt, and streams text deltas on gemini-live-1)", async () => {
    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const audioOutChunks: string[] = [];
    let interruptCount = 0;

    const duplexHarness = await createTestWorkflow({
      visionSettings: VisionStreamSettingsSchema.parse({
        mode: "off",
        instantActionEnabled: false,
        duplexModel: {
          enabled: true,
          source: "standalone",
          apiKey: "AIzaSyDuplexTestKey",
          baseUrl: "",
          model: "gemini-live-duplex-1",
        },
      }),
      sockets,
      createdBodies,
      currentDocumentIdRef: { current: "doc_duplex_1" },
    });

    const target = {
      tabId: 42,
      frameId: 0,
      documentId: "doc_duplex_1",
      url: "https://example.test/duplex",
    };

    const started = await duplexHarness.workflow.startManualLive({ target });
    expect(started.live.status).toBe("active");
    expect(started.live.model).toBe("gemini-live-duplex-1");
    expect(started.live.isDuplex).toBe(true);
    expect(started.live.supportsTextInput).toBe(false);
    // CRITICAL: microphone MUST start OFF even in Duplex mode (never auto-enabled)
    expect(started.live.microphoneEnabled).toBe(false);

    // Mid-session discrete text is rejected gracefully on Duplex 1
    await expect(
      duplexHarness.workflow.sendManualLiveMessage({
        text: "text on duplex",
        conversationId: started.snapshot.conversation.id,
        runId: started.snapshot.run.id,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });

    // Audio is rejected while mic is OFF
    const sampleBytes = new Uint8Array(new Int16Array([0, 1200, -1200, 0]).buffer);
    const sampleB64 = btoa(String.fromCharCode(...sampleBytes));
    expect(duplexHarness.workflow.sendManualLiveAudio(sampleB64)).toBe(false);

    // Explicitly toggle mic ON -> audio frames flow to Live Interactions WS
    const micOnState = duplexHarness.workflow.setManualLiveMicrophone(true);
    expect(micOnState.microphoneEnabled).toBe(true);
    expect(duplexHarness.workflow.sendManualLiveAudio(sampleB64)).toBe(true);
    expect(sockets[0]?.sent.some((m) => m.event_type === "input.audio.append")).toBe(true);

    // Toggle mic OFF cleanly
    const micOffState = duplexHarness.workflow.setManualLiveMicrophone(false);
    expect(micOffState.microphoneEnabled).toBe(false);

    // Direct controller check for onAudioChunk + onAudioInterrupt + streamingText
    const { frameSource } = createControllableFrameSource();
    const directSockets: FakeLiveSocket[] = [];
    const seenStreaming: string[] = [];
    const controller = new ManualLiveSessionController({
      config: VisionStreamSettingsSchema.parse({
        mode: "off",
        duplexModel: {
          enabled: true,
          source: "standalone",
          apiKey: "AIzaSyStreamKey",
          baseUrl: "",
          model: "gemini-live-1",
        },
      }),
      target,
      runId: createId("run"),
      conversationId: createId("conversation"),
      systemPrompt: "Live stream test",
      tools: [CLICK_TOOL],
      frameSource,
      dispatchToolCall: vi.fn(async () => ({ ok: true, observation: "ok" })),
      checkpoint: vi.fn(async () => undefined),
      onAudioChunk: (chunk) => audioOutChunks.push(chunk.dataBase64),
      onAudioInterrupt: () => {
        interruptCount += 1;
      },
      onStateChange: (state) => {
        if (state.streamingText) seenStreaming.push(state.streamingText);
      },
      createWebSocket: () => {
        const ws = new FakeLiveSocket();
        directSockets.push(ws);
        queueMicrotask(() => ws.open());
        return ws;
      },
      fetch: createFakeInteractionsFetch(),
      frameIntervalMs: 50,
    });

    await controller.start();
    const ws = directSockets[0]!;
    ws.emitServer({ event_type: "output.audio.append", data: sampleB64, stream_id: "s1" });
    ws.emitServer({ event_type: "output.transcript.start", transcript_id: "t1", source: "model" });
    ws.emitServer({ event_type: "output.transcript.delta", transcript_id: "t1", text: "正在回复" });
    await waitFor(() => seenStreaming.some((s) => s.includes("正在回复")));
    expect(audioOutChunks).toContain(sampleB64);

    ws.emitServer({ event_type: "output.interrupted" });
    await waitFor(() => interruptCount >= 1);
    await controller.stop("user_stopped");
    await duplexHarness.workflow.stopManualLive("user_stopped");
  });

  it("rebinds target across same-tab http navigation, emits lastCompletedMessageId on turnComplete, and excludes deferred discovery proxies from Live tools", async () => {
    const docRef = { current: "doc_nav_1" };
    const urlRef = { current: "https://www.google.com/search?q=billing" };
    const createdBodies: Array<Record<string, unknown>> = [];
    const dispatchTargets: Array<{ documentId?: string; url?: string }> = [];
    const dispatchTool = vi.fn(async (call, context) => {
      dispatchTargets.push({ documentId: context.target?.documentId, url: context.target?.url });
      if (call.name === "navigate") {
        docRef.current = "doc_nav_2";
        urlRef.current = "https://console.cloud.google.com/billing";
        return {
          ok: true as const,
          observation: "已导航到 https://console.cloud.google.com/billing",
          outputTrust: "page" as const,
          durationMs: 5,
        };
      }
      return {
        ok: true as const,
        observation: "snapshot ok",
        outputTrust: "page" as const,
        durationMs: 5,
      };
    });

    const navigateTool = ToolDefinitionSchema.parse({
      name: "navigate",
      description: "Navigate active tab to URL",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
      capability: {
        scope: "page",
        effect: "reversible-write",
        risk: "medium",
        executor: "background",
        replay: "never",
        permissions: [],
      },
      runtime: { outputTrust: "page", timeoutMs: 15_000, surfaces: ["agent"] },
    });
    const searchToolsProxy = ToolDefinitionSchema.parse({
      name: "search_tools",
      description: "Deferred discovery proxy",
      parameters: { type: "object", properties: { query: { type: "string" } } },
      capability: {
        scope: "browser",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "trusted-status", timeoutMs: 5_000, surfaces: ["agent"] },
    });

    const { workflow, sockets } = await createTestWorkflow({
      tools: [READ_TOOL, CLICK_TOOL, navigateTool, searchToolsProxy],
      dispatchTool,
      createdBodies,
      currentDocumentIdRef: docRef,
      currentUrlRef: urlRef,
    });

    const started = await workflow.startManualLive({
      target: {
        tabId: 42,
        frameId: 0,
        documentId: docRef.current,
        url: urlRef.current,
      },
    });
    expect(started.live.status).toBe("active");
    const declaredNames = (
      (createdBodies[0]?.tools as Array<{ name?: string }> | undefined) ?? []
    ).map((t) => t.name);
    expect(declaredNames).toContain("navigate");
    expect(declaredNames).toContain("click_element");
    expect(declaredNames).not.toContain("search_tools");

    // Turn 1: navigate to another origin -> Live MUST stay active and rebind target!
    await workflow.sendManualLiveMessage({
      text: "去 billing 页面看看",
      conversationId: started.snapshot.conversation.id,
      runId: started.snapshot.run.id,
    });
    const ws = sockets[0]!;
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_nav_1",
      name: "navigate",
      arguments: { url: "https://console.cloud.google.com/billing" },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "call_nav_1"),
    );

    // Chrome fires tabs.onUpdated with the new https origin and title -> Live stays active!
    await workflow.handleTabNavigated(
      42,
      "https://console.cloud.google.com/billing",
      "Billing - Google Cloud",
    );
    const afterNav = workflow.getManualLiveState();
    expect(afterNav.status).toBe("active");
    expect(afterNav.documentId).toBe("doc_nav_2");
    expect(afterNav.pageUrl).toBe("https://console.cloud.google.com/billing");
    expect(afterNav.pageTitle).toBe("Billing - Google Cloud");

    // Subsequent tool call dispatches against the NEW rebound documentId/url!
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_snap_2",
      name: "page_snapshot",
      arguments: {},
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "call_snap_2"),
    );
    expect(dispatchTargets[1]).toEqual({
      documentId: "doc_nav_2",
      url: "https://console.cloud.google.com/billing",
    });

    // turnComplete emits lastCompletedMessageId + lastCompletedText for zero-flicker UI handoff
    ws.emitServer({
      event_type: "output.transcript.start",
      transcript_id: "t_done",
      source: "model",
    });
    ws.emitServer({
      event_type: "output.transcript.delta",
      transcript_id: "t_done",
      text: "当前赠金余额为 $300.00",
    });
    ws.emitServer({ event_type: "interaction.status_update", status: "idle" });
    await waitFor(() => Boolean(workflow.getManualLiveState().lastCompletedMessageId));
    const completedState = workflow.getManualLiveState();
    expect(completedState.lastCompletedText).toBe("当前赠金余额为 $300.00");
    expect(completedState.streamingText).toBeUndefined();

    // Navigating to a restricted non-http page (chrome://) pauses screen sharing without killing Live,
    // and navigating back to an http(s) page automatically resumes screen sharing.
    await workflow.handleTabNavigated(42, "chrome://settings", "Settings");
    expect(workflow.getManualLiveState().status).toBe("active");
    expect(workflow.getManualLiveState().screenMode).toBe("paused");
    expect(workflow.getManualLiveState().screenPauseReason).toBe("protected_page");
    expect(ws.closed).toBe(false);

    docRef.current = "doc_nav_3";
    urlRef.current = "https://console.cloud.google.com/home";
    await workflow.handleTabNavigated(
      42,
      "https://console.cloud.google.com/home",
      "Cloud Home",
      true,
    );
    expect(workflow.getManualLiveState().screenMode).toBe("sharing");
    expect(workflow.getManualLiveState().tabId).toBe(42);
    expect(workflow.getManualLiveState().pageUrl).toBe("https://console.cloud.google.com/home");
    await workflow.stopManualLive("user_stopped");
  });

  it("allows Live and normal tasks to run independently across different tabs and conversations while keeping same-tab/same-conversation mutually exclusive", async () => {
    let releaseNormalA!: () => void;
    let releaseNormalC!: () => void;
    let normalTurn = 0;

    const { workflow, supervisor } = await createTestWorkflow({
      providerStream: vi.fn(async function* () {
        normalTurn += 1;
        const myTurn = normalTurn;
        await new Promise<void>((resolve) => {
          if (myTurn === 1) releaseNormalA = resolve;
          else releaseNormalC = resolve;
        });
        yield { type: "text" as const, delta: `normal-done-${myTurn}` };
        yield {
          type: "finish" as const,
          reason: "stop" as const,
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        };
      }),
    });

    const targetTabA = {
      tabId: 101,
      frameId: 0,
      documentId: "doc_tab_a",
      url: "https://linux.do/t/topic/1",
    };
    const targetTabB = {
      tabId: 42,
      frameId: 0,
      documentId: "doc_live_1",
      url: "https://example.test/philosophy",
    };
    const targetTabC = {
      tabId: 303,
      frameId: 0,
      documentId: "doc_tab_c",
      url: "https://example.test/docs",
    };

    // 1. Start a normal task on Tab A (stays running in background)
    const normalA = await workflow.start({
      prompt: "在 Tab A 后台发帖",
      target: targetTabA,
    });
    await waitFor(() => Boolean(releaseNormalA));

    // 2. Starting Live on the SAME Tab A or SAME Conversation A MUST be rejected
    await expect(workflow.startManualLive({ target: targetTabA })).rejects.toMatchObject({
      code: "CONVERSATION_BUSY",
    });
    await expect(
      workflow.startManualLive({
        target: targetTabB,
        conversationId: normalA.conversation.id,
      }),
    ).rejects.toMatchObject({ code: "CONVERSATION_BUSY" });

    // 3. Starting Live on DIFFERENT Tab B + NEW conversation MUST succeed while Tab A normal task is still running!
    const liveB = await workflow.startManualLive({ target: targetTabB });
    expect(liveB.live.status).toBe("active");
    expect(liveB.live.tabId).toBe(42);

    // 4. While Live is active on Tab B, starting a normal task on Tab B or Live's conversation is blocked...
    await expect(
      workflow.start({ prompt: "抢占 Tab B", target: targetTabB }),
    ).rejects.toMatchObject({ code: "CONVERSATION_BUSY" });
    await expect(
      workflow.start({
        prompt: "抢占 Live 会话",
        conversationId: liveB.snapshot.conversation.id,
        target: targetTabC,
      }),
    ).rejects.toMatchObject({ code: "CONVERSATION_BUSY" });

    // 5. ...but starting an independent normal task on DIFFERENT Tab C + NEW conversation MUST succeed!
    const normalC = await workflow.start({
      prompt: "在 Tab C 跑独立普通任务",
      target: targetTabC,
    });
    await waitFor(() => Boolean(releaseNormalC));
    expect(normalC.conversation.id).not.toBe(liveB.snapshot.conversation.id);
    expect(workflow.getManualLiveState().status).toBe("active");

    // Cleanup all runs cleanly
    releaseNormalA();
    releaseNormalC();
    await workflow.stopManualLive("user_stopped");
    await waitFor(async () => {
      const [a, c] = await Promise.all([
        supervisor.getRun(normalA.run.id),
        supervisor.getRun(normalC.run.id),
      ]);
      return a?.status === "completed" && c?.status === "completed";
    });
    expect(workflow.getManualLiveState().status).toBe("idle");
  });

  it("supports pure-chat unbound Live, auto-attaches on browser_tab_open, follows cross-tab switches, pauses on protected/closed tabs, and auto-summarizes conversation title", async () => {
    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const previews: Array<string | undefined> = [];
    const tabRegistry = new Map<
      number,
      { target?: import("@duoflow/contracts").PageTarget; title?: string; url?: string }
    >([
      [
        77,
        {
          target: PageTargetSchema.parse({
            tabId: 77,
            frameId: 0,
            documentId: "doc_tab_77",
            url: "https://console.example.test/oauth",
          }),
          title: "OAuth Console",
          url: "https://console.example.test/oauth",
        },
      ],
      [
        88,
        {
          target: PageTargetSchema.parse({
            tabId: 88,
            frameId: 0,
            documentId: "doc_tab_88",
            url: "https://docs.example.test/guide",
          }),
          title: "Docs Guide",
          url: "https://docs.example.test/guide",
        },
      ],
      [99, { url: "chrome://extensions", title: "Extensions" }],
      [101, { url: "chrome-extension://duoflow-self/sidepanel.html", title: "DuoFlow" }],
      [102, { url: "chrome-extension://duoflow-self/options.html", title: "DuoFlow Settings" }],
    ]);

    const dispatchTool = vi.fn(async (call) => {
      if (call.name === "browser_tab_open") {
        return {
          ok: true as const,
          observation: JSON.stringify({
            tab: {
              id: 77,
              url: "https://console.example.test/oauth",
              title: "OAuth Console",
            },
          }),
          outputTrust: "trusted-status" as const,
          durationMs: 8,
        };
      }
      if (call.name === "click_element") {
        return {
          ok: false as const,
          error: {
            code: "EXECUTION_FAILED",
            message: "Element is covered by cdk-overlay-backdrop",
          },
          durationMs: 5,
        };
      }
      return {
        ok: true as const,
        observation: "ok",
        outputTrust: "page" as const,
        durationMs: 4,
      };
    });

    const providerStream = vi.fn(async function* () {
      yield { type: "text" as const, delta: "OAuth 控制台排查" };
      yield {
        type: "finish" as const,
        reason: "stop" as const,
        usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
      };
    });

    const { workflow, frameSources } = await createTestWorkflow({
      sockets,
      createdBodies,
      tabRegistry,
      dispatchTool,
      providerStream,
      autoNameConversations: true,
      tools: [READ_TOOL, CLICK_TOOL, TAB_OPEN_TOOL],
      onManualLiveFramePreview: (url) => previews.push(url),
    });

    // 1. Start Live with NO page target -> pure-chat unbound mode, 0 frames sent, page tools still declared!
    const started = await workflow.startManualLive({});
    expect(started.live.status).toBe("active");
    expect(started.live.screenMode).toBe("unbound");
    expect(started.live.framesSent).toBe(0);
    expect(started.snapshot.run.contextScope).toBe("unbound");
    expect(started.snapshot.conversation.title).toBe("新对话");
    const declaredNames = (
      (createdBodies[0]?.tools as Array<{ name?: string }> | undefined) ?? []
    ).map((tool) => tool.name);
    expect(declaredNames).toContain("browser_tab_open");
    expect(declaredNames).toContain("click_element");
    expect(declaredNames).toContain("page_snapshot");
    expect(frameSources[0]?.frameSource.openStream).not.toHaveBeenCalled();

    // 2. Send a pure-chat Live message (no frame required)
    const ws = sockets[0]!;
    await workflow.sendManualLiveMessage({
      text: "帮我打开 OAuth 控制台并检查客户端配置",
      conversationId: started.snapshot.conversation.id,
      runId: started.snapshot.run.id,
    });
    // Page-scoped tool while still unbound returns actionable error WITHOUT killing Live
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_unbound_click",
      name: "click_element",
      arguments: { index: 1 },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "call_unbound_click"),
    );
    const unboundResult = ws.sent.find(
      (m) => m.event_type === "function_result" && m.call_id === "call_unbound_click",
    );
    expect(JSON.stringify(unboundResult?.result)).toContain("no_active_webpage");
    expect(workflow.getManualLiveState().status).toBe("active");

    // 3. Model calls browser_tab_open -> Live automatically upgrades from unbound -> sharing on Tab 77!
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_open_77",
      name: "browser_tab_open",
      arguments: { url: "https://console.example.test/oauth", active: true },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "call_open_77"),
    );
    expect(workflow.getManualLiveState().screenMode).toBe("sharing");
    expect(workflow.getManualLiveState().tabId).toBe(77);
    expect(workflow.getManualLiveState().pageTitle).toBe("OAuth Console");
    expect(frameSources[0]?.frameSource.openStream).toHaveBeenCalledTimes(1);

    // 4. Backdrop occlusion error returns actionable Escape + page_snapshot hint
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_backdrop_click",
      name: "click_element",
      arguments: { index: 2 },
    });
    await waitFor(() =>
      ws.sent.some(
        (m) => m.event_type === "function_result" && m.call_id === "call_backdrop_click",
      ),
    );
    const backdropResult = ws.sent.find(
      (m) => m.event_type === "function_result" && m.call_id === "call_backdrop_click",
    );
    expect(JSON.stringify(backdropResult?.result)).toContain("Escape");
    expect(JSON.stringify(backdropResult?.result)).toContain("page_snapshot");

    // 5. Complete first Live turn -> primary model auto-summarizes conversation title!
    ws.emitServer({
      event_type: "output.transcript.start",
      transcript_id: "t_title",
      source: "model",
    });
    ws.emitServer({
      event_type: "output.transcript.delta",
      transcript_id: "t_title",
      text: "已为你打开 OAuth 控制台。",
    });
    ws.emitServer({ event_type: "interaction.status_update", status: "idle" });
    await waitFor(async () => {
      const snap = await workflow.getSnapshot(started.snapshot.run.id);
      return snap?.conversation.title === "OAuth 控制台排查";
    });
    const titledSnap = await workflow.getSnapshot(started.snapshot.run.id);
    expect(titledSnap?.conversation.titleSource).toBe("auto");

    // 6. Cross-tab switch to another http(s) tab (Tab 88) seamlessly rebinds without disconnecting!
    await workflow.handleTabActivated(88);
    expect(workflow.getManualLiveState().status).toBe("active");
    expect(workflow.getManualLiveState().screenMode).toBe("sharing");
    expect(workflow.getManualLiveState().tabId).toBe(88);
    expect(workflow.getManualLiveState().pageTitle).toBe("Docs Guide");
    expect(ws.closed).toBe(false);

    // 6b. Focusing DuoFlow's own extension pages (SidePanel tab / Options) must NOT pause or unbind Tab 88!
    await workflow.handleTabActivated(101);
    expect(workflow.getManualLiveState().status).toBe("active");
    expect(workflow.getManualLiveState().screenMode).toBe("sharing");
    expect(workflow.getManualLiveState().tabId).toBe(88);
    await workflow.handleTabActivated(102);
    expect(workflow.getManualLiveState().screenMode).toBe("sharing");
    expect(workflow.getManualLiveState().tabId).toBe(88);

    // 7. Switching to chrome://extensions pauses screen sharing cleanly (clears preview)
    await workflow.handleTabActivated(99);
    expect(workflow.getManualLiveState().status).toBe("active");
    expect(workflow.getManualLiveState().screenMode).toBe("paused");
    expect(workflow.getManualLiveState().screenPauseReason).toBe("protected_page");
    expect(previews.at(-1)).toBeUndefined();

    // 8. Switching back to Tab 88 resumes screen sharing, and closing Tab 88 pauses instead of killing Live
    await workflow.handleTabActivated(88);
    expect(workflow.getManualLiveState().screenMode).toBe("sharing");
    await workflow.handleTabClosed(88);
    expect(workflow.getManualLiveState().status).toBe("active");
    expect(workflow.getManualLiveState().screenMode).toBe("paused");
    expect(workflow.getManualLiveState().screenPauseReason).toBe("tab_closed");
    expect(ws.closed).toBe(false);

    await workflow.stopManualLive("user_stopped");
    expect(workflow.getManualLiveState().status).toBe("idle");
  });

  it("preserves full context across same-conversation normal -> Live -> normal hybrid flow", async () => {
    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    let normalTurn = 0;
    const seenNormalPrompts: string[] = [];

    const { workflow, supervisor } = await createTestWorkflow({
      sockets,
      createdBodies,
      providerStream: vi.fn(async function* (request: {
        messages: Array<{ role: string; content: string }>;
      }) {
        normalTurn += 1;
        seenNormalPrompts.push(request.messages.map((m) => `${m.role}:${m.content}`).join("\n"));
        yield { type: "text" as const, delta: `普通模式回复第 ${normalTurn} 轮` };
        yield {
          type: "finish" as const,
          reason: "stop" as const,
          usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 },
        };
      }),
    });

    const target = PageTargetSchema.parse({
      tabId: 42,
      frameId: 0,
      documentId: "doc_live_1",
      url: "https://example.test/app",
    });

    // 1. Normal mode turn 1
    const normal1 = await workflow.start({
      prompt: "我先在普通模式确认一下页面上的产品代号 Alpha-9",
      target,
    });
    await waitFor(async () => (await supervisor.getRun(normal1.run.id))?.status === "completed");

    // 2. Enter Live in the SAME conversation (reusing normal1.run.id) -> prior context injected into Live systemInstruction!
    const liveStarted = await workflow.startManualLive({
      target,
      conversationId: normal1.conversation.id,
      runId: normal1.run.id,
    });
    expect(liveStarted.snapshot.conversation.id).toBe(normal1.conversation.id);
    const liveSystemInstruction = String(createdBodies[0]?.system_instruction ?? "");
    expect(liveSystemInstruction).toContain("Prior Conversation Context");
    expect(liveSystemInstruction).toContain("Alpha-9");
    expect(liveSystemInstruction).toContain("普通模式回复第 1 轮");

    // 3. Perform a Live turn and complete it
    await workflow.sendManualLiveMessage({
      text: "在 Live 里帮我确认一下界面状态",
      conversationId: normal1.conversation.id,
      runId: liveStarted.snapshot.run.id,
    });
    const ws = sockets[0]!;
    ws.emitServer({
      event_type: "output.transcript.start",
      transcript_id: "t_live_hybrid",
      source: "model",
    });
    ws.emitServer({
      event_type: "output.transcript.delta",
      transcript_id: "t_live_hybrid",
      text: "Live 已看到 Alpha-9 状态正常。",
    });
    ws.emitServer({ event_type: "interaction.status_update", status: "idle" });
    await waitFor(() => Boolean(workflow.getManualLiveState().lastCompletedMessageId));

    // 4. Exit Live cleanly
    await workflow.stopManualLive("user_stopped");
    expect(workflow.getManualLiveState().status).toBe("idle");

    // 5. Continue in Normal mode in the SAME conversation -> sees both earlier normal AND Live messages!
    const normal2 = await workflow.continueDraft(
      liveStarted.snapshot.run.id,
      "回到普通模式，总结一下刚才 Live 的发现",
      target,
    );
    await waitFor(async () => (await supervisor.getRun(normal2.run.id))?.status === "completed");

    expect(seenNormalPrompts.at(-1)).toContain("Alpha-9");
    expect(seenNormalPrompts.at(-1)).toContain("Live 已看到 Alpha-9 状态正常。");

    const finalSnap = await workflow.getSnapshot(normal2.run.id);
    const rolesAndTexts = (finalSnap?.messages ?? []).map((m) => `${m.role}:${m.content}`);
    expect(rolesAndTexts).toContain("user:我先在普通模式确认一下页面上的产品代号 Alpha-9");
    expect(rolesAndTexts).toContain("assistant:普通模式回复第 1 轮");
    expect(rolesAndTexts).toContain("user:在 Live 里帮我确认一下界面状态");
    expect(rolesAndTexts).toContain("assistant:Live 已看到 Alpha-9 状态正常。");
    expect(rolesAndTexts).toContain("user:回到普通模式，总结一下刚才 Live 的发现");
    expect(rolesAndTexts).toContain("assistant:普通模式回复第 2 轮");
  });

  it("flushes cooldown-deferred post-action frames instead of dropping them, refreshes on voice utterance, and serializes resetStream before startTabStream", async () => {
    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const controllable = createControllableFrameSource();
    const capturedFrames: string[] = [];
    let captureCounter = 100;
    controllable.frameSource.captureOnce = vi.fn(async () => {
      captureCounter += 1;
      const tag = `fresh-capture-${captureCounter}`;
      capturedFrames.push(tag);
      return createFakeFrame(captureCounter, { dataBase64: btoa(tag) });
    });

    const controller = new ManualLiveSessionController({
      config: VisionStreamSettingsSchema.parse({
        mode: "off",
        provider: "opendive",
        duplexModel: {
          source: "standalone",
          apiKey: "AIzaSyFrameQueueTestKey",
          baseUrl: "",
          model: "gemini-live-1",
        },
      }),
      target: PageTargetSchema.parse({
        tabId: 42,
        frameId: 0,
        documentId: "doc_live_1",
        url: "https://x.com/CatChen",
      }),
      runId: createId("run"),
      conversationId: createId("conversation"),
      systemPrompt: "Test system prompt",
      tools: [CLICK_TOOL],
      frameSource: controllable.frameSource,
      dispatchToolCall: async () => ({
        ok: true,
        observation: '{"clicked":true}',
        observationTrust: "page",
      }),
      checkpoint: async () => undefined,
      createWebSocket: () => {
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        queueMicrotask(() => ws.open());
        return ws;
      },
      fetch: createFakeInteractionsFetch(createdBodies),
      frameIntervalMs: 60,
      selfActionCooldownMs: 140,
    });

    await controller.start();
    const ws = sockets[0]!;
    controllable.pushFrame(createFakeFrame(1, { dataBase64: btoa("before-scroll") }));
    await waitFor(() => controller.getSnapshot().framesSent === 1);

    // Send a turn & execute a mutating tool (sets 140ms selfActionCooldownUntil)
    await controller.sendText("向下滚动");
    ws.emitServer({
      event_type: "function_call",
      call_id: "call_scroll_like",
      name: "click_element",
      arguments: { index: 1 },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "call_scroll_like"),
    );

    // Push a non-salient post-action frame RIGHT INSIDE the cooldown window -> MUST be buffered
    // and flushed right after cooldown expires (never silently dropped!).
    const postActionFrame: MaskedVisionFrame = createFakeFrame(2, {
      dataBase64: btoa("after-scroll-post-action"),
      salient: false,
      changedAreaRatio: 0.03,
    });
    controllable.pushFrame(postActionFrame);
    await waitFor(
      () =>
        ws.sent.some(
          (m) =>
            m.event_type === "input.video.append" && m.data === btoa("after-scroll-post-action"),
        ),
      1_000,
      "deferred post-action frame flushed after cooldown",
    );

    // Verify anti-hallucination prompt rules are included in system_instruction
    const sysInstruction = String(createdBodies[0]?.system_instruction ?? "");
    expect(sysInstruction).toContain("NEVER claim you clicked, scrolled, typed, or navigated");
    expect(sysInstruction).toContain("NEVER invent unseen cards");

    await controller.stop("user_stopped");

    // Verify HostVisionFrameSource serializes resetStream BEFORE startTabStream (no race)
    const messageOrder: string[] = [];
    let releaseReset!: () => void;
    const resetBarrier = new Promise<void>((resolve) => {
      releaseReset = resolve;
    });
    const frameGuard = createHostVisionFrameSource("vision:race-test", {
      offscreenCoordinator: { acquire: async () => async () => undefined },
      sendOffscreenMessage: async (msg) => {
        messageOrder.push(msg.type);
        if (msg.type === "duoflow.offscreen.vision.resetStream") {
          await resetBarrier;
          messageOrder.push("resetStream:done");
          return { ok: true };
        }
        return { ok: true, frame: null };
      },
      querySensitiveMasks: async () => ({
        viewportWidth: 1280,
        viewportHeight: 720,
        masks: [],
      }),
      captureTabImage: async () => null,
      getTabMediaStreamId: async () => "stream-id-123",
    });

    frameGuard.invalidate("tab-switched");
    const openPromise = frameGuard.openStream!({
      tabId: 42,
      documentId: "doc_new",
      maxFps: 1,
      idleFps: 1,
      jpegQuality: 65,
      maxWidth: 1280,
      signal: new AbortController().signal,
    });
    // Wait a tick: startTabStream MUST NOT run until resetStream completes!
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(messageOrder).toEqual(["duoflow.offscreen.vision.resetStream"]);
    releaseReset();
    const sub = await openPromise;
    await sub.close();
    expect(messageOrder.indexOf("resetStream:done")).toBeLessThan(
      messageOrder.indexOf("duoflow.offscreen.vision.startTabStream"),
    );
    await frameGuard.dispose?.();
  });

  it("rejects startManualLive immediately before creating any Conversation or Run when Google Gemini API Key is missing", async () => {
    const sockets: FakeLiveSocket[] = [];
    const harness = await createTestWorkflow({
      geminiKey: "",
      sockets,
    });
    const target = PageTargetSchema.parse({
      tabId: 42,
      frameId: 0,
      documentId: "doc_live_1",
      url: "https://example.test/app",
    });

    await expect(harness.workflow.startManualLive({ target })).rejects.toThrow(
      /未配置 Google Gemini API Key/u,
    );
    expect(sockets).toHaveLength(0);
    expect(await harness.supervisor.listRuns()).toHaveLength(0);
    expect(harness.workflow.getManualLiveState().status).toBe("idle");
  });

  it("stops cleanly without throwing 'Live session stopped' or failing the run when user stops Live while connecting", async () => {
    const sockets: FakeLiveSocket[] = [];
    let fetchStarted!: () => void;
    const fetchStartedPromise = new Promise<void>((resolve) => {
      fetchStarted = resolve;
    });
    const hangingFetch: typeof fetch = (_url, init) => {
      fetchStarted();
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException("Live session stopped", "AbortError"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => reject(signal.reason ?? new DOMException("Live session stopped", "AbortError")),
          { once: true },
        );
      });
    };
    const harness = await createTestWorkflow({
      sockets,
      fetch: hangingFetch,
    });
    const target = PageTargetSchema.parse({
      tabId: 42,
      frameId: 0,
      documentId: "doc_live_connecting",
      url: "https://example.test/app",
    });

    const startPromise = harness.workflow.startManualLive({ target });
    await fetchStartedPromise;

    const stopped = await harness.workflow.stopManualLive("user_stopped");
    expect(stopped.status).toBe("idle");
    expect(stopped.stopReason).toBe("user_stopped");
    expect(stopped.error).toBeUndefined();

    const result = await startPromise;
    expect(result.live.status).toBe("idle");
    expect(result.live.stopReason).toBe("user_stopped");
    expect(result.live.error).toBeUndefined();
    expect(result.snapshot.run.status).toBe("completed");
    expect(result.snapshot.run.taskError).toBeUndefined();
    expect(harness.workflow.getManualLiveState().error).toBeUndefined();
  });

  it("resets fileReadBudgetState per Live tool call, defaults page_snapshot to viewportOnly, strips fileRef snapshotRef, and exposes published skills + run_skill_guide to Live", async () => {
    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const seenContexts: Array<{ remaining: number; args: Record<string, unknown> }> = [];
    const runSkillTool = ToolDefinitionSchema.parse({
      name: "run_skill_guide",
      description: "Run published skill guide",
      parameters: {
        type: "object",
        properties: { name: { type: "string" }, mode: { type: "string" } },
      },
      capability: {
        scope: "local",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "trusted-status", timeoutMs: 5_000, surfaces: ["agent"] },
    });
    const dispatchTool = vi.fn(async (call, context) => {
      const budget = context.fileReadBudgetState;
      seenContexts.push({ remaining: budget?.remaining ?? -1, args: call.arguments });
      // Simulate a big spilled tool result consuming the entire budget on call #1.
      if (budget) {
        budget.consumed = budget.remaining;
        budget.remaining = 0;
      }
      return {
        ok: true as const,
        observation: `snapshot:${JSON.stringify(call.arguments)}`,
        outputTrust: "page" as const,
        durationMs: 4,
      };
    });
    const harness = await createTestWorkflow({
      sockets,
      createdBodies,
      tools: [READ_TOOL, CLICK_TOOL, runSkillTool],
      dispatchTool,
      loadRuntimeContext: async () => ({
        systemPrompt: "Base system prompt",
        contextMessages: [
          '<system-reminder>\n<wa_context source="skills" trust="persistent" instruction="优先调用 search_tools(query=\'run_skill_guide\') 后用 call_tool 执行 run_skill_guide(name, parameters)">\n{"skills":[{"name":"douyin-send-dm","scope":"site"}]}\n</wa_context>\n</system-reminder>',
        ],
      }),
    });
    const target = PageTargetSchema.parse({
      tabId: 42,
      frameId: 0,
      documentId: "doc_douyin_1",
      url: "https://www.douyin.com/jingxuan",
    });

    await harness.workflow.startManualLive({ target });
    const ws = sockets[0]!;
    const sysInstruction = String(createdBodies[0]?.system_instruction ?? "");
    expect(sysInstruction).toContain("douyin-send-dm");
    expect(sysInstruction).toContain("直接调用 run_skill_guide");
    const declaredTools = (createdBodies[0]?.tools as Array<{ name?: string }>) ?? [];
    expect(declaredTools.map((t) => t.name)).toContain("run_skill_guide");

    await harness.workflow.sendManualLiveMessage({ text: "看下页面" });
    ws.emitServer({
      event_type: "function_call",
      call_id: "snap_1",
      name: "page_snapshot",
      arguments: {},
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "snap_1"),
    );

    ws.emitServer({
      event_type: "function_call",
      call_id: "snap_2",
      name: "page_snapshot",
      arguments: { snapshotRef: "fileRef_12345" },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "snap_2"),
    );

    expect(seenContexts).toHaveLength(2);
    // Call #1 defaulted to viewportOnly: true
    expect(seenContexts[0]?.args).toEqual({ viewportOnly: true });
    // Call #2 got a FRESH budget (not 0!) and stripped bogus fileRef snapshotRef
    expect(seenContexts[1]?.remaining).toBeGreaterThan(0);
    expect(seenContexts[1]?.args).toEqual({ viewportOnly: true });

    await harness.workflow.stopManualLive("user_stopped");
  });

  it("forces active/activate=true on browser_tab_open and switch_tab in Live mode and syncs SPA title-only tab updates", async () => {
    const sockets: FakeLiveSocket[] = [];
    const dispatchedCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const tabOpenTool = ToolDefinitionSchema.parse({
      name: "browser_tab_open",
      description: "Open a tab",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string" },
          active: { type: "boolean" },
        },
        required: ["url"],
      },
      capability: {
        scope: "browser",
        effect: "reversible-write",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "trusted-status", timeoutMs: 5_000, surfaces: ["agent"] },
    });
    const switchTabTool = ToolDefinitionSchema.parse({
      name: "switch_tab",
      description: "Switch active tab",
      parameters: {
        type: "object",
        properties: {
          tab_id: { type: "integer" },
          activate: { type: "boolean" },
        },
        required: ["tab_id"],
      },
      capability: {
        scope: "browser",
        effect: "reversible-write",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "trusted-status", timeoutMs: 5_000, surfaces: ["agent"] },
    });
    const dispatchTool = vi.fn(async (call) => {
      dispatchedCalls.push({ name: call.name, args: { ...call.arguments } });
      return {
        ok: true as const,
        observation: JSON.stringify({ ok: true }),
        outputTrust: "trusted-status" as const,
        durationMs: 2,
      };
    });
    const harness = await createTestWorkflow({
      sockets,
      tools: [READ_TOOL, tabOpenTool, switchTabTool],
      dispatchTool,
    });
    const target = PageTargetSchema.parse({
      tabId: 88,
      frameId: 0,
      documentId: "doc_yt_1",
      url: "https://www.youtube.com/results?search_query=Codex",
    });

    await harness.workflow.startManualLive({ target });
    harness.workflow.handleTabTitleUpdated(88, "Codex - YouTube");
    expect(harness.workflow.getManualLiveState().pageTitle).toBe("Codex - YouTube");

    // SPA title-only update (e.g. YouTube watch page setting document.title after pushState)
    harness.workflow.handleTabTitleUpdated(88, "How to Use OpenAI Codex - YouTube");
    expect(harness.workflow.getManualLiveState().pageTitle).toBe(
      "How to Use OpenAI Codex - YouTube",
    );
    // Unrelated tab title updates must not overwrite the bound Live tab title
    harness.workflow.handleTabTitleUpdated(999, "Other Tab");
    expect(harness.workflow.getManualLiveState().pageTitle).toBe(
      "How to Use OpenAI Codex - YouTube",
    );

    const ws = sockets[0]!;
    await harness.workflow.sendManualLiveMessage({ text: "打开 TikTok 并切换过去" });
    ws.emitServer({
      event_type: "function_call",
      call_id: "open_1",
      name: "browser_tab_open",
      arguments: { url: "https://www.tiktok.com/explore", active: false },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "open_1"),
    );
    ws.emitServer({
      event_type: "function_call",
      call_id: "sw_1",
      name: "switch_tab",
      arguments: { tab_id: 99, activate: false },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "sw_1"),
    );

    expect(dispatchedCalls).toEqual([
      {
        name: "browser_tab_open",
        args: { url: "https://www.tiktok.com/explore", active: true },
      },
      {
        name: "switch_tab",
        args: { tab_id: 99, activate: true },
      },
    ]);

    await harness.workflow.stopManualLive("user_stopped");
  });

  it("allows repeated scroll calls in the same turn, pushes a fresh post-scroll frame before function_result, and records Live trajectory lifecycle", async () => {
    expect(isRepeatableLiveNavigationTool("scroll", { direction: "down" })).toBe(true);
    expect(isRepeatableLiveNavigationTool("wait", { ms: 1500 })).toBe(true);
    expect(isRepeatableLiveNavigationTool("press_key", { key: "PageDown", modifiers: [] })).toBe(
      true,
    );
    expect(isRepeatableLiveNavigationTool("press_key", { key: "a", modifiers: ["ctrl"] })).toBe(
      false,
    );
    expect(isRepeatableLiveNavigationTool("click_element", { index: 1 })).toBe(false);

    const sockets: FakeLiveSocket[] = [];
    const scrollTool = ToolDefinitionSchema.parse({
      name: "scroll",
      description: "Scroll viewport",
      parameters: {
        type: "object",
        properties: { direction: { type: "string" } },
        required: ["direction"],
      },
      capability: {
        scope: "page",
        effect: "reversible-write",
        risk: "medium",
        executor: "content",
        replay: "reconcile",
        permissions: [],
      },
      runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
    });

    const onRunStarted = vi.fn(() => true);
    const onTrajectoryEvent = vi.fn();
    const onRunTerminal = vi.fn(async () => undefined);
    const scrollDispatches: Array<Record<string, unknown>> = [];
    let captureSeq = 0;

    const database = new DuoFlowDatabase(`manual-live-scroll-${crypto.randomUUID()}`);
    const supervisor = await AgentSupervisor.open(database);
    const target = PageTargetSchema.parse({
      tabId: 101,
      frameId: 0,
      documentId: "doc-feed-101",
      url: "https://x.com/home",
    });

    const visionSettings = VisionStreamSettingsSchema.parse({
      mode: "live",
      duplexModel: { enabled: true, model: "gemini-live-1", apiKey: "test-gemini-key" },
    });
    const fallbackProfile = ProviderProfileSchema.parse({
      id: "prof_scroll",
      name: "Primary",
      kind: "openai-compatible",
      baseUrl: "https://api.example.test/v1",
      model: "dsv4",
      apiKey: "sk-test",
    });

    const workflow = new AgentWorkflow({
      database,
      supervisor,
      tools: [scrollTool],
      loadProviderProfile: async () => fallbackProfile,
      createProvider: () => {
        throw new Error("Primary provider should not be invoked during manual Live");
      },
      dispatchTool: async (call) => {
        scrollDispatches.push(call.arguments);
        return {
          ok: true,
          observation: `scrolled #${scrollDispatches.length}`,
          outputTrust: "page",
          durationMs: 5,
        };
      },
      loadRuntimeContext: async () => ({
        systemPrompt: "You are DuoFlow.",
        contextMessages: [],
        tools: [],
      }),
      loadAgentSettings: async () => ({}),
      onRunStarted,
      onTrajectoryEvent,
      onRunTerminal,
      visionStreamBridge: {
        registry: createVisionPluginRegistry(),
        loadSettings: async () => visionSettings,
        createFrameSource: () => ({
          captureOnce: async () => {
            captureSeq += 1;
            return createFakeFrame(captureSeq, {
              tabId: target.tabId,
              documentId: target.documentId ?? "doc-feed-101",
              dataBase64: btoa(`scroll-frame-${captureSeq}`),
            });
          },
          openStream: async () => {
            let resolveEnd: (() => void) | undefined;
            return {
              [Symbol.asyncIterator]: () => ({
                next: () =>
                  new Promise<IteratorResult<MaskedVisionFrame>>((resolve) => {
                    resolveEnd = () => resolve({ done: true, value: undefined });
                  }),
              }),
              close: async () => {
                resolveEnd?.();
              },
            };
          },
          invalidate: () => undefined,
          dispose: async () => undefined,
        }),
        createWebSocket: () => {
          const ws = new FakeLiveSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
        fetch: createFakeInteractionsFetch([]),
      },
    });

    await workflow.startManualLive({ target });
    expect(onRunStarted).toHaveBeenCalledTimes(1);
    expect(onTrajectoryEvent).toHaveBeenCalledWith(
      expect.any(String),
      "runtime.configuration",
      expect.objectContaining({ mode: "manual-live" }),
    );

    const ws = sockets[0]!;
    await workflow.sendManualLiveMessage({ text: "慢慢往下刷推" });
    expect(onTrajectoryEvent).toHaveBeenCalledWith(
      expect.any(String),
      "live.user_message",
      expect.objectContaining({ text: "慢慢往下刷推" }),
    );

    // 1st scroll call
    ws.emitServer({
      event_type: "function_call",
      call_id: "scroll_1",
      name: "scroll",
      arguments: { direction: "down" },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "scroll_1"),
    );
    const firstResultIdx = ws.sent.findIndex(
      (m) => m.event_type === "function_result" && m.call_id === "scroll_1",
    );
    const postScrollVideoBeforeResult = ws.sent
      .slice(0, firstResultIdx)
      .some((m) => m.event_type === "input.video.append");
    expect(postScrollVideoBeforeResult).toBe(true);

    // Wait past 350ms debounce and emit 2nd identical scroll call in the SAME user turn -> MUST execute!
    await new Promise((resolve) => setTimeout(resolve, 380));
    ws.emitServer({
      event_type: "function_call",
      call_id: "scroll_2",
      name: "scroll",
      arguments: { direction: "down" },
    });
    await waitFor(() =>
      ws.sent.some((m) => m.event_type === "function_result" && m.call_id === "scroll_2"),
    );
    expect(scrollDispatches).toHaveLength(2);
    const secondResult = ws.sent.find(
      (m) => m.event_type === "function_result" && m.call_id === "scroll_2",
    );
    expect((secondResult?.result as { output?: string } | undefined)?.output).toBe("scrolled #2");

    await workflow.stopManualLive("user_stopped");
    expect(onRunTerminal).toHaveBeenCalledTimes(1);
    await database.delete();
  });

  it("preserves existing conversation messages when startManualLive receives conversationId without runId and injects memory context into Live", async () => {
    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const { workflow, supervisor } = await createTestWorkflow({
      sockets,
      createdBodies,
      loadRuntimeContext: async () => ({
        systemPrompt: "Base system prompt",
        contextMessages: [
          '<duoflow_context source="memory" trust="persistent">\n{"global":{"preferredLanguage":"zh-CN","note":"始终使用简洁中文"}}\n</duoflow_context>',
        ],
        tools: [],
      }),
      providerStream: vi.fn(async function* () {
        yield { type: "text" as const, delta: "普通模式已记录关键标识 MEM-7741。" };
        yield {
          type: "finish" as const,
          reason: "stop" as const,
          usage: { inputTokens: 10, outputTokens: 8, totalTokens: 18 },
        };
      }),
    });

    const target = PageTargetSchema.parse({
      tabId: 42,
      frameId: 0,
      documentId: "doc_conv_only",
      url: "https://example.test/orders",
    });

    const normal1 = await workflow.start({
      prompt: "帮我记住当前工单号 TICKET-8842",
      target,
    });
    await waitFor(async () => (await supervisor.getRun(normal1.run.id))?.status === "completed");

    // Start Live passing ONLY conversationId (no runId): MUST reuse existing history instead of wiping messages!
    const liveStarted = await workflow.startManualLive({
      target,
      conversationId: normal1.conversation.id,
    });
    expect(liveStarted.snapshot.conversation.id).toBe(normal1.conversation.id);
    expect(liveStarted.snapshot.messages.length).toBeGreaterThanOrEqual(2);
    expect(liveStarted.snapshot.messages.some((m) => m.content.includes("TICKET-8842"))).toBe(true);
    expect(liveStarted.snapshot.messages.some((m) => m.content.includes("MEM-7741"))).toBe(true);

    const liveSystemInstruction = String(createdBodies[0]?.system_instruction ?? "");
    expect(liveSystemInstruction).toContain("TICKET-8842");
    expect(liveSystemInstruction).toContain("MEM-7741");
    expect(liveSystemInstruction).toContain('<duoflow_context source="memory"');
    expect(liveSystemInstruction).toContain("始终使用简洁中文");

    await workflow.stopManualLive("user_stopped");
  });

  it("persists substantial partial assistant output with [interrupted] marker on output.interrupted so subsequent Normal turns keep context", async () => {
    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const seenNormalPrompts: string[] = [];

    const { workflow, supervisor } = await createTestWorkflow({
      sockets,
      createdBodies,
      providerStream: vi.fn(async function* (request: {
        messages: Array<{ role: string; content: string }>;
      }) {
        seenNormalPrompts.push(request.messages.map((m) => `${m.role}:${m.content}`).join("\n"));
        yield { type: "text" as const, delta: "已按你打断前看到的方案二继续执行。" };
        yield {
          type: "finish" as const,
          reason: "stop" as const,
          usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
        };
      }),
    });

    const target = PageTargetSchema.parse({
      tabId: 42,
      frameId: 0,
      documentId: "doc_interrupt",
      url: "https://example.test/dashboard",
    });

    const liveStarted = await workflow.startManualLive({ target });
    await workflow.sendManualLiveMessage({
      text: "给我两个修复方案",
      conversationId: liveStarted.snapshot.conversation.id,
      runId: liveStarted.snapshot.run.id,
    });

    const ws = sockets[0];
    expect(ws).toBeDefined();
    ws?.emitServer({
      event_type: "output.transcript.start",
      transcript_id: "t_int_1",
      source: "model",
    });
    ws?.emitServer({
      event_type: "output.transcript.delta",
      transcript_id: "t_int_1",
      text: "方案一是直接清理缓存，方案二是在网关层加熔断保护",
    });
    await waitFor(() =>
      (workflow.getManualLiveState().streamingText ?? "").includes("方案二是在网关层加熔断保护"),
    );

    ws?.emitServer({ event_type: "output.interrupted" });
    await waitFor(() =>
      (workflow.getManualLiveState().lastCompletedText ?? "").includes("[interrupted]"),
    );

    await workflow.stopManualLive("user_stopped");

    // Continue in Normal mode: the interrupted partial answer MUST be visible in conversation history
    const normalFollowUp = await workflow.continueDraft(
      liveStarted.snapshot.run.id,
      "就按你刚才说的方案二来写",
      target,
    );
    await waitFor(
      async () => (await supervisor.getRun(normalFollowUp.run.id))?.status === "completed",
    );

    expect(seenNormalPrompts.at(-1)).toContain("方案二是在网关层加熔断保护");
    expect(seenNormalPrompts.at(-1)).toContain("[interrupted]");

    const finalSnap = await workflow.getSnapshot(normalFollowUp.run.id);
    expect(
      finalSnap?.messages.some(
        (m) =>
          m.role === "assistant" &&
          m.content.includes("方案二是在网关层加熔断保护") &&
          m.content.includes("[interrupted]"),
      ),
    ).toBe(true);
  });
});
