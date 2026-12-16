import type {
  ModelMessage,
  ObservationAdvisor,
  PageSurfaceMetrics,
  VisionEnrichContext,
  VisionFrameSource,
  VisionToolObservation,
} from "@duoflow/agent-core";
import type { VisionStreamSettings } from "@duoflow/contracts";

export type OpenDiveObservationMode = "dom-only" | "dom+full" | "visual-priority";

export interface OpenDiveObservationDecision {
  mode: OpenDiveObservationMode;
  reason: string;
}

const CANVAS_INTERIOR_RE =
  /\b(draw\s+(?:a|an|the)|sketch|paint|drag\s+(?:from|on|across)|pan\s+(?:the\s+)?map|zoom\s+(?:in|out|into|map)|river|bridge|landmark|on\s+the\s+(?:canvas|map)|inside\s+the\s+canvas|center\s+(?:area\s+)?of\s+the\s+canvas|curve|trend|legend)\b|(?:画一个|绘制|拖拽|在画布上|在地图上|点击地图上的|曲线|趋势图)/i;

const VISUAL_INTENT_RE =
  /\b(red|green|blue|yellow|orange|purple|pink|black|white|gray|grey|color|colour|icon|image|photo|picture|graph|plot|ellipse|circle|rectangle|square|triangle|arrow|badge|dot|logo|avatar|left of|right of|above|below|next to|top[- ]?right|top[- ]?left|bottom[- ]?right|bottom[- ]?left|visual|screenshot|highlight|highlighted|look at|looks like)\b|(?:红色?|绿色?|蓝色?|黄色?|橙色?|紫色?|颜色|图标|图片|图表|地图|画布|椭圆|圆形?|矩形|方块|告警|徽章|红点|左边|右边|左侧|右侧|上方|下方|左上|右上|左下|右下|旁边|视觉|截图)/i;

const HEX_COLOR_RE = /#[0-9a-f]{3,6}\b/i;

/**
 * OpenDive v2 cross-modal visual-necessity router (`decideObservation` semantics,
 * with `allowCrop: false` enforced so DuoFlow `click_at(space="normalized")` stays 1:1 aligned).
 */
export function decideOpenDiveObservation(input: {
  instruction: string;
  domCoverage?: number;
  hasCanvas?: boolean;
  pixelDiffRatio?: number;
  domChanged?: boolean;
  stalled?: boolean;
}): OpenDiveObservationDecision {
  const {
    instruction,
    domCoverage = 1.0,
    hasCanvas = false,
    pixelDiffRatio = 0,
    domChanged = true,
    stalled = false,
  } = input;

  if (stalled) {
    return { mode: "dom+full", reason: "stall-escalation" };
  }
  if (domCoverage < 0.5) {
    return { mode: "visual-priority", reason: hasCanvas ? "canvas-surface" : "low-dom-coverage" };
  }
  if (hasCanvas) {
    if (input.domCoverage === undefined || domCoverage < 0.85 || CANVAS_INTERIOR_RE.test(instruction)) {
      return { mode: "visual-priority", reason: "canvas-interior" };
    }
  }
  if (pixelDiffRatio >= 0.0005 && domChanged === false) {
    return { mode: "dom+full", reason: "cross-modal-diff" };
  }
  if (CANVAS_INTERIOR_RE.test(instruction)) {
    return { mode: "visual-priority", reason: "canvas-interior-intent" };
  }
  if (VISUAL_INTENT_RE.test(instruction)) {
    const hexControlsOnly =
      domCoverage >= 0.92 && HEX_COLOR_RE.test(instruction) && !CANVAS_INTERIOR_RE.test(instruction);
    if (!hexControlsOnly) {
      return { mode: "dom+full", reason: "visual-intent" };
    }
  }
  return { mode: "dom-only", reason: "structured-dom-sufficient" };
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

  // Attach cleanly as a transient trailing user observation without mutating persisted canonical history.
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
      const stalled =
        !isFirstTurn &&
        ((sawSnapshotThisRun && !domChanged && repeatedSnapshotCount >= 1) ||
          lastToolWasCoordinateAction);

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

      // Zero-cost fast path: pure structured DOM tasks with changing DOM trigger 0 frame captures.
      if (preDecision.mode === "dom-only" && domChanged) {
        lastDecision = preDecision;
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
