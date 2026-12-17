import "fake-indexeddb/auto";

import type {
  AgentCheckpoint,
  AgentToolDispatcher,
  MaskedVisionFrame,
  ModelMessage,
  ModelProvider,
  VisionFrameSource,
} from "@duoflow/agent-core";
import {
  createId,
  ProviderProfileSchema,
  type ToolDefinition,
  VisionStreamSettingsSchema,
} from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import { createDomSnapshot } from "../../content/dom-snapshot";
import { ContentPageExecutor } from "../../content/executor";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { AgentWorkflow } from "../agent/workflow";
import { AgentSupervisor } from "../supervisor/supervisor";
import type { LiveWebSocketFactory, LiveWebSocketLike } from "./adapters/opendive/live-runner";
import {
  createHostVisionFrameSource,
  createOpenDiveFastLanePlanner,
  createOpenDiveObservationAdvisor,
  createOpenDiveVisionPlugin,
  createTabImageCapturerWithCdpFallback,
  createVisionPluginRegistry,
  createVisionStreamRunSession,
  decideOpenDiveObservation,
  HYBRID_VISION_PROMPT_SECTION,
  openDiveVisionPlugin,
} from "./index";
import { applyPixelMasks, createOpenDiveDiffEvaluator } from "./offscreen-hub";

const SAMPLE_TARGET = {
  tabId: 10,
  frameId: 0,
  documentId: "doc_test_1",
  url: "https://example.com/app",
  title: "App",
};

const SAMPLE_TOOLS: ToolDefinition[] = [
  {
    name: "click_element",
    description: "Click a DOM element by snapshot idx",
    parameters: {
      type: "object",
      properties: { idx: { type: "integer" } },
      required: ["idx"],
    },
    capability: {
      effect: "reversible-write",
      executor: "content",
      scope: "page",
      risk: "medium",
      replay: "reconcile",
      permissions: [],
    },
    runtime: {
      outputTrust: "page",
      timeoutMs: 15_000,
      surfaces: ["agent"],
    },
  },
  {
    name: "scroll",
    description: "Scroll the page",
    parameters: {
      type: "object",
      properties: {
        direction: { type: "string", enum: ["up", "down", "top", "bottom"] },
        y: { type: "number" },
      },
      required: ["direction"],
    },
    capability: {
      effect: "reversible-write",
      executor: "content",
      scope: "page",
      risk: "low",
      replay: "safe",
      permissions: [],
    },
    runtime: {
      outputTrust: "trusted-status",
      timeoutMs: 10_000,
      surfaces: ["agent"],
    },
  },
];

function createStubFrameSource(overrides?: Partial<VisionFrameSource>): VisionFrameSource {
  let frameId = 0;
  return {
    captureOnce: vi.fn(async (req) => {
      frameId += 1;
      return {
        frameId,
        epoch: 1,
        tabId: req.tabId,
        documentId: req.documentId,
        capturedAt: Date.now(),
        viewportWidth: 1280,
        viewportHeight: 720,
        mediaType: "image/jpeg" as const,
        dataBase64: "AAAA",
        bytes: 3,
        changedAreaRatio: 0.12,
        salient: true,
      } satisfies MaskedVisionFrame;
    }),
    waitForSettle: vi.fn(async () => true),
    invalidate: vi.fn(),
    ...overrides,
  };
}

