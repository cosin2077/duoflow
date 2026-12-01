import type { ModelProvider, ModelRequest } from "@duoflow/agent-core";
import { ProviderProfileSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { runDemonstrationAnalyzerSubAgent } from "./analyzer-subagent";
import {
  compressPointerTrace,
  formatIncrementalDomSet,
  selectSmartKeyframes,
} from "./frame-planner";
import { createMemoryRecordingStore } from "./opfs-store";
import type { DomSetSnapshot, PointerTraceEvent, SkillRecordingSession } from "./types";

const testProfile = ProviderProfileSchema.parse({
  id: "provider-test",
  name: "Test VLM",
  kind: "openai-compatible",
  baseUrl: "https://api.example.test/v1",
  model: "vision-model",
  apiKey: "test-key",
});

function sampleTrace(): PointerTraceEvent[] {
  return [
    { t: 100, kind: "move", x: 0.1, y: 0.2 },
    { t: 250, kind: "move", x: 0.35, y: 0.28, elementId: 12 },
    { t: 700, kind: "hover", x: 0.35, y: 0.28, elementId: 12, dwellMs: 450, label: "导出菜单" },
    { t: 1_100, kind: "click", x: 0.38, y: 0.42, button: 0, elementId: 24, label: "导出 CSV" },
    { t: 2_300, kind: "right_click", x: 0.6, y: 0.5, button: 2, elementId: 30, label: "结果行" },
    { t: 3_100, kind: "dblclick", x: 0.62, y: 0.52, button: 0, elementId: 31, label: "详情" },
    {
      t: 4_000,
      kind: "drag_end",
      fromX: 0.2,
      fromY: 0.7,
      x: 0.75,
      y: 0.7,
      button: 0,
      elementId: 40,
    },
  ];
}

function sampleDomSnapshots(): DomSetSnapshot[] {
  return [
    {
      t: 0,
      url: "https://app.example.test/reports",
      title: "报表中心",
      viewport: { width: 1280, height: 720 },
      elements: [
        {
          id: 12,
          tag: "button",
          category: "button",
          name: "导出菜单",
          selector: '[data-testid="export-menu"]',
          rect: { x: 0.3, y: 0.24, w: 0.1, h: 0.06 },
        },
        {
          id: 99,
          tag: "input",
          category: "input",
          type: "password",
          rect: { x: 0.1, y: 0.8, w: 0.2, h: 0.05 },
          sensitive: true,
        },
      ],
    },
    {
      t: 720,
      url: "https://app.example.test/reports",
      title: "报表中心",
      viewport: { width: 1280, height: 720 },
      elements: [
        {
          id: 12,
          tag: "button",
          category: "button",
          name: "导出菜单",
          selector: '[data-testid="export-menu"]',
          rect: { x: 0.3, y: 0.24, w: 0.1, h: 0.06 },
          focused: true,
        },
        {
          id: 24,
          tag: "div",
          role: "menuitem",
          category: "menu",
          name: "导出 CSV",
          selector: '[role="menuitem"]',
          rect: { x: 0.32, y: 0.38, w: 0.12, h: 0.06 },
        },
      ],
    },
  ];
}

function makeSession(): SkillRecordingSession {
  return {
    schemaVersion: 4,
    id: "skill_demo_v4",
    goal: "悬停导出菜单并下载 CSV",
    conversationId: "conv-main",
    origin: "https://app.example.test",
    pageUrl: "https://app.example.test/reports",
    tabId: 7,
    trackedTabIds: [7],
    status: "stopped",
    startedAt: 10_000,
    updatedAt: 14_500,
    stoppedAt: 14_500,
    incomplete: false,
    droppedSteps: 0,
    warnings: [],
    steps: [
      {
        id: "step-1",
        action: "click",
        instruction: "点击“导出 CSV”",
        at: 11_100,
      },
    ],
    videoActive: false,
    videoMode: "tab_capture",
    telemetryStats: { pointerEvents: 7, domSnapshots: 2 },
  };
}

describe("Dual-track visual recording planner, OPFS store & isolated Analyzer Sub-Agent", () => {
  it("plans action-anchored keyframes within budget, formats incremental DOM diffs, and compresses pointer traces", () => {
    const trace = sampleTrace();
    const domSnapshots = sampleDomSnapshots();

    const plan = selectSmartKeyframes({
      trace,
      domSnapshots,
      steps: makeSession().steps,
      startedAt: 10_000,
      durationMs: 4_500,
      minFrames: 4,
      maxFrames: 10,
    });

    expect(plan.frames.length).toBeGreaterThanOrEqual(4);
    expect(plan.frames.length).toBeLessThanOrEqual(10);
    // Chronological ordering preserved
    for (let i = 1; i < plan.frames.length; i += 1) {
      expect(plan.frames[i]!.timestampMs).toBeGreaterThan(plan.frames[i - 1]!.timestampMs);
    }

    const seen = new Map<number, string>();
    const firstDom = formatIncrementalDomSet(0, domSnapshots[0], seen);
    expect(firstDom).toContain('[12] button "导出菜单"');
    expect(firstDom).toContain("[99] <input> [SENSITIVE REDACTED]");

    const secondDom = formatIncrementalDomSet(1, domSnapshots[1], seen, 24);
    expect(secondDom).toContain('[24] menuitem "导出 CSV"');

    const traceText = compressPointerTrace(trace);
    expect(traceText).toContain("HOVER [12]");
    expect(traceText).toContain("dwell=450ms");
    expect(traceText).toContain("RIGHT_CLICK [30]");
    expect(traceText).toContain("DBLCLICK [31]");
    expect(traceText).toContain("DRAG from (20%,70%) -> @(75%,70%) [40]");
  });

  it("persists bundle data in OPFS store and prunes old recordings", async () => {
    const store = createMemoryRecordingStore();
    await store.appendPointerTrace("rec_1", sampleTrace());
    await store.appendDomSnapshot("rec_1", sampleDomSnapshots()[0]!);
    await store.writeSegment("rec_1", "seg-00.webm", new Blob(["abc"], { type: "video/webm" }));
    await store.writeManifest("rec_1", {
      schemaVersion: 4,
      recordingId: "rec_1",
      conversationId: "conv-1",
      origin: "https://app.example.test",
      pageUrl: "https://app.example.test/reports",
      goal: "test",
      startedAt: 1,
      durationMs: 1000,
      videoMode: "tab_capture",
      segments: [],
      fallbackFrames: [],
      pointerEventCount: 7,
      domSnapshotCount: 1,
    });

    expect((await store.readPointerTrace("rec_1")).length).toBe(7);
    expect((await store.readDomSnapshots("rec_1")).length).toBe(1);
    expect((await store.readSegment("rec_1", "seg-00.webm"))?.size).toBe(3);

    await store.writeManifest("rec_2", {
      schemaVersion: 4,
      recordingId: "rec_2",
      conversationId: "conv-1",
      origin: "https://app.example.test",
      pageUrl: "https://app.example.test",
      goal: "newer",
      startedAt: 2,
      durationMs: 500,
      videoMode: "tab_capture",
      segments: [],
      fallbackFrames: [],
      pointerEventCount: 0,
      domSnapshotCount: 0,
    });
    await store.pruneOldRecordings(1);
    expect(await store.readManifest("rec_1")).toBeNull();
    expect(await store.readManifest("rec_2")).not.toBeNull();
  });

  it("runs isolated Demonstration Analyzer Sub-Agent with SoM images + 100ms zoom tool and returns clean text blueprint", async () => {
    const store = createMemoryRecordingStore();
    const session = makeSession();
    await store.appendPointerTrace(session.id, sampleTrace());
    for (const snap of sampleDomSnapshots()) {
      await store.appendDomSnapshot(session.id, snap);
    }

    const extractFrames = vi.fn(async (input) =>
      input.requests.map((req: { timestampMs: number; overlay: { frameLabel: string } }) => ({
        frameLabel: req.overlay.frameLabel,
        timestampMs: req.timestampMs,
        dataUrl: "data:image/jpeg;base64,ZmFrZUVuY29kZWRKcGVn",
        width: 1280,
        height: 720,
      })),
    );

    const observedRequests: ModelRequest[] = [];
    let callIdx = 0;
    const fakeProvider: ModelProvider = {
      profile: testProfile,
      async *stream(request) {
        observedRequests.push(request);
        callIdx += 1;
        if (callIdx === 1) {
          // Turn 1: Sub-agent invokes 100ms zoom-in tool on hover->click transition
          yield {
            type: "tool-call",
            id: "call_zoom_1",
            name: "inspect_recording_frames",
            arguments: { startMs: 650, endMs: 1_150, intervalMs: 100, layout: "filmstrip" },
          };
          yield { type: "finish", reason: "tool_calls", toolCallsPresent: true };
          return;
        }
        // Turn 2: Sub-agent outputs clean structured blueprint
        yield {
          type: "text",
          delta:
            '## 1. 真实目标与视觉判断标准\n悬停导出菜单触发下拉后点击导出 CSV。\n\n## 2. 去噪后的标准步骤\n1. hover_then_click `[data-testid="export-menu"]` → 点击 `[role="menuitem"]` "导出 CSV" (`t=1.1s`)',
        };
        yield { type: "finish", reason: "stop" };
      },
    };

    const phases: string[] = [];
    const result = await runDemonstrationAnalyzerSubAgent(
      {
        store,
        frameExtractor: { extractFrames },
        loadProvider: async () => testProfile,
        createProvider: () => fakeProvider,
        onProgress: (state) => phases.push(state.phase),
      },
      { session, mode: "skill" },
    );

    expect(result.usedVision).toBe(true);
    expect(result.zoomRounds).toBe(1);
    expect(extractFrames).toHaveBeenCalledTimes(2);
    // Second call used 100ms precision & filmstrip layout
    expect(extractFrames.mock.calls[1]?.[0]).toMatchObject({
      recordingId: session.id,
      layout: "filmstrip",
    });
    // Sub-agent received multimodal image parts on turn 1 AND zoom images on turn 2
    expect(observedRequests).toHaveLength(2);
    const turn1User = observedRequests[0]?.messages.find((m) => m.role === "user");
    expect(Array.isArray(turn1User?.content)).toBe(true);
    expect(
      Array.isArray(turn1User?.content) && turn1User.content.some((part) => part.type === "image"),
    ).toBe(true);
    const turn2LastUser = [...(observedRequests[1]?.messages ?? [])]
      .reverse()
      .find((m) => m.role === "user");
    expect(
      Array.isArray(turn2LastUser?.content) &&
        turn2LastUser.content.some((part) => part.type === "image"),
    ).toBe(true);

    // Main conversation synthesis prompt is clean text — zero raw base64 image bloat!
    expect(result.synthesisPrompt).toContain("结构化演示蓝图");
    expect(result.synthesisPrompt).toContain("导出 CSV");
    expect(result.synthesisPrompt).not.toContain("data:image/");
    expect(result.synthesisPrompt).not.toContain("ZmFrZUVuY29kZWRKcGVn");
    expect(phases).toContain("zooming_in");
    expect(phases).toContain("completed");

    // Blueprint persisted into OPFS bundle
    const savedBlueprint = await store.readBlueprint(session.id);
    expect(savedBlueprint?.usedVision).toBe(true);
    expect(savedBlueprint?.zoomRounds).toBe(1);
  });

  it("gracefully falls back to text-only DOM+trace analysis when provider rejects images", async () => {
    const store = createMemoryRecordingStore();
    const session = makeSession();
    await store.appendPointerTrace(session.id, sampleTrace());
    await store.appendDomSnapshot(session.id, sampleDomSnapshots()[0]!);

    let attempt = 0;
    const fakeProvider: ModelProvider = {
      profile: testProfile,
      async *stream() {
        attempt += 1;
        if (attempt === 1) {
          throw new Error("HTTP 400: This model does not support image_url content");
        }
        yield {
          type: "text",
          delta: "## 1. 真实目标与视觉判断标准\n基于 DOM Set 与轨迹分析导出报表。",
        };
        yield { type: "finish", reason: "stop" };
      },
    };

    const result = await runDemonstrationAnalyzerSubAgent(
      {
        store,
        frameExtractor: {
          extractFrames: async (input) =>
            input.requests.map((req) => ({
              frameLabel: req.overlay.frameLabel,
              timestampMs: req.timestampMs,
              dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
              width: 1280,
              height: 720,
            })),
        },
        loadProvider: async () => testProfile,
        createProvider: () => fakeProvider,
      },
      { session, mode: "continue" },
    );

    expect(attempt).toBe(2);
    expect(result.usedVision).toBe(false);
    expect(result.synthesisPrompt).toContain("AI 学徒接管模式");
    expect(result.synthesisPrompt).toContain("基于 DOM Set 与轨迹分析导出报表");
  });
});
