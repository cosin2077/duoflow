import type {
  ModelMessage,
  ObservationAdvisor,
  PageSurfaceMetrics,
  VisionEnrichContext,
  VisionFrameSource,
  VisionToolObservation,
} from "@duoflow/agent-core";
import type { VisionStreamSettings } from "@duoflow/contracts";
import {
  decideObservation,
  type ObservationDecision,
  type ObservationInput,
} from "@opendive/stream/hybrid";

export type OpenDiveObservationDecision = ObservationDecision;

/**
 * Thin wrapper around `@opendive/stream/hybrid`'s `decideObservation`, enforcing
 * `allowCrop: false` so DuoFlow's `click_at(space="normalized")` stays 1:1 aligned.
 */
export function decideOpenDiveObservation(
  input: Omit<ObservationInput, "allowCrop">,
): OpenDiveObservationDecision {
  return decideObservation({
    ...input,
    allowCrop: false,
  });
}

export const HYBRID_VISION_PROMPT_SECTION = [
  "自动混合视觉观测已启用：当你操作画布/地图或页面操作出现停滞时，系统会在工具观测之后自动为你附带最新全视口图像（坐标系与 `click_at(space=\"normalized\")` 1:1 一致，敏感区域已自动遮罩）。",
  "如果当前轮消息中已经附带了最新视口图像，请直接基于该图像与 DOM 快照采取行动，不要重复调用 `take_screenshot`；仅当未附图且确实需要独立核验视觉细节时再调用 `take_screenshot`。",
].join("\n");

export const LIVE_VISION_PROMPT_SECTION = [
  "实时视觉流模式已启用：你正在持续接收当前标签页的实时视频帧（含敏感区域自动遮罩）。",
  "请直接结合实时画面与 DOM 编号执行操作，无需手动调用 `take_screenshot` 轮询画面；页面产生变化后等待画面稳定再确认完成。",
].join("\n");

function appendEphemeralFrame(
  messages: ModelMessage[],
  frame: {
    mediaType: "image/jpeg" | "image/png";
    dataBase64: string;
    viewportWidth: number;
    viewportHeight: number;
    changedAreaRatio: number;
  },
  decision: OpenDiveObservationDecision,
): ModelMessage[] {
  const note = `[OpenDive 瞬态视口帧 · ${frame.viewportWidth}x${frame.viewportHeight} · mode=${decision.mode} (${decision.reason}) · diff=${(frame.changedAreaRatio * 100).toFixed(2)}% · 仅当前轮可见，无需重复 take_screenshot]`;
  const frameParts = [
    { type: "text" as const, text: note },
    { type: "image" as const, mediaType: frame.mediaType, data: frame.dataBase64 },
  ];

  return [
    ...messages,
    {
      role: "user",
      content: frameParts,
    },
  ];
}