describe("Vision Stream Plugin & Real @opendive/stream Adapter", () => {
  it("resolves undefined when visionStream.mode is off (zero-cost default)", async () => {
    const registry = createVisionPluginRegistry();
    registry.register(openDiveVisionPlugin);
    expect(registry.resolve(undefined)).toBeUndefined();
    expect(registry.resolve({ mode: "off", provider: "opendive" })).toBeUndefined();

    const createFrameSource = vi.fn(() => createStubFrameSource());
    const session = await createVisionStreamRunSession("run_1", {
      registry,
      loadSettings: async () => ({ mode: "off" }),
      createFrameSource,
    });
    expect(session).toBeUndefined();
    expect(createFrameSource).not.toHaveBeenCalled();
  });

  it("masks sensitive pixel regions to opaque black before diffing or encoding", () => {
    const width = 10;
    const height = 10;
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    applyPixelMasks(rgba, width, height, 100, 100, [{ x: 20, y: 20, width: 30, height: 30 }]);

    const maskedOff = (3 * width + 3) * 4;
    expect([
      rgba[maskedOff],
      rgba[maskedOff + 1],
      rgba[maskedOff + 2],
      rgba[maskedOff + 3],
    ]).toEqual([0, 0, 0, 255]);
    expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([255, 255, 255, 255]);
  });

  it("uses real @opendive/stream createStream diff with identical suppression and white-modal dual-channel salience", async () => {
    const evaluator = createOpenDiveDiffEvaluator("white-modal-test");
    try {
      const width = 256;
      const height = 144;
      const base = new Uint8ClampedArray(width * height * 4).fill(250);

      // Frame 1: initial structural keyframe
      const first = await evaluator.push(new Uint8ClampedArray(base), width, height);
      expect(first.changedAreaRatio).toBe(1);
      expect(first.salient).toBe(true);

      // Frame 2: identical -> suppressed (0 changedAreaRatio)
      const same = await evaluator.push(new Uint8ClampedArray(base), width, height);
      expect(same.changedAreaRatio).toBe(0);
      expect(same.salient).toBe(false);

      // Frame 3: white-on-white modal outline spanning 40% of screen (boxRatio ~0.40 >= 0.08)
      // with thin 2px dark border (changedAreaRatio ~0.025 < 0.05 but >= 0.015) -> must be salient!
      const modal = new Uint8ClampedArray(base);
      const x0 = 40;
      const x1 = 210;
      const y0 = 20;
      const y1 = 110;
      const paint = (x: number, y: number) => {
        const off = (y * width + x) * 4;
        modal[off] = 40;
        modal[off + 1] = 40;
        modal[off + 2] = 40;
      };
      for (let x = x0; x <= x1; x += 1) {
        for (let t = 0; t < 2; t += 1) {
          paint(x, y0 + t);
          paint(x, y1 - t);
        }
      }
      for (let y = y0; y <= y1; y += 1) {
        for (let t = 0; t < 2; t += 1) {
          paint(x0 + t, y);
          paint(x1 - t, y);
        }
      }
      const modalDiff = await evaluator.push(modal, width, height);
      expect(modalDiff.changedAreaRatio).toBeGreaterThanOrEqual(0.015);
      expect(modalDiff.changedAreaRatio).toBeLessThan(0.05);
      expect(modalDiff.salient).toBe(true);
    } finally {
      evaluator.close();
    }
  });

  it("checks tab.active before captureVisibleTab and falls back cleanly to CDP Page.captureScreenshot", async () => {
    const captureVisibleTab = vi.fn(async () => "data:image/jpeg;base64,VISIBLE");
    const release = vi.fn();
    const send = vi.fn(async () => ({ data: "CDP_SHOT" }));
    const cdp = {
      acquire: vi.fn(async () => ({ send, release })),
    };

    // 1. Active tab -> uses captureVisibleTab without acquiring CDP
    const activeCapturer = createTabImageCapturerWithCdpFallback({
      getTab: async () => ({ active: true, windowId: 1, width: 1280, height: 720 }),
      captureVisibleTab,
      cdp: cdp as unknown as Parameters<typeof createTabImageCapturerWithCdpFallback>[0]["cdp"],
    });
    const r1 = await activeCapturer(10, 65);
    expect(r1?.dataUrl).toBe("data:image/jpeg;base64,VISIBLE");
    expect(cdp.acquire).not.toHaveBeenCalled();

    // 2. Inactive tab -> skips captureVisibleTab (prevents wrong-tab capture) and uses CDP
    captureVisibleTab.mockClear();
    const inactiveCapturer = createTabImageCapturerWithCdpFallback({
      getTab: async () => ({ active: false, windowId: 1, width: 1280, height: 720 }),
      captureVisibleTab,
      cdp: cdp as unknown as Parameters<typeof createTabImageCapturerWithCdpFallback>[0]["cdp"],
    });
    const r2 = await inactiveCapturer(10, 65);
    expect(captureVisibleTab).not.toHaveBeenCalled();
    expect(cdp.acquire).toHaveBeenCalledWith(10);
    expect(send).toHaveBeenCalledWith("Page.captureScreenshot", { format: "jpeg", quality: 65 });
    expect(r2?.dataUrl).toBe("data:image/jpeg;base64,CDP_SHOT");
    expect(release).toHaveBeenCalledTimes(1);

    // 3. Active tab where captureVisibleTab throws -> falls back to CDP
    captureVisibleTab.mockRejectedValueOnce(new Error("window unfocused"));
    const r3 = await activeCapturer(10, 65);
    expect(r3?.dataUrl).toBe("data:image/jpeg;base64,CDP_SHOT");
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("fails closed in host frame guard when sensitive masks cannot be queried or document drifts", async () => {
    const sendOffscreenMessage = vi.fn(async () => ({
      ok: true,
      frameId: 1,
      capturedAt: Date.now(),
      width: 1280,
      height: 720,
      changedAreaRatio: 1,
      salient: true,
      jpegBase64: "MASKED",
      bytes: 4,
    }));
    const release = vi.fn(async () => undefined);
    const acquire = vi.fn(async () => release);
    let docCurrent = true;
    const querySensitiveMasks = vi.fn(
      async () =>
        null as null | {
          viewportWidth: number;
          viewportHeight: number;
          masks: [];
        },
    );

    const source = createHostVisionFrameSource("stream_fail_closed", {
      offscreenCoordinator: { acquire },
      sendOffscreenMessage,
      querySensitiveMasks,
      captureTabImage: vi.fn(async () => ({ dataUrl: "data:image/jpeg;base64,RAW" })),
      isDocumentCurrent: () => docCurrent,
    });

    const ac = new AbortController();
    expect(
      await source.captureOnce({ tabId: 10, documentId: "doc_1", signal: ac.signal }),
    ).toBeNull();
    expect(sendOffscreenMessage).not.toHaveBeenCalled();

    // Multiple captures reuse the same session-scoped Offscreen lease so OpenDive's diff baseline persists
    querySensitiveMasks.mockResolvedValue({
      viewportWidth: 1280,
      viewportHeight: 720,
      masks: [],
    });
    const frame1 = await source.captureOnce({ tabId: 10, documentId: "doc_1", signal: ac.signal });
    const frame2 = await source.captureOnce({ tabId: 10, documentId: "doc_1", signal: ac.signal });
    expect(frame1?.dataBase64).toBe("MASKED");
    expect(frame2?.dataBase64).toBe("MASKED");
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    // Document drifted -> returns null immediately
    docCurrent = false;
    expect(
      await source.captureOnce({ tabId: 10, documentId: "doc_1", signal: ac.signal }),
    ).toBeNull();

    // Session dispose deterministically resets stream and releases the Offscreen lease once
    await source.dispose?.();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps structured DOM tasks at 0 frames and attaches ephemeral frame on canvas/stall", async () => {
    expect(
      decideOpenDiveObservation({
        instruction: "Click the Settings tab",
        domCoverage: 0.95,
        hasCanvas: false,
      }).mode,
    ).toBe("dom-only");

    expect(
      decideOpenDiveObservation({
        instruction: "Draw a red rectangle inside the canvas",
        domCoverage: 0.9,
        hasCanvas: true,
      }).mode,
    ).toBe("visual-priority");

    const frameSource = createStubFrameSource();
    const advisor = createOpenDiveObservationAdvisor({
      frameSource,
      config: VisionStreamSettingsSchema.parse({ mode: "hybrid" }),
    });

    expect(advisor.getPromptSection?.({ mode: "hybrid", hasPageTarget: true })).toBe(
      HYBRID_VISION_PROMPT_SECTION,
    );
    expect(advisor.getPromptSection?.({ mode: "hybrid", hasPageTarget: false })).toBeUndefined();

    const baseMessages: ModelMessage[] = [{ role: "user", content: "Click Save button" }];
    const ac = new AbortController();

    advisor.observeToolResult?.({
      toolName: "page_snapshot",
      ok: true,
      surfaceMetrics: { domCoverage: 0.96, hasCanvas: false, domSignature: "sig_1" },
    });
    const out1 = await advisor.enrichMessages(baseMessages, {
      runId: "run_1",
      sessionId: "conv_1",
      userInstruction: "Click Save button",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out1).toBe(baseMessages);
    expect(frameSource.captureOnce).not.toHaveBeenCalled();

    advisor.observeToolResult?.({
      toolName: "page_snapshot",
      ok: true,
      surfaceMetrics: { domCoverage: 0.96, hasCanvas: false, domSignature: "sig_1" },
    });
    const out2 = await advisor.enrichMessages(baseMessages, {
      runId: "run_1",
      sessionId: "conv_1",
      userInstruction: "Click Save button",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(1);
    expect(out2.length).toBe(baseMessages.length + 1);
    const trailing = out2.at(-1);
    expect(Array.isArray(trailing?.content)).toBe(true);
    expect(advisor.getSummary?.().framesAttached).toBe(1);
  });

  it("uses real OpenDive matchInstantAction + createSafetyGate (correct scroll name, ordinal match, visual & risky rejection)", async () => {
    const frameSource = createStubFrameSource();
    const planner = createOpenDiveFastLanePlanner({ frameSource });

    // Bug 1 fix: scroll emits DuoFlow's real tool name `"scroll"` (NOT `"scroll_page"`)
    const scrollEn = await planner.tryPlan({
      userText: "scroll down 2",
      target: SAMPLE_TARGET,
      elements: [],
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(scrollEn?.toolName).toBe("scroll");
    expect(scrollEn?.arguments).toEqual({ direction: "down", y: 240 });

    const scrollZh = await planner.tryPlan({
      userText: "向上滚动",
      target: SAMPLE_TARGET,
      elements: [],
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(scrollZh?.toolName).toBe("scroll");
    expect(scrollZh?.arguments).toEqual({ direction: "up", y: 360 });

    // Multi-step rejection
    expect(
      await planner.tryPlan({
        userText: "Click Settings and then enable Dark Mode",
        target: SAMPLE_TARGET,
        elements: [{ idx: 3, role: "button", label: "Settings", enabled: true }],
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    ).toBeNull();

    // Strict visual-word negative rejection ("green button" must NOT falsely match unlabeled/other buttons)
    expect(
      await planner.tryPlan({
        userText: "Click the green button",
        target: SAMPLE_TARGET,
        elements: [
          { idx: 1, role: "button", label: "Cancel", enabled: true },
          { idx: 2, role: "button", label: "Continue", enabled: true },
        ],
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    ).toBeNull();

    // Multilingual risky-label safety gate floor (Delete / 提交订单 must escalate to full LLM + approval)
    expect(
      await planner.tryPlan({
        userText: "Click Delete account",
        target: SAMPLE_TARGET,
        elements: [{ idx: 5, role: "button", label: "Delete account", enabled: true }],
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    ).toBeNull();
    expect(
      await planner.tryPlan({
        userText: "点击提交订单",
        target: SAMPLE_TARGET,
        elements: [{ idx: 6, role: "button", label: "提交订单", enabled: true }],
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    ).toBeNull();

    // Ordinal disambiguation ("Click the 2nd Edit button")
    const ordinalPlan = await planner.tryPlan({
      userText: "Click the 2nd Edit button",
      target: SAMPLE_TARGET,
      elements: [
        { idx: 11, role: "button", label: "Edit", y: 100, enabled: true },
        { idx: 12, role: "button", label: "Edit", y: 200, enabled: true },
      ],
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(ordinalPlan?.toolName).toBe("click_element");
    expect(ordinalPlan?.arguments).toEqual({ idx: 12 });

    // End-to-end through run-bridge: verifies Dispatcher & Checkpoint are called (0 LLM calls)
    const registry = createVisionPluginRegistry();
    registry.register(openDiveVisionPlugin);
    const session = await createVisionStreamRunSession("run_fast_1", {
      registry,
      loadSettings: async () => ({ mode: "hybrid", instantActionEnabled: true }),
      createFrameSource: () => frameSource,
      loadSnapshotElements: async () => ({
        elements: [{ idx: 7, role: "checkbox", label: "24-Hour", enabled: true }],
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    });
    expect(session).toBeDefined();

    const dispatched: string[] = [];
    const checkpoints: AgentCheckpoint["type"][] = [];
    const dispatcher: AgentToolDispatcher = {
      dispatch: vi.fn(async (call) => {
        dispatched.push(call.name);
        return { ok: true, observation: "clicked" };
      }),
    };
    const fastRunId = createId("run");
    const fastConvId = createId("conversation");
    const fastResult = await session!.tryFastLane({
      runId: fastRunId,
      conversationId: fastConvId,
      userText: "Click 24-Hour checkbox",
      target: SAMPLE_TARGET,
      tools: SAMPLE_TOOLS,
      dispatcher,
      checkpoint: async (cp) => {
        checkpoints.push(cp.type);
      },
      signal: new AbortController().signal,
    });

    expect(fastResult?.status).toBe("completed");
    expect(fastResult?.toolCalls).toBe(1);
    expect(dispatched).toEqual(["click_element"]);
    expect(checkpoints).toContain("tool-planned");
    expect(checkpoints).toContain("tool-result");
  });

  it("executes Lane-2 Gemini Live Interactions session with standard Dispatcher & Checkpoints", async () => {
    const sentPayloads: Record<string, unknown>[] = [];
    let socketRef: LiveWebSocketLike | undefined;

    const mockFetch = vi.fn(async (inputUrl: RequestInfo | URL) => {
      const url = String(inputUrl);
      if (url.endsWith("/interactions")) {
        return new Response(
          JSON.stringify({ id: "int_std_1", model: "gemini-live-1", status: "idle" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/interactions/int_std_1/auth_tokens")) {
        return new Response(JSON.stringify({ auth_token: "auth_tokens/std_1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const fakePlugin = createOpenDiveVisionPlugin({
      fetch: mockFetch,
      createWebSocket: () => {
        const ws: LiveWebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(data: string) {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            sentPayloads.push(parsed);
            if (parsed.event_type === "interaction.connect") {
              queueMicrotask(() =>
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "interaction.connected",
                    interaction_id: "int_std_1",
                  }),
                }),
              );
            } else if (parsed.event_type === "input") {
              queueMicrotask(() => {
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "function_call",
                    call_id: "call_live_1",
                    name: "scroll",
                    arguments: { direction: "down" },
                  }),
                });
                ws.onmessage?.({
                  data: JSON.stringify({ event_type: "interaction.status_update", status: "idle" }),
                });
              });
            } else if (parsed.event_type === "function_result") {
              queueMicrotask(() => {
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "output.transcript.delta",
                    transcript_id: "tr_std_1",
                    source: "model",
                    transcription_type: "final",
                    text: "已滚动并确认页面更新。",
                  }),
                });
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "interaction.status_update",
                    status: "idle",
                    usage: { total_input_tokens: 120, total_output_tokens: 18, total_tokens: 138 },
                  }),
                });
              });
            }
          },
          close() {
            // noop
          },
        };
        socketRef = ws;
        queueMicrotask(() => ws.onopen?.({}));
        return ws;
      },
    });

    const runner = fakePlugin.createLiveRunner!({
      config: VisionStreamSettingsSchema.parse({ mode: "live" }),
    });
    const geminiProfile = ProviderProfileSchema.parse({
      id: "prof_gemini",
      name: "Gemini Live",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-live-1",
      apiKey: "test-key",
    });
    expect(runner.supports(geminiProfile)).toBe(true);
    expect(
      runner.supports({
        ...geminiProfile,
        model: "gemini-2.5-flash",
      }),
    ).toBe(false);

    const frameSource = createStubFrameSource();
    const checkpoints: AgentCheckpoint[] = [];
    const dispatcher: AgentToolDispatcher = {
      dispatch: vi.fn(async () => ({ ok: true, observation: "scrolled" })),
    };

    const liveRunId = createId("run");
    const liveConvId = createId("conversation");
    const result = await runner.run({
      runId: liveRunId,
      conversationId: liveConvId,
      sessionId: liveConvId,
      systemPrompt: "You are DuoFlow.",
      userText: "向下滚动查看内容",
      tools: SAMPLE_TOOLS,
      profile: geminiProfile,
      target: SAMPLE_TARGET,
      dispatcher,
      frameSource,
      checkpoint: async (cp) => {
        checkpoints.push(cp);
      },
      signal: new AbortController().signal,
    });

    expect(socketRef).toBeDefined();
    expect(socketRef?.binaryType).toBe("arraybuffer");
    expect(result.status).toBe("completed");
    expect(result.toolCalls).toBe(1);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1);
    // Parent assistant(toolCalls) must precede tool-planned and tool-result
    const checkpointOrder = checkpoints.map((c) => c.type);
    expect(checkpointOrder.indexOf("assistant")).toBeLessThan(
      checkpointOrder.indexOf("tool-planned"),
    );
    expect(checkpointOrder.indexOf("tool-planned")).toBeLessThan(
      checkpointOrder.indexOf("tool-result"),
    );
    expect(result.messages.map((m) => m.role)).toEqual(["assistant", "tool", "assistant"]);
    expect(sentPayloads.some((p) => p.event_type === "interaction.connect")).toBe(true);
    expect(sentPayloads.some((p) => p.event_type === "function_result")).toBe(true);
  });

  it("decodes Chrome Blob frames, replies unknown_tool, keeps parent assistant before approval pause, and falls back to Hybrid on setup failure", async () => {
    const createOkFetch = (id: string) =>
      vi.fn(async (inputUrl: RequestInfo | URL) => {
        const url = String(inputUrl);
        if (url.endsWith("/interactions")) {
          return new Response(JSON.stringify({ id, model: "gemini-live-1", status: "idle" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith(`/interactions/${id}/auth_tokens`)) {
          return new Response(JSON.stringify({ auth_token: `auth_tokens/${id}` }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch;

    const fakeBlobPlugin = createOpenDiveVisionPlugin({
      fetch: createOkFetch("int_blob_1"),
      createWebSocket: () => {
        const ws: LiveWebSocketLike = {
          readyState: 1,
          binaryType: "blob",
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(data: string) {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            const emitBlob = (payload: unknown) => {
              const serialized = JSON.stringify(payload);
              const blob = new Blob([serialized], { type: "application/json" });
              if (typeof blob.text !== "function") {
                Object.defineProperty(blob, "text", { value: async () => serialized });
              }
              queueMicrotask(() => ws.onmessage?.({ data: blob }));
            };
            if (parsed.event_type === "interaction.connect") {
              emitBlob({ event_type: "interaction.connected", interaction_id: "int_blob_1" });
            } else if (parsed.event_type === "input") {
              emitBlob({
                event_type: "function_call",
                call_id: "real_1",
                name: "click_element",
                arguments: { idx: 5 },
              });
              emitBlob({ event_type: "interaction.status_update", status: "idle" });
            }
          },
          close() {
            // noop
          },
        };
        queueMicrotask(() => ws.onopen?.({}));
        return ws;
      },
    });

    const geminiProfile = ProviderProfileSchema.parse({
      id: "prof_gemini_blob",
      name: "Gemini Live",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-live-1",
      apiKey: "test-key",
    });

    // 1. Verify Blob decoding + parent assistant persisted before approval pause (no orphan tool row)
    const checkpoints: AgentCheckpoint[] = [];
    const runner = fakeBlobPlugin.createLiveRunner!({
      config: VisionStreamSettingsSchema.parse({ mode: "live" }),
    });
    const pausedRes = await runner.run({
      runId: createId("run"),
      conversationId: createId("conversation"),
      sessionId: createId("conversation"),
      systemPrompt: "You are DuoFlow.",
      userText: "Click element 5",
      tools: SAMPLE_TOOLS,
      profile: geminiProfile,
      target: SAMPLE_TARGET,
      dispatcher: {
        dispatch: vi.fn(async () => ({
          ok: true,
          awaitingUser: true,
          observation: "awaiting approval",
        })),
      },
      frameSource: createStubFrameSource(),
      checkpoint: async (cp) => {
        checkpoints.push(cp);
      },
      signal: new AbortController().signal,
    });
    expect(pausedRes.awaitingUser).toBe(true);
    expect(pausedRes.messages.map((m) => m.role)).toEqual(["assistant", "tool"]);
    expect(checkpoints.map((c) => c.type)).toEqual(["assistant", "tool-planned", "tool-result"]);

    // 2. Verify unknown-only toolCall still sends explicit unknown_tool function_result so server never hangs
    const unknownSent: Record<string, unknown>[] = [];
    const unknownOnlyPlugin = createOpenDiveVisionPlugin({
      fetch: createOkFetch("int_unk_1"),
      createWebSocket: () => {
        const ws: LiveWebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(data: string) {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            unknownSent.push(parsed);
            if (parsed.event_type === "interaction.connect") {
              queueMicrotask(() =>
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "interaction.connected",
                    interaction_id: "int_unk_1",
                  }),
                }),
              );
            } else if (parsed.event_type === "input") {
              queueMicrotask(() => {
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "function_call",
                    call_id: "unk_only_1",
                    name: "ghost_tool",
                    arguments: {},
                  }),
                });
              });
            } else if (parsed.event_type === "function_result") {
              queueMicrotask(() => {
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "output.transcript.delta",
                    transcript_id: "tr_unk_1",
                    source: "model",
                    transcription_type: "final",
                    text: "Recovered after unknown tool.",
                  }),
                });
                ws.onmessage?.({
                  data: JSON.stringify({ event_type: "interaction.status_update", status: "idle" }),
                });
              });
            }
          },
          close() {
            // noop
          },
        };
        queueMicrotask(() => ws.onopen?.({}));
        return ws;
      },
    });
    const unknownRunner = unknownOnlyPlugin.createLiveRunner!({
      config: VisionStreamSettingsSchema.parse({ mode: "live" }),
    });
    const unkRes = await unknownRunner.run({
      runId: createId("run"),
      conversationId: createId("conversation"),
      sessionId: createId("conversation"),
      systemPrompt: "You are DuoFlow.",
      userText: "Test unknown tool",
      tools: SAMPLE_TOOLS,
      profile: geminiProfile,
      target: SAMPLE_TARGET,
      dispatcher: { dispatch: vi.fn(async () => ({ ok: true })) },
      frameSource: createStubFrameSource(),
      checkpoint: async () => undefined,
      signal: new AbortController().signal,
    });
    expect(unkRes.status).toBe("completed");
    expect(unknownSent).toContainEqual({
      event_type: "function_result",
      call_id: "unk_only_1",
      name: "ghost_tool",
      is_error: true,
      result: { error: "unknown_tool" },
    });

    // 3. Verify zero-side-effect setup failure in Live mode falls back cleanly to Lane 1 Hybrid-REST
    const failingLivePlugin = createOpenDiveVisionPlugin({
      fetch: createOkFetch("int_fail_1"),
      createWebSocket: () => {
        const ws: LiveWebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send() {
            queueMicrotask(() =>
              ws.onclose?.({ code: 1008, reason: "live interaction unavailable" }),
            );
          },
          close() {
            // noop
          },
        };
        queueMicrotask(() => ws.onopen?.({}));
        return ws;
      },
    });
    const registry = createVisionPluginRegistry();
    registry.register(failingLivePlugin);
    const session = await createVisionStreamRunSession("run_fallback_1", {
      registry,
      loadSettings: async () => ({ mode: "live", provider: "opendive" }),
      createFrameSource: () => createStubFrameSource(),
    });
    expect(session).toBeDefined();
    expect(session!.getPromptSection(true)).toContain("实时视觉流模式已启用");
    const liveRes = await session!.tryLiveRun({
      runId: createId("run"),
      conversationId: createId("conversation"),
      sessionId: createId("conversation"),
      systemPrompt: "You are DuoFlow.",
      userText: "Hello",
      tools: SAMPLE_TOOLS,
      profile: geminiProfile,
      target: SAMPLE_TARGET,
      dispatcher: { dispatch: vi.fn(async () => ({ ok: true })) },
      checkpoint: async () => undefined,
      signal: new AbortController().signal,
    });
    expect(liveRes).toBeNull();
    // Prompt automatically downgrades to Hybrid-REST guidance after fallback
    expect(session!.getPromptSection(true)).toBe(HYBRID_VISION_PROMPT_SECTION);
  });

  it("resets advisor stall state after a successful non-snapshot action and clears one-shot coordinate flag", async () => {
    const frameSource = createStubFrameSource();
    const advisor = createOpenDiveObservationAdvisor({
      frameSource,
      config: VisionStreamSettingsSchema.parse({ mode: "hybrid" }),
    });
    const baseMessages: ModelMessage[] = [{ role: "user", content: "Click Save button" }];
    const ac = new AbortController();

    // Turn 1: initial snapshot -> 0 captures
    advisor.observeToolResult?.({
      toolName: "page_snapshot",
      ok: true,
      surfaceMetrics: { domCoverage: 0.96, hasCanvas: false, domSignature: "sig_same" },
    });
    await advisor.enrichMessages(baseMessages, {
      runId: "run_s",
      sessionId: "conv_s",
      userInstruction: "Click Save button",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(0);

    // Turn 2: repeated identical snapshot -> stall-escalation triggers 1 capture
    advisor.observeToolResult?.({
      toolName: "page_snapshot",
      ok: true,
      surfaceMetrics: { domCoverage: 0.96, hasCanvas: false, domSignature: "sig_same" },
    });
    await advisor.enrichMessages(baseMessages, {
      runId: "run_s",
      sessionId: "conv_s",
      userInstruction: "Click Save button",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(1);

    // Turn 3: successful click_element clears sticky stall state -> 0 new captures!
    advisor.observeToolResult?.({
      toolName: "click_element",
      ok: true,
    });
    const out3 = await advisor.enrichMessages(baseMessages, {
      runId: "run_s",
      sessionId: "conv_s",
      userInstruction: "Click Save button",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out3).toBe(baseMessages);
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(1);

    // Turn 4: click_at triggers exactly 1 visual confirmation capture, then auto-resets
    advisor.observeToolResult?.({
      toolName: "click_at",
      ok: true,
      isCoordinateAction: true,
    });
    await advisor.enrichMessages(baseMessages, {
      runId: "run_s",
      sessionId: "conv_s",
      userInstruction: "Click Save button",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(2);

    // Turn 5: no new coordinate action -> stays at 2 captures (flag was consumed, not sticky)
    const out5 = await advisor.enrichMessages(baseMessages, {
      runId: "run_s",
      sessionId: "conv_s",
      userInstruction: "Click Save button",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out5).toBe(baseMessages);
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(2);
  });

  it("skips full-viewport transparent #duoflow-page-shell-host wrapper in getVisionMasks while masking passwords and bounded shadow widgets", async () => {
    const prevInnerWidth = window.innerWidth;
    const prevInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 840, configurable: true });
    document.body.innerHTML = "";
    const executor = new ContentPageExecutor(document, "doc_mask_1");
    try {
      // Full-viewport transparent page shell host (must NOT black out the entire 1280x840 viewport!)
      const shellHost = document.createElement("div");
      shellHost.id = "duoflow-page-shell-host";
      shellHost.dataset.duoflowOwned = "duoflow";
      shellHost.dataset.duoflowRoot = "true";
      shellHost.getBoundingClientRect = () => new DOMRect(0, 0, 1280, 840);
      const shadow = shellHost.attachShadow({ mode: "open" });
      const fab = document.createElement("button");
      fab.className = "wa-fab";
      fab.getBoundingClientRect = () => new DOMRect(1220, 780, 44, 44);
      shadow.append(fab);

      // Sensitive password field (MUST always be masked)
      const pwd = document.createElement("input");
      pwd.type = "password";
      pwd.getBoundingClientRect = () => new DOMRect(100, 200, 240, 32);

      document.body.append(shellHost, pwd);

      const res = (await executor.execute({ type: "getVisionMasks" })) as {
        masks: { x: number; y: number; width: number; height: number }[];
      };

      // No mask should cover the full viewport
      expect(res.masks.some((m) => m.width >= 1200 && m.height >= 800)).toBe(false);
      // Both password input and bounded FAB widget are masked
      expect(res.masks.some((m) => m.x <= 100 && m.y <= 200 && m.width >= 240)).toBe(true);
      expect(res.masks.some((m) => m.x <= 1220 && m.y <= 780 && m.width <= 60)).toBe(true);
    } finally {
      executor.dispose();
      document.body.innerHTML = "";
      Object.defineProperty(window, "innerWidth", { value: prevInnerWidth, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: prevInnerHeight, configurable: true });
    }
  });

  it("exposes hidden-checkbox label as role=checkbox in createDomSnapshot so Lane 0 matches time.gov 24-Hour checkbox", async () => {
    document.body.innerHTML = `
      <input id="fmt24" type="checkbox" style="display:none" />
      <label for="fmt24">24-Hour</label>
    `;
    try {
      const label = document.querySelector("label")!;
      label.getBoundingClientRect = () => new DOMRect(20, 40, 90, 24);

      const { snapshot } = createDomSnapshot(document, "doc_time_1", 1);
      const node = snapshot.nodes.find((n) => n.name === "24-Hour");
      expect(node?.role).toBe("checkbox");

      const planner = createOpenDiveFastLanePlanner({ frameSource: createStubFrameSource() });
      const plan = await planner.tryPlan({
        userText: "Click the 24-Hour checkbox",
        target: SAMPLE_TARGET,
        elements: snapshot.nodes.map((n) => ({
          idx: n.index,
          role: n.role,
          label: n.name,
          enabled: !n.disabled,
        })),
        viewportWidth: 1280,
        viewportHeight: 720,
      });
      expect(plan?.toolName).toBe("click_element");
      expect(plan?.arguments).toEqual({ idx: node!.index });
    } finally {
      document.body.innerHTML = "";
    }
  });

  it("throttles visual-priority frames across routine DOM turns and suppresses unchanged frames", async () => {
    let diffRatio = 0.25;
    const frameSource = createStubFrameSource({
      captureOnce: vi.fn(async (req) => ({
        frameId: 1,
        epoch: 1,
        tabId: req.tabId,
        documentId: req.documentId,
        capturedAt: Date.now(),
        viewportWidth: 1280,
        viewportHeight: 840,
        mediaType: "image/jpeg" as const,
        dataBase64: "FRAME",
        bytes: 5,
        changedAreaRatio: diffRatio,
        salient: diffRatio > 0.05,
      })),
    });
    const advisor = createOpenDiveObservationAdvisor({
      frameSource,
      config: VisionStreamSettingsSchema.parse({ mode: "hybrid" }),
    });
    const baseMessages: ModelMessage[] = [{ role: "user", content: "Draw a note on the canvas" }];
    const ac = new AbortController();

    // Turn 1 (canvas visual-priority): attaches initial frame
    advisor.observeToolResult?.({
      toolName: "page_snapshot",
      ok: true,
      surfaceMetrics: { domCoverage: 0.4, hasCanvas: true, domSignature: "canvas_1" },
    });
    const out1 = await advisor.enrichMessages(baseMessages, {
      runId: "run_c",
      sessionId: "conv_c",
      userInstruction: "Draw a note on the canvas",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out1.length).toBe(baseMessages.length + 1);
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(1);

    // Turn 2 & 3 (routine input_text / press_key): throttled -> 0 extra captures!
    advisor.observeToolResult?.({ toolName: "input_text", ok: true });
    const out2 = await advisor.enrichMessages(baseMessages, {
      runId: "run_c",
      sessionId: "conv_c",
      userInstruction: "Draw a note on the canvas",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out2).toBe(baseMessages);
    advisor.observeToolResult?.({ toolName: "press_key", ok: true });
    const out3 = await advisor.enrichMessages(baseMessages, {
      runId: "run_c",
      sessionId: "conv_c",
      userInstruction: "Draw a note on the canvas",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out3).toBe(baseMessages);
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(1);

    // Turn 4 (new snapshot with 0% pixel change): captures once to check diff, suppresses identical frame
    diffRatio = 0;
    advisor.observeToolResult?.({
      toolName: "page_snapshot",
      ok: true,
      surfaceMetrics: { domCoverage: 0.4, hasCanvas: true, domSignature: "canvas_2" },
    });
    const out4 = await advisor.enrichMessages(baseMessages, {
      runId: "run_c",
      sessionId: "conv_c",
      userInstruction: "Draw a note on the canvas",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out4).toBe(baseMessages);
    expect(frameSource.captureOnce).toHaveBeenCalledTimes(2);
    expect(advisor.getSummary?.().framesAttached).toBe(1);

    // Turn 5 (after coordinate action click_at): attaches confirmation frame even if diff is small
    diffRatio = 0.08;
    advisor.observeToolResult?.({
      toolName: "click_at",
      ok: true,
      isCoordinateAction: true,
    });
    const out5 = await advisor.enrichMessages(baseMessages, {
      runId: "run_c",
      sessionId: "conv_c",
      userInstruction: "Draw a note on the canvas",
      target: SAMPLE_TARGET,
      signal: ac.signal,
    });
    expect(out5.length).toBe(baseMessages.length + 1);
    expect(advisor.getSummary?.().framesAttached).toBe(2);
  });

  it("completes Lane 0 end-to-end through real AgentWorkflow + AgentSupervisor without RunTransitionError (0 LLM calls)", async () => {
    const database = new DuoFlowDatabase(`vision-lane0-e2e-${crypto.randomUUID()}`);
    const supervisor = await AgentSupervisor.open(database);
    const providerStream = vi.fn();
    const profile = ProviderProfileSchema.parse({
      id: "prof_lane0_e2e",
      name: "Test Gemini",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-3.8-flash",
      apiKey: "test-key",
    });
    const fakeProvider: ModelProvider = {
      profile,
      stream: providerStream as unknown as ModelProvider["stream"],
    };

    const registry = createVisionPluginRegistry();
    registry.register(openDiveVisionPlugin);
    const frameSource = createStubFrameSource();
    const dispatchTool = vi.fn(async () => ({
      ok: true as const,
      observation: '{"clicked":true}',
      outputTrust: "page" as const,
    }));

    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => profile,
      createProvider: () => fakeProvider,
      tools: SAMPLE_TOOLS,
      dispatchTool,
      requiresToolApproval: async () => false,
      visionStreamBridge: {
        registry,
        loadSettings: async () => ({
          mode: "hybrid",
          provider: "opendive",
          instantActionEnabled: true,
        }),
        createFrameSource: () => frameSource,
        loadSnapshotElements: async () => ({
          elements: [
            { idx: 1, role: "button", label: "Cancel", enabled: true },
            { idx: 7, role: "checkbox", label: "24-Hour", enabled: true },
          ],
          viewportWidth: 1280,
          viewportHeight: 840,
        }),
      },
    });

    try {
      const started = await workflow.start({
        prompt: "Click the 24-Hour checkbox",
        target: {
          tabId: SAMPLE_TARGET.tabId,
          frameId: 0,
          documentId: SAMPLE_TARGET.documentId,
          url: SAMPLE_TARGET.url,
        },
      });
      await workflow.waitForIdle(started.run.id);

      const snapshot = await workflow.getSnapshot(started.run.id);
      expect(snapshot?.run.status).toBe("completed");
      expect(snapshot?.run.taskError).toBeUndefined();
      expect(providerStream).not.toHaveBeenCalled();
      expect(dispatchTool).toHaveBeenCalledTimes(1);
      expect(dispatchTool).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "click_element",
          arguments: { idx: 7 },
        }),
        expect.anything(),
      );
      expect(snapshot?.messages.map((m) => m.role)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
      ]);
      expect(snapshot?.messages.at(-1)?.content).toContain("24-Hour");
    } finally {
      await database.delete();
    }
  });

  it("routes gemini-live-1 to v1beta Live Interactions API with paired initial frame, tool calls, and rolling captions", async () => {
    const httpCalls: { url: string; body: Record<string, unknown> }[] = [];
    const mockFetch = vi.fn(async (inputUrl: RequestInfo | URL, init?: RequestInit) => {
      const url = String(inputUrl);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      httpCalls.push({ url, body });
      if (url.endsWith("/interactions")) {
        return new Response(
          JSON.stringify({ id: "int_live_001", model: "gemini-live-1", status: "idle" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/interactions/int_live_001/auth_tokens")) {
        return new Response(JSON.stringify({ auth_token: "auth_tokens/ephem_secret_123" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const sentPayloads: Record<string, unknown>[] = [];
    let connectedWsUrl = "";
    const plugin = createOpenDiveVisionPlugin({
      fetch: mockFetch,
      createWebSocket: (url) => {
        connectedWsUrl = url;
        const ws: LiveWebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(data: string) {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            sentPayloads.push(parsed);
            if (parsed.event_type === "interaction.connect") {
              queueMicrotask(() =>
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "interaction.connected",
                    interaction_id: "int_live_001",
                  }),
                }),
              );
            } else if (parsed.event_type === "input") {
              queueMicrotask(() => {
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "function_call",
                    call_id: "call_live_1",
                    name: "click_element",
                    arguments: { idx: 7 },
                  }),
                });
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "interaction.status_update",
                    status: "idle",
                  }),
                });
              });
            } else if (parsed.event_type === "function_result") {
              queueMicrotask(() => {
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "output.transcript.start",
                    transcript_id: "tr_1",
                    source: "model",
                  }),
                });
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "output.transcript.delta",
                    transcript_id: "tr_1",
                    transcription_type: "interim",
                    text: "draft ignored",
                  }),
                });
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "output.transcript.delta",
                    transcript_id: "tr_1",
                    transcription_type: "final",
                    text: "Clicked the 24-Hour checkbox via Live Interactions.",
                  }),
                });
                ws.onmessage?.({
                  data: JSON.stringify({
                    event_type: "interaction.status_update",
                    status: "idle",
                    usage: { total_input_tokens: 120, total_output_tokens: 24, total_tokens: 144 },
                  }),
                });
              });
            }
          },
          close() {
            // noop
          },
        };
        queueMicrotask(() => ws.onopen?.({}));
        return ws;
      },
    });

    const liveProfile = ProviderProfileSchema.parse({
      id: "prof_gemini_live_1",
      name: "Gemini Live 1",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-live-1",
      apiKey: "secret-live-key",
    });

    const checkpoints: AgentCheckpoint[] = [];
    const dispatch = vi.fn(async () => ({ ok: true as const, observation: '{"clicked":true}' }));
    const runner = plugin.createLiveRunner!({
      config: VisionStreamSettingsSchema.parse({ mode: "live" }),
    });
    const res = await runner.run({
      runId: createId("run"),
      conversationId: createId("conversation"),
      sessionId: createId("conversation"),
      systemPrompt: "You are DuoFlow.",
      userText: "Click the 24-Hour checkbox",
      tools: SAMPLE_TOOLS,
      profile: liveProfile,
      target: SAMPLE_TARGET,
      dispatcher: { dispatch },
      frameSource: createStubFrameSource(),
      checkpoint: async (cp) => {
        checkpoints.push(cp);
      },
      signal: new AbortController().signal,
    });

    expect(res.status).toBe("completed");
    expect(res.toolCalls).toBe(1);
    expect(httpCalls[0]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(httpCalls[0]?.body.store).toBe(false);
    expect(httpCalls[0]?.body.model).toBe("gemini-live-1");
    expect(connectedWsUrl).toContain("auth_token=auth_tokens%2Fephem_secret_123");
    expect(connectedWsUrl).not.toContain("secret-live-key");

    const inputEvent = sentPayloads.find((p) => p.event_type === "input") as
      | { content?: Array<{ type: string; text?: string; mime_type?: string }> }
      | undefined;
    expect(inputEvent?.content?.map((c) => c.type)).toEqual(["image", "text"]);
    expect(inputEvent?.content?.[1]?.text).toBe("Click the 24-Hour checkbox");

    expect(sentPayloads).toContainEqual({
      event_type: "function_result",
      call_id: "call_live_1",
      name: "click_element",
      is_error: false,
      result: { output: '{"clicked":true}' },
    });
    expect(checkpoints.map((c) => c.type)).toEqual([
      "assistant",
      "tool-planned",
      "tool-result",
      "assistant",
    ]);
    const finalMsg = res.messages.at(-1);
    expect(finalMsg?.role).toBe("assistant");
    expect(finalMsg?.content).toBe("Clicked the 24-Hour checkbox via Live Interactions.");
    expect(finalMsg?.content).not.toContain("draft ignored");
  });

  it("guards gemini-live-duplex-1 with zero-cost Hybrid fallback on text turns and redacts secrets on setup failure", async () => {
    const mockFetch = vi.fn();
    const mockWs = vi.fn();
    const plugin = createOpenDiveVisionPlugin({
      fetch: mockFetch as unknown as typeof fetch,
      createWebSocket: mockWs as unknown as LiveWebSocketFactory,
    });
    const registry = createVisionPluginRegistry();
    registry.register(plugin);

    const session = await createVisionStreamRunSession("run_duplex_guard", {
      registry,
      loadSettings: async () => ({ mode: "live", provider: "opendive" }),
      createFrameSource: () => createStubFrameSource(),
    });
    expect(session).toBeDefined();

    const duplexProfile = ProviderProfileSchema.parse({
      id: "prof_gemini_duplex",
      name: "Gemini Live Duplex 1",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-live-duplex-1",
      apiKey: "secret-duplex-key",
    });

    const liveRes = await session!.tryLiveRun({
      runId: createId("run"),
      conversationId: createId("conversation"),
      sessionId: createId("conversation"),
      systemPrompt: "You are DuoFlow.",
      userText: "Summarize this page",
      tools: SAMPLE_TOOLS,
      profile: duplexProfile,
      target: SAMPLE_TARGET,
      dispatcher: { dispatch: vi.fn(async () => ({ ok: true })) },
      checkpoint: async () => undefined,
      signal: new AbortController().signal,
    });

    expect(liveRes).toBeNull();
    // Zero HTTP / WebSocket calls made -> zero per-minute billing exposure
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockWs).not.toHaveBeenCalled();
    expect(session!.getPromptSection(true)).toBe(HYBRID_VISION_PROMPT_SECTION);

    // Also verify HTTP createLiveInteraction failure falls back cleanly with redacted API key
    const failingFetch = vi.fn(
      async () => new Response("invalid key: secret-live-1-key", { status: 403 }),
    ) as unknown as typeof fetch;
    const live1Runner = createOpenDiveVisionPlugin({ fetch: failingFetch }).createLiveRunner!({
      config: VisionStreamSettingsSchema.parse({ mode: "live" }),
    });
    await expect(
      live1Runner.run({
        runId: createId("run"),
        conversationId: createId("conversation"),
        sessionId: createId("conversation"),
        systemPrompt: "You are DuoFlow.",
        userText: "Hello",
        tools: SAMPLE_TOOLS,
        profile: { ...duplexProfile, model: "gemini-live-1", apiKey: "secret-live-1-key" },
        target: SAMPLE_TARGET,
        dispatcher: { dispatch: vi.fn(async () => ({ ok: true })) },
        frameSource: createStubFrameSource(),
        checkpoint: async () => undefined,
        signal: new AbortController().signal,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof Error &&
        "fallbackToRest" in err &&
        !err.message.includes("secret-live-1-key")
      );
    });
  });

  it("mounts decoupled Duplex Video Stream Sidecar tools for non-Gemini primary models without hijacking main LLM", async () => {
    const httpCalls: { url: string; apiKey: string | null }[] = [];
    const mockFetch = vi.fn(async (inputUrl: RequestInfo | URL, init?: RequestInit) => {
      const url = String(inputUrl);
      const headers = new Headers(init?.headers);
      httpCalls.push({ url, apiKey: headers.get("x-goog-api-key") });
      if (url.endsWith("/interactions")) {
        return new Response(
          JSON.stringify({ id: "int_sidecar_001", model: "gemini-live-1", status: "idle" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/interactions/int_sidecar_001/auth_tokens")) {
        return new Response(JSON.stringify({ auth_token: "auth_tokens/sidecar_ephem_777" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const sentInputs: Record<string, unknown>[] = [];
    const createMockSocket: LiveWebSocketFactory = () => {
      const ws: LiveWebSocketLike = {
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send(data: string) {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          sentInputs.push(parsed);
          if (parsed.event_type === "interaction.connect") {
            queueMicrotask(() =>
              ws.onmessage?.({
                data: JSON.stringify({
                  event_type: "interaction.connected",
                  interaction_id: "int_sidecar_001",
                }),
              }),
            );
          } else if (parsed.event_type === "input") {
            const content = (parsed.content ?? []) as Array<{ type: string; text?: string }>;
            const promptText = content.find((c) => c.type === "text")?.text ?? "";
            const isLocate = promptText.includes("0..1000 coordinate grid");
            const replyText = isLocate
              ? '{"found": true, "x": 500, "y": 500, "confidence": 0.94, "reason": "Center Play button"}'
              : "A blue canvas chart shows Q4 revenue at $4.2M.";
            queueMicrotask(() => {
              ws.onmessage?.({
                data: JSON.stringify({
                  event_type: "output.transcript.delta",
                  transcript_id: "tr_sc",
                  source: "model",
                  transcription_type: "final",
                  text: replyText,
                }),
              });
              ws.onmessage?.({
                data: JSON.stringify({
                  event_type: "interaction.status_update",
                  status: "idle",
                  usage: { total_tokens: 88 },
                }),
              });
            });
          }
        },
        close() {
          // noop
        },
      };
      queueMicrotask(() => ws.onopen?.({}));
      return ws;
    };

    const fakeEncode = async () => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const blob = new Blob([bytes], { type: "image/jpeg" });
      if (typeof blob.arrayBuffer !== "function") {
        Object.defineProperty(blob, "arrayBuffer", { value: async () => bytes.buffer });
      }
      return blob;
    };
    const fakeDecode = async (frame: MaskedVisionFrame) => ({
      width: frame.viewportWidth,
      height: frame.viewportHeight,
      rgba: new Uint8ClampedArray(frame.viewportWidth * frame.viewportHeight * 4),
    });

    const plugin = createOpenDiveVisionPlugin({
      fetch: mockFetch,
      createWebSocket: createMockSocket,
      encode: fakeEncode,
      decodeFrameToPixels: fakeDecode,
    });
    const registry = createVisionPluginRegistry();
    registry.register(plugin);

    // Primary chat model is Anthropic Claude, NOT Gemini!
    const claudeProfile = ProviderProfileSchema.parse({
      id: "prof_claude_main",
      name: "Claude Main",
      kind: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
      apiKey: "sk-ant-primary",
    });

    const session = await createVisionStreamRunSession("run_sidecar_1", {
      registry,
      loadSettings: async () => ({
        mode: "live",
        provider: "opendive",
        duplexModel: {
          source: "standalone",
          apiKey: "gem-standalone-sidecar-key",
          baseUrl: "",
          model: "gemini-live-1",
        },
      }),
      createFrameSource: () => createStubFrameSource(),
    });
    expect(session).toBeDefined();
    expect(session!.getSidecarTools().map((t) => t.name)).toEqual([
      "opendive_observe_screen",
      "opendive_locate_visual_target",
    ]);
    expect(session!.getPromptSection(true)).toContain("双工视频流视觉侧车已就绪");

    // Non-invasive guarantee: Claude primary model is NEVER hijacked by Lane-2 Gemini Live!
    const liveResult = await session!.tryLiveRun({
      runId: createId("run"),
      conversationId: createId("conversation"),
      sessionId: createId("conversation"),
      systemPrompt: "You are DuoFlow.",
      userText: "Inspect the chart",
      tools: SAMPLE_TOOLS,
      profile: claudeProfile,
      target: SAMPLE_TARGET,
      dispatcher: { dispatch: vi.fn(async () => ({ ok: true })) },
      checkpoint: async () => undefined,
      signal: new AbortController().signal,
    });
    expect(liveResult).toBeNull();
    // Sidecar is lazy: zero network calls until a sidecar tool is actually invoked.
    expect(httpCalls).toHaveLength(0);

    // Execute opendive_observe_screen via sidecar
    const obsCall = {
      id: createId("tool"),
      runId: createId("run"),
      name: "opendive_observe_screen",
      arguments: { question: "What is Q4 revenue on the chart?" },
      capability: session!.getSidecarTools()[0]!.capability,
      definitionDigest: "digest_obs",
      status: "planned" as const,
      idempotencyKey: "idem_obs",
      artifactIds: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const obsRes = await session!.executeSidecarTool(
      obsCall,
      SAMPLE_TARGET,
      new AbortController().signal,
    );
    expect(obsRes?.ok).toBe(true);
    expect(obsRes?.ok && JSON.parse(obsRes.observation ?? "{}")).toMatchObject({
      text: "A blue canvas chart shows Q4 revenue at $4.2M.",
      frameAttached: true,
      model: "gemini-live-1",
    });
    expect(httpCalls[0]?.apiKey).toBe("gem-standalone-sidecar-key");

    // Execute opendive_locate_visual_target via sidecar (returns mapped viewport coordinates)
    const locCall = {
      ...obsCall,
      id: createId("tool"),
      name: "opendive_locate_visual_target",
      arguments: { target: "Center Play button" },
      idempotencyKey: "idem_loc",
    };
    const locRes = await session!.executeSidecarTool(
      locCall,
      SAMPLE_TARGET,
      new AbortController().signal,
    );
    expect(locRes?.ok).toBe(true);
    expect(locRes?.ok && JSON.parse(locRes.observation ?? "{}")).toMatchObject({
      found: true,
      point: { x: 640, y: 360, nx: 0.5, ny: 0.5 },
      confidence: 0.94,
    });

    await session!.dispose();
  });

  it("prefers Duplex Video Stream Model profile credentials in live-runner and supports AgentWorkflow sidecar execution", async () => {
    const usedKeys: (string | null)[] = [];
    const mockFetch = vi.fn(async (inputUrl: RequestInfo | URL, init?: RequestInit) => {
      const url = String(inputUrl);
      const headers = new Headers(init?.headers);
      usedKeys.push(headers.get("x-goog-api-key"));
      if (url.endsWith("/interactions")) {
        return new Response(
          JSON.stringify({ id: "int_prof_001", model: "gemini-live-1", status: "idle" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/interactions/int_prof_001/auth_tokens")) {
        return new Response(JSON.stringify({ auth_token: "auth_tokens/prof_ephem_1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const createMockSocket: LiveWebSocketFactory = () => {
      const ws: LiveWebSocketLike = {
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send(data: string) {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          if (parsed.event_type === "interaction.connect") {
            queueMicrotask(() =>
              ws.onmessage?.({
                data: JSON.stringify({
                  event_type: "interaction.connected",
                  interaction_id: "int_prof_001",
                }),
              }),
            );
          } else if (parsed.event_type === "input") {
            queueMicrotask(() => {
              ws.onmessage?.({
                data: JSON.stringify({
                  event_type: "output.transcript.delta",
                  transcript_id: "tr_p",
                  source: "model",
                  transcription_type: "final",
                  text: "Sidecar observed a green banner.",
                }),
              });
              ws.onmessage?.({
                data: JSON.stringify({ event_type: "interaction.status_update", status: "idle" }),
              });
            });
          }
        },
        close() {
          // noop
        },
      };
      queueMicrotask(() => ws.onopen?.({}));
      return ws;
    };

    const geminiSavedProfile = ProviderProfileSchema.parse({
      id: "prof_saved_gemini",
      name: "My Gemini",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "gem-reused-profile-key",
    });

    const openaiMainProfile = ProviderProfileSchema.parse({
      id: "prof_openai_main",
      name: "GPT Main",
      kind: "openai-compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5",
      apiKey: "sk-openai-main",
    });

    const fakeEncode = async () => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const blob = new Blob([bytes], { type: "image/jpeg" });
      if (typeof blob.arrayBuffer !== "function") {
        Object.defineProperty(blob, "arrayBuffer", { value: async () => bytes.buffer });
      }
      return blob;
    };
    const fakeDecode = async (frame: MaskedVisionFrame) => ({
      width: frame.viewportWidth,
      height: frame.viewportHeight,
      rgba: new Uint8ClampedArray(frame.viewportWidth * frame.viewportHeight * 4),
    });

    const plugin = createOpenDiveVisionPlugin({
      fetch: mockFetch,
      createWebSocket: createMockSocket,
      encode: fakeEncode,
      decodeFrameToPixels: fakeDecode,
    });
    const registry = createVisionPluginRegistry();
    registry.register(plugin);

    // Run end-to-end AgentWorkflow with OpenAI primary model invoking opendive_observe_screen
    const dbName = `duoflow-sidecar-e2e-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const database = new DuoFlowDatabase(dbName);
    await database.open();
    const supervisor = await AgentSupervisor.open(database);
    let streamTurn = 0;
    let seenToolNames: string[] = [];
    const fakeProvider: ModelProvider = {
      profile: openaiMainProfile,
      stream: async function* (req) {
        streamTurn += 1;
        seenToolNames = req.tools.map((t) => t.name);
        if (streamTurn === 1) {
          yield {
            type: "tool-call" as const,
            id: "tc_sidecar_1",
            name: "opendive_observe_screen",
            arguments: { question: "What color is the banner?" },
          };
          yield { type: "finish" as const, reason: "tool_calls", toolCallsPresent: true };
          return;
        }
        yield { type: "text" as const, delta: "The banner is green." };
        yield { type: "finish" as const, reason: "stop" };
      } as ModelProvider["stream"],
    };

    const workflow = new AgentWorkflow({
      database,
      supervisor,
      loadProviderProfile: async () => openaiMainProfile,
      createProvider: () => fakeProvider,
      tools: SAMPLE_TOOLS,
      dispatchTool: vi.fn(async () => ({
        ok: true as const,
        observation: "host",
        outputTrust: "page" as const,
      })),
      requiresToolApproval: async () => false,
      visionStreamBridge: {
        registry,
        loadSettings: async () => ({
          mode: "hybrid",
          provider: "opendive",
          duplexModel: {
            source: "profile",
            profileId: "prof_saved_gemini",
            apiKey: "",
            baseUrl: "",
            model: "gemini-live-1",
          },
        }),
        loadProviderProfiles: async () => [openaiMainProfile, geminiSavedProfile],
        createFrameSource: () => createStubFrameSource(),
      },
    });

    try {
      const started = await workflow.start({
        prompt: "What color is the banner on screen?",
        target: {
          tabId: SAMPLE_TARGET.tabId,
          frameId: 0,
          documentId: SAMPLE_TARGET.documentId,
          url: SAMPLE_TARGET.url,
        },
      });
      await workflow.waitForIdle(started.run.id);

      const snapshot = await workflow.getSnapshot(started.run.id);
      expect(snapshot?.run.status).toBe("completed");
      expect(seenToolNames).toContain("opendive_observe_screen");
      expect(seenToolNames).toContain("opendive_locate_visual_target");
      expect(usedKeys).toContain("gem-reused-profile-key");
      expect(snapshot?.messages.at(-1)?.content).toBe("The banner is green.");
    } finally {
      await database.delete();
    }
  });
});
