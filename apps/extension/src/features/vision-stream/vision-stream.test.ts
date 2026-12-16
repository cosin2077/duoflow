import type {
  AgentCheckpoint,
  AgentToolDispatcher,
  MaskedVisionFrame,
  ModelMessage,
  VisionFrameSource,
} from "@duoflow/agent-core";
import {
  createId,
  ProviderProfileSchema,
  type ToolDefinition,
  VisionStreamSettingsSchema,
} from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  createHostVisionFrameSource,
  createOpenDiveFastLanePlanner,
  createOpenDiveObservationAdvisor,
  createOpenDiveVisionPlugin,
  createVisionPluginRegistry,
  createVisionStreamRunSession,
  decideOpenDiveObservation,
  HYBRID_VISION_PROMPT_SECTION,
  openDiveVisionPlugin,
} from "./index";
import type { LiveWebSocketLike } from "./adapters/opendive/live-runner";
import { applyPixelMasks, computeChromaticGridDiff } from "./offscreen-hub";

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
    name: "scroll_page",
    description: "Scroll the page",
    parameters: {
      type: "object",
      properties: { direction: { type: "string", enum: ["up", "down"] } },
    },
    capability: {
      effect: "read",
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
        mediaType: "image/jpeg",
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

describe("Vision Stream Plugin & OpenDive Adapter", () => {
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

    // Inside masked box (x=3, y=3) must be pure black opaque (0,0,0,255)
    const maskedOff = (3 * width + 3) * 4;
    expect([rgba[maskedOff], rgba[maskedOff + 1], rgba[maskedOff + 2], rgba[maskedOff + 3]]).toEqual(
      [0, 0, 0, 255],
    );
    // Outside masked box (x=0, y=0) stays untouched white
    expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([255, 255, 255, 255]);
  });

  it("suppresses identical frames and detects real visual changes via chromatic grid diff", () => {
    const state = { frameId: 0, width: 0, height: 0, gridCols: 16, gridRows: 16, prevGrid: null };
    const frameA = new Uint8ClampedArray(32 * 32 * 4).fill(200);
    const first = computeChromaticGridDiff(frameA, 32, 32, state);
    expect(first.changedAreaRatio).toBe(1);
    expect(first.salient).toBe(true);

    const same = computeChromaticGridDiff(new Uint8ClampedArray(frameA), 32, 32, state);
    expect(same.changedAreaRatio).toBe(0);
    expect(same.salient).toBe(false);

    // Paint a large region (> 6 grid cells) with a different color
    const frameB = new Uint8ClampedArray(frameA);
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const off = (y * 32 + x) * 4;
        frameB[off] = 20;
        frameB[off + 1] = 20;
        frameB[off + 2] = 20;
      }
    }
    const diff = computeChromaticGridDiff(frameB, 32, 32, state);
    expect(diff.changedAreaRatio).toBeGreaterThan(0.2);
    expect(diff.salient).toBe(true);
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
    let docCurrent = true;
    const querySensitiveMasks = vi.fn(async () => null as null | {
      viewportWidth: number;
      viewportHeight: number;
      masks: [];
    });

    const source = createHostVisionFrameSource("stream_fail_closed", {
      offscreenCoordinator: { acquire: async () => release },
      sendOffscreenMessage,
      querySensitiveMasks,
      captureTabImage: vi.fn(async () => ({ dataUrl: "data:image/jpeg;base64,RAW" })),
      isDocumentCurrent: () => docCurrent,
    });

    const ac = new AbortController();
    // 1. Mask query fails -> returns null without ever sending raw pixels to offscreen
    expect(
      await source.captureOnce({ tabId: 10, documentId: "doc_1", signal: ac.signal }),
    ).toBeNull();
    expect(sendOffscreenMessage).not.toHaveBeenCalled();

    // 2. Mask query succeeds -> frame is masked & processed and offscreen lease released
    querySensitiveMasks.mockResolvedValueOnce({ viewportWidth: 1280, viewportHeight: 720, masks: [] });
    const frame = await source.captureOnce({ tabId: 10, documentId: "doc_1", signal: ac.signal });
    expect(frame?.dataBase64).toBe("MASKED");
    expect(release).toHaveBeenCalledTimes(1);

    // 3. Document drifted -> returns null immediately
    docCurrent = false;
    querySensitiveMasks.mockResolvedValueOnce({ viewportWidth: 1280, viewportHeight: 720, masks: [] });
    expect(
      await source.captureOnce({ tabId: 10, documentId: "doc_1", signal: ac.signal }),
    ).toBeNull();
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

    // Turn 1: structured DOM -> 0 captureOnce calls, messages untouched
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

    // Turn 2: repeated identical DOM signature triggers stall escalation -> attaches 1 ephemeral frame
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

  it("routes Lane-0 fast-lane actions strictly through host Dispatcher and rejects multi-step prompts", async () => {
    const frameSource = createStubFrameSource();
    const planner = createOpenDiveFastLanePlanner({ frameSource });

    // Multi-step prompt must return null (fall back to full LLM runAgent)
    expect(
      await planner.tryPlan({
        userText: "Click Settings and then enable Dark Mode",
        target: SAMPLE_TARGET,
        elements: [{ idx: 3, role: "button", label: "Settings", enabled: true }],
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    ).toBeNull();

    // Single unambiguous target matches cleanly and emits standard click_element args
    const plan = await planner.tryPlan({
      userText: "Click 24-Hour checkbox",
      target: SAMPLE_TARGET,
      elements: [
        { idx: 1, role: "button", label: "Cancel", enabled: true },
        { idx: 7, role: "checkbox", label: "24-Hour", enabled: true },
      ],
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(plan?.toolName).toBe("click_element");
    expect(plan?.arguments).toEqual({ idx: 7 });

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

  it("executes Lane-2 Gemini Live session over injected WebSocket with standard Dispatcher & Checkpoints", async () => {
    const sentPayloads: Record<string, unknown>[] = [];
    let socketRef: LiveWebSocketLike | undefined;

    const fakePlugin = createOpenDiveVisionPlugin({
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
            if ("setup" in parsed) {
              queueMicrotask(() => ws.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) }));
            } else if ("clientContent" in parsed) {
              queueMicrotask(() =>
                ws.onmessage?.({
                  data: JSON.stringify({
                    toolCall: {
                      functionCalls: [{ id: "call_live_1", name: "scroll_page", args: { direction: "down" } }],
                    },
                    serverContent: { turnComplete: true },
                  }),
                }),
              );
            } else if ("toolResponse" in parsed) {
              queueMicrotask(() =>
                ws.onmessage?.({
                  data: JSON.stringify({
                    serverContent: {
                      modelTurn: { parts: [{ text: "已滚动并确认页面更新。" }] },
                      turnComplete: true,
                    },
                    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 18, totalTokenCount: 138 },
                  }),
                }),
              );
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
      model: "gemini-2.5-flash",
      apiKey: "test-key",
    });
    expect(runner.supports(geminiProfile)).toBe(true);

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
    expect(result.status).toBe("completed");
    expect(result.toolCalls).toBe(1);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1);
    expect(checkpoints.some((c) => c.type === "tool-result")).toBe(true);
    expect(sentPayloads.some((p) => "setup" in p)).toBe(true);
    expect(sentPayloads.some((p) => "toolResponse" in p)).toBe(true);
  });
});