export function createOpenDiveObservationAdvisor(deps: {
  frameSource: VisionFrameSource;
  config: VisionStreamSettings;
}): ObservationAdvisor {
  let turnIndex = 0;
  let lastSurfaceMetrics: PageSurfaceMetrics | undefined;
  let lastDomSignature: string | undefined;
  let domChanged = true;
  let repeatedSnapshotCount = 0;
  let lastToolWasCoordinateAction = false;
  let sawSnapshotThisRun = false;
  let sawSnapshotSinceLastAttach = false;
  let framesAttached = 0;
  let lastDecision: OpenDiveObservationDecision | undefined;
  let disposed = false;

  return {
    id: "opendive-hybrid-advisor",

    getPromptSection({ mode, hasPageTarget }) {
      if (!hasPageTarget) return undefined;
      return mode === "live" ? LIVE_VISION_PROMPT_SECTION : HYBRID_VISION_PROMPT_SECTION;
    },

    observeToolResult(event: VisionToolObservation) {
      if (event.toolName === "page_snapshot") {
        sawSnapshotThisRun = true;
        sawSnapshotSinceLastAttach = true;
      }
      if (event.isCoordinateAction !== undefined) {
        lastToolWasCoordinateAction = event.isCoordinateAction;
      } else {
        lastToolWasCoordinateAction =
          event.toolName === "click_at" || event.toolName === "drag_path";
      }

      if (event.surfaceMetrics) {
        const nextSig = event.surfaceMetrics.domSignature;
        if (lastDomSignature !== undefined) {
          if (nextSig === lastDomSignature) {
            domChanged = false;
            repeatedSnapshotCount += 1;
          } else {
            domChanged = true;
            repeatedSnapshotCount = 0;
          }
        }
        lastDomSignature = nextSig;
        lastSurfaceMetrics = event.surfaceMetrics;
      } else if (event.domChanged !== undefined) {
        domChanged = event.domChanged;
        if (domChanged) repeatedSnapshotCount = 0;
      } else if (event.toolName !== "page_snapshot" && event.ok) {
        // A non-snapshot action succeeded (e.g. click_element / input_text): clear prior
        // snapshot stall state so the next turn does not falsely re-trigger stall-escalation.
        domChanged = true;
        repeatedSnapshotCount = 0;
      }
    },

    async enrichMessages(
      messages: ModelMessage[],
      ctx: VisionEnrichContext,
    ): Promise<ModelMessage[]> {
      if (disposed || ctx.estimateOnly || !ctx.target || !ctx.target.documentId) {
        return messages;
      }
      turnIndex += 1;
      const isFirstTurn = turnIndex === 1;
      const wasCoordinateAction = lastToolWasCoordinateAction;
      const stalled =
        !isFirstTurn &&
        ((sawSnapshotThisRun && !domChanged && repeatedSnapshotCount >= 1) || wasCoordinateAction);
      // Consume one-shot coordinate-action confirmation flag so subsequent DOM turns don't stick.
      lastToolWasCoordinateAction = false;

      const preDecision = decideOpenDiveObservation({
        instruction: ctx.userInstruction,
        ...(lastSurfaceMetrics
          ? {
              domCoverage: lastSurfaceMetrics.domCoverage,
              hasCanvas: lastSurfaceMetrics.hasCanvas,
            }
          : {}),
        domChanged,
        stalled,
      });

      // Zero-cost fast path: structured DOM tasks with changing DOM trigger 0 frame captures.
      if (preDecision.mode === "dom-only" && domChanged) {
        lastDecision = preDecision;
        return messages;
      }

      // Throttle visual-priority / visual-intent re-captures after the initial frame:
      // only capture again on snapshot, coordinate action, stall, or static DOM discrepancy
      // (avoids attaching 10/10 frames across routine input_text / press_key / click_element steps).
      if (
        framesAttached > 0 &&
        !stalled &&
        !wasCoordinateAction &&
        !sawSnapshotSinceLastAttach &&
        domChanged
      ) {
        lastDecision = { mode: "dom-only", reason: "visual-cadence-throttled" };
        return messages;
      }

      const frame = await deps.frameSource.captureOnce({
        tabId: ctx.target.tabId,
        documentId: ctx.target.documentId,
        jpegQuality: deps.config.jpegQuality,
        signal: ctx.signal,
      });
      if (!frame || ctx.signal.aborted) {
        lastDecision = preDecision;
        return messages;
      }

      // Skip redundant identical frames when the persistent OpenDive diff baseline reports 0% change.
      if (
        framesAttached > 0 &&
        !stalled &&
        !wasCoordinateAction &&
        frame.changedAreaRatio === 0
      ) {
        lastDecision = { mode: "dom-only", reason: "frame-unchanged-suppressed" };
        return messages;
      }

      const finalDecision = decideOpenDiveObservation({
        instruction: ctx.userInstruction,
        ...(lastSurfaceMetrics
          ? {
              domCoverage: lastSurfaceMetrics.domCoverage,
              hasCanvas: lastSurfaceMetrics.hasCanvas,
            }
          : {}),
        pixelDiffRatio: frame.changedAreaRatio,
        domChanged,
        stalled,
      });
      lastDecision = finalDecision;

      if (finalDecision.mode === "dom-only") {
        return messages;
      }

      framesAttached += 1;
      sawSnapshotSinceLastAttach = false;
      return appendEphemeralFrame(messages, frame, finalDecision);
    },

    getSummary() {
      return {
        framesAttached,
        ...(lastDecision ? { lastMode: lastDecision.mode, lastReason: lastDecision.reason } : {}),
      };
    },

    async dispose() {
      if (disposed) return;
      disposed = true;
      deps.frameSource.invalidate("advisor-disposed");
    },
  };
}
