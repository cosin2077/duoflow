import type { ProviderProfile, ToolDefinition, VisionStreamSettings } from "@duoflow/contracts";
import { ToolDefinitionSchema } from "@duoflow/contracts";
import { GEMINI_LIVE_1_MODEL, GEMINI_LIVE_DUPLEX_1_MODEL } from "@opendive/stream/gemini";
import { resolveDuplexVisionCredentials } from "./adapters/opendive/duplex-config";
import { isLiveInteractionsModel, normalizeGeminiModelId } from "./adapters/opendive/live-runner";

export const REQUEST_LIVE_HANDOFF_TOOL_NAME = "request_live_handoff";

export type LiveHandoffTrigger = "none" | "explicit" | "proactive";
export type LiveHandoffMode = "live" | "duplex";

export type LiveHandoffReason =
  | "live-not-configured"
  | "already-live"
  | "explicit-decline"
  | "declined-in-session"
  | "proactive-budget-exhausted"
  | "explicit-user-request"
  | "explicit-duplex-request"
  | "continuous-monitoring-intent"
  | "dom-stall-visual-recovery"
  | "large-canvas-interactive"
  | "standard-agent-sufficient";

export interface LiveHandoffInput {
  /** Latest user message or current task goal. */
  instruction: string;
  /** True only when the user has configured and enabled a Live API key/model. */
  liveConfigured: boolean;
  /** True when a Live session is already active. */
  alreadyLive?: boolean | undefined;
  /** True if the user already declined a proactive Live suggestion in this conversation. */
  declinedInSession?: boolean | undefined;
  /** Number of proactive suggestions already shown in this conversation (default 0). */
  proactiveSuggestionsShown?: number | undefined;
  /** Maximum proactive suggestions allowed per conversation (default 1). */
  maxProactivePerSession?: number | undefined;
  /** Number of consecutive DOM-only steps that made no progress (default 0). */
  domStallCount?: number | undefined;
  /** Minimum consecutive stalls before proactively suggesting Live (default 2). */
  stallThreshold?: number | undefined;
  /** Estimated fraction of interactive UI covered by DOM/AX (0..1, default 1). */
  domCoverage?: number | undefined;
  /** True when the active page contains a visible <canvas> or WebGL surface. */
  hasCanvas?: boolean | undefined;
  /** Fraction of viewport area covered by visible canvas/map/editor surfaces (0..1, default 0). */
  canvasCoverage?: number | undefined;
  /** Chromatic pixel diff ratio from OpenDive's local differ (0..1, default 0). */
  pixelDiffRatio?: number | undefined;
  /** False when pixels changed while DOM stayed unchanged. */
  domChanged?: boolean | undefined;
  /**
   * Host policy: whether an explicit non-microphone user command ("turn on Live")
   * is allowed to hand off directly without an extra confirmation click (default false).
   * Proactive suggestions and microphone/duplex handoffs ALWAYS require confirmation.
   */
  allowAutoStartOnExplicit?: boolean | undefined;
}

export interface LiveHandoffDecision {
  suggest: boolean;
  trigger: LiveHandoffTrigger;
  recommendedMode: LiveHandoffMode;
  requiresConfirmation: boolean;
  canAutoStart: boolean;
  reason: LiveHandoffReason;
  reasonTextEn: string;
  reasonTextZh: string;
}

export interface LiveHandoffProposalPayload {
  kind: "live_handoff_proposal";
  proposalId: string;
  trigger: "explicit" | "proactive";
  recommendedMode: LiveHandoffMode;
  recommendedModel: string;
  reason: string;
  reasonCode: LiveHandoffReason;
  initialGoal?: string | undefined;
  targetUrl?: string | undefined;
  targetTitle?: string | undefined;
  requiresConfirmation: true;
  createdAt: number;
}

export interface LiveHandoffSessionState {
  declinedInSession: boolean;
  proactiveSuggestionsShown: number;
  domStallCount: number;
  hasCanvas: boolean;
  canvasCoverage: number;
  domCoverage: number;
  domChanged: boolean;
  pixelDiffRatio: number;
}

// Conservative regex heuristics mirrored from @opendive/stream's `shouldSuggestLive`
// so DuoFlow stays 100% isomorphic until upgrading beyond @opendive/stream@0.5.0.
const NEGATED_LIVE_RE =
  /\b(don'?t|do\s+not|never|stop|exit|close|disable|turn\s+off|leave|quit|no)\b[^.!?\n]{0,28}\b(live|duplex|video\s+stream|real[- ]?time\s+vision)\b|(?:不要|不用|别|关闭|退出|停止|取消|关掉)[^，。！？\n]{0,12}(?:live|实时视频|视频流|双工)/iu;

const EXPLICIT_DUPLEX_RE =
  /\b(enable|start|open|switch\s+to|turn\s+on|use)\b[^.!?\n]{0,24}\b(duplex|full[- ]?duplex|live\s+voice|voice\s+live)\b|(?:开启|打开|切到|切换(?:到|为)?|启用|使用)[^，。！？\n]{0,10}(?:全双工|双工语音|duplex|语音\s*live|边看边说)/iu;

const EXPLICIT_LIVE_RE =
  /\b(enable|start|open|switch\s+to|turn\s+on|enter|launch|use)\b[^.!?\n]{0,24}\b(live\s+mode|live\s+vision|live\s+video|live\s+stream|gemini\s+live|video\s+stream\s+mode)\b|(?:开启|打开|切到|切换(?:到|为)?|启用|进入|用)[^，。！？\n]{0,10}(?:live\s*模式|live\s*视频|实时视频流|实时视觉模式|视频流模式|gemini\s*live)/iu;

const CONTINUOUS_MONITOR_RE =
  /\b(watch\s+(?:this|the)\s+(?:screen|page|chart|dashboard|progress)|monitor\s+(?:this|the)\s+(?:screen|page|dashboard|chart|status)\s+(?:in\s+)?real[- ]?time|keep\s+watching\s+(?:the\s+)?(?:screen|page|status|progress)|talk\s+while\s+(?:looking|watching))\b|(?:实时盯住|帮我盯着|持续盯屏|实时监控(?:这个|当前)?(?:画面|页面|仪表盘|进度|变化)|边看边聊|边画边聊|持续看(?:着)?屏幕)/iu;

const CANVAS_INTERACTIVE_RE =
  /\b(draw\s+(?:a|an|the)|sketch|paint|drag\s+(?:from|on|across)|pan\s+(?:the\s+)?map|zoom\s+(?:in|out|into|map)|poster|figma|whiteboard|chart\s+legend|click\s+(?:on\s+)?(?:the\s+)?(?:canvas|map|legend|pin|marker))\b|(?:画一个|绘制|涂鸦|拖拽|调整海报|海报排版|在画布上|在地图上|点击地图|图表图例|画板|白板)/iu;

function noHandoff(reason: LiveHandoffDecision["reason"]): LiveHandoffDecision {
  return {
    suggest: false,
    trigger: "none",
    recommendedMode: "live",
    requiresConfirmation: true,
    canAutoStart: false,
    reason,
    reasonTextEn: "",
    reasonTextZh: "",
  };
}

/**
 * Conservatively decide whether DuoFlow should offer a Live-mode handoff confirmation card.
 * Mirrors `@opendive/stream`'s `shouldSuggestLive` heuristic policy.
 */
export function shouldSuggestLive(input: LiveHandoffInput): LiveHandoffDecision {
  const {
    instruction,
    liveConfigured,
    alreadyLive = false,
    declinedInSession = false,
    proactiveSuggestionsShown = 0,
    maxProactivePerSession = 1,
    domStallCount = 0,
    stallThreshold = 2,
    domCoverage = 1,
    hasCanvas = false,
    canvasCoverage = 0,
    pixelDiffRatio = 0,
    domChanged = true,
    allowAutoStartOnExplicit = false,
  } = input;

  if (!liveConfigured) return noHandoff("live-not-configured");
  if (alreadyLive) return noHandoff("already-live");

  const text = (instruction ?? "").trim();

  // 0. Explicit decline / turn-off phrasing always wins
  if (text && NEGATED_LIVE_RE.test(text)) {
    return noHandoff("explicit-decline");
  }

  // 1. Explicit user request in chat (honored even if an earlier proactive hint was declined)
  if (text && EXPLICIT_DUPLEX_RE.test(text)) {
    return {
      suggest: true,
      trigger: "explicit",
      recommendedMode: "duplex",
      requiresConfirmation: true,
      canAutoStart: false,
      reason: "explicit-duplex-request",
      reasonTextEn:
        "You asked to switch to Full-Duplex voice + video Live mode. Confirm to share this tab and enable audio.",
      reasonTextZh: "你要求开启全双工语音 + 视频 Live 模式。请点击确认以共享当前标签页并授权语音。",
    };
  }

  if (text && EXPLICIT_LIVE_RE.test(text)) {
    const canAutoStart = Boolean(allowAutoStartOnExplicit);
    return {
      suggest: true,
      trigger: "explicit",
      recommendedMode: "live",
      requiresConfirmation: !canAutoStart,
      canAutoStart,
      reason: "explicit-user-request",
      reasonTextEn: "Ready to switch to Live video mode for this tab and continue your request.",
      reasonTextZh: "已准备好为当前标签页开启 Live 实时视频流模式，并继续执行你的指令。",
    };
  }

  // 2. Proactive suggestion guardrails — strictly opt-in, never auto-start, capped per session
  if (declinedInSession) return noHandoff("declined-in-session");
  if (proactiveSuggestionsShown >= maxProactivePerSession) {
    return noHandoff("proactive-budget-exhausted");
  }

  // 2a. Explicit continuous screen-watching / real-time monitoring intent
  if (text && CONTINUOUS_MONITOR_RE.test(text)) {
    return {
      suggest: true,
      trigger: "proactive",
      recommendedMode: "live",
      requiresConfirmation: true,
      canAutoStart: false,
      reason: "continuous-monitoring-intent",
      reasonTextEn:
        "This task asks to watch live screen changes continuously. Switch to Live video mode?",
      reasonTextZh:
        "当前任务需要持续观察屏幕实时变化，是否开启 Live 实时视频流模式以更高效地完成？",
    };
  }

  // 2b. Repeated DOM stall with visual opacity or silent pixel discrepancy
  const silentVisualChange = pixelDiffRatio >= 0.0005 && domChanged === false;
  const visuallyOpaque = hasCanvas || domCoverage < 0.75 || silentVisualChange;
  if (domStallCount >= stallThreshold && visuallyOpaque) {
    return {
      suggest: true,
      trigger: "proactive",
      recommendedMode: "live",
      requiresConfirmation: true,
      canAutoStart: false,
      reason: "dom-stall-visual-recovery",
      reasonTextEn: `Standard DOM steps stalled ${domStallCount} times on a visual area. Switch to Live video mode to see and interact directly?`,
      reasonTextZh: `普通 DOM 操作在视觉区域已连续受阻 ${domStallCount} 次，是否切换为 Live 实时视频流模式直接看屏操作？`,
    };
  }

  // 2c. Large canvas/map/editor surface paired with explicit interactive canvas intent
  const largeVisualSurface = canvasCoverage >= 0.25 || (hasCanvas && domCoverage < 0.5);
  if (largeVisualSurface && text && CANVAS_INTERACTIVE_RE.test(text)) {
    return {
      suggest: true,
      trigger: "proactive",
      recommendedMode: "live",
      requiresConfirmation: true,
      canAutoStart: false,
      reason: "large-canvas-interactive",
      reasonTextEn:
        "This page is dominated by a canvas or visual editor. Switch to Live video mode for faster direct visual control?",
      reasonTextZh:
        "当前页面核心为画布/地图等视觉交互区域，是否开启 Live 实时视频流模式以获得更流畅的直接视觉操控？",
    };
  }

  // 3. Default conservative stance: keep standard agent mode
  return noHandoff("standard-agent-sufficient");
}

export function isManualLiveConfigured(
  config: VisionStreamSettings | undefined,
  profiles?: readonly ProviderProfile[] | undefined,
  fallbackProfile?: ProviderProfile | undefined,
): { configured: boolean; defaultModel: string } {
  if (!config || config.duplexModel?.enabled === false) {
    return { configured: false, defaultModel: GEMINI_LIVE_1_MODEL };
  }
  const resolved = resolveDuplexVisionCredentials(config, profiles, fallbackProfile);
  const provider = resolved.provider.trim().toLowerCase();
  const isGeminiProvider =
    provider === "gemini" || provider === "google" || provider === "google-gemini";
  const normalizedModel = normalizeGeminiModelId(resolved.model || GEMINI_LIVE_1_MODEL);
  const configured =
    Boolean(resolved.apiKey.trim()) && isGeminiProvider && isLiveInteractionsModel(normalizedModel);
  return {
    configured,
    defaultModel: isLiveInteractionsModel(normalizedModel) ? normalizedModel : GEMINI_LIVE_1_MODEL,
  };
}

export function resolveLiveHandoffModel(
  recommendedMode: LiveHandoffMode,
  configuredDefaultModel?: string | undefined,
): string {
  if (recommendedMode === "duplex") {
    return GEMINI_LIVE_DUPLEX_1_MODEL;
  }
  if (configuredDefaultModel && configuredDefaultModel === GEMINI_LIVE_1_MODEL) {
    return GEMINI_LIVE_1_MODEL;
  }
  return GEMINI_LIVE_1_MODEL;
}

export const REQUEST_LIVE_HANDOFF_TOOL_DEFINITION: ToolDefinition = ToolDefinitionSchema.parse({
  name: REQUEST_LIVE_HANDOFF_TOOL_NAME,
  description:
    "仅在用户已配置 Live 实时视频流时可用。向用户展示一张一键确认卡片以平滑交接到 Gemini Live 实时看屏模式（绝不会静默自启，也不会直接开麦）。严格保守使用：1) trigger='explicit' 仅在用户明确提出开启 Live/实时视频流/全双工语音时调用，遇到“不要/别/关闭 Live”绝不调用；2) trigger='proactive' 仅在 DOM 连续受阻≥2步且存在视觉/画布盲区、或页面核心是大型画布/地图/视觉编辑器且需要直接视觉操作、或用户明确要求持续盯屏时才可建议，普通阅读/搜索/表单严禁调用，且每会话最多主动建议 1 次；3) 调用成功后立即简短回复并结束当前回合，等待用户点击卡片确认交接。",
  parameters: {
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "向用户展示的简明切换原因（1–2 句话）。",
      },
      initialGoal: {
        type: "string",
        description:
          "可选：用户确认切入 Live 后要无缝延续执行的任务目标（不要包含“开启 Live”等元指令）。",
      },
      trigger: {
        type: "string",
        enum: ["explicit", "proactive"],
        description: "explicit=用户明确要求开启 Live；proactive=保守主动建议。",
      },
      recommendedMode: {
        type: "string",
        enum: ["live", "duplex"],
        description:
          "默认 'live'（gemini-live-1 实时看屏+文字/可选语音）；仅当用户明确要求全双工语音对话时填 'duplex'（gemini-live-duplex-1）。",
      },
    },
    required: ["reason", "trigger"],
  },
  capability: {
    scope: "browser",
    effect: "read",
    risk: "low",
    executor: "background",
    replay: "safe",
    permissions: [],
  },
  runtime: {
    outputTrust: "trusted-status",
    timeoutMs: 5_000,
    surfaces: ["agent"],
  },
});

export const LIVE_HANDOFF_SYSTEM_PROMPT_NOTE = `## 保守式 Live 实时视频流交接（request_live_handoff）
- 当前用户已启用并配置 Gemini Live 实时视频流模型，因此你可以使用工具 \`request_live_handoff\` 发起一次「确认卡片式」Live 模式交接。
- 严格保守原则（必须遵守）：
  1. **显式指令（trigger="explicit"）**：仅当用户明确提出开启 Live / 实时视频流 / 全双工语音（如“开启 Live 模式帮我调海报”、“切到实时视频流”、“打开全双工语音”）时调用；若用户说“不要开 Live / 别用 Live / 关闭 Live”，**绝对不要调用**。
  2. **主动建议（trigger="proactive"）**：普通网页阅读、信息检索、表格与表单操作**严禁建议 Live**；仅在① DOM 操作在视觉/画布区域已连续受阻 ≥ 2 步、或② 页面核心为大型 \`<canvas>\`/地图/视觉编辑器且任务涉及直接视觉操控、或③ 用户明确要求持续盯屏监控画面变化时，才允许保守建议一次。
  3. **模式选择**：默认 \`recommendedMode="live"\`（\`gemini-live-1\`）；只有用户明确要求语音/全双工协作时才填 \`"duplex"\`。
  4. **干净收尾**：调用 \`request_live_handoff\` 且返回 \`ok: true\` 后，不要再继续调用其他页面工具，请直接用 1–2 句话告诉用户“已准备好 Live 交接卡片，点击下方按钮即可开启并继续”，立即结束本轮回复以便释放任务锁。`;

/**
 * Extract a validated LiveHandoffProposalPayload from a `request_live_handoff` tool result JSON envelope.
 */
export function extractLiveHandoffProposalFromToolResult(
  raw: string | undefined,
): LiveHandoffProposalPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.ok === false || parsed.error) return null;
    const candidate =
      parsed.proposal && typeof parsed.proposal === "object"
        ? (parsed.proposal as Record<string, unknown>)
        : parsed;
    if (candidate.kind !== "live_handoff_proposal") return null;
    const proposalId =
      typeof candidate.proposalId === "string" && candidate.proposalId.trim()
        ? candidate.proposalId.trim()
        : "";
    const reason =
      typeof candidate.reason === "string" && candidate.reason.trim()
        ? candidate.reason.trim()
        : "";
    if (!proposalId || !reason) return null;
    const trigger = candidate.trigger === "explicit" ? "explicit" : "proactive";
    const recommendedMode: LiveHandoffMode =
      candidate.recommendedMode === "duplex" ? "duplex" : "live";
    const recommendedModel =
      typeof candidate.recommendedModel === "string" && candidate.recommendedModel.trim()
        ? candidate.recommendedModel.trim()
        : resolveLiveHandoffModel(recommendedMode);
    const reasonCode = (
      typeof candidate.reasonCode === "string" ? candidate.reasonCode : "explicit-user-request"
    ) as LiveHandoffReason;
    const initialGoal =
      typeof candidate.initialGoal === "string" && candidate.initialGoal.trim()
        ? candidate.initialGoal.trim()
        : undefined;
    const targetUrl =
      typeof candidate.targetUrl === "string" && candidate.targetUrl.trim()
        ? candidate.targetUrl.trim()
        : undefined;
    const targetTitle =
      typeof candidate.targetTitle === "string" && candidate.targetTitle.trim()
        ? candidate.targetTitle.trim()
        : undefined;
    const createdAt =
      typeof candidate.createdAt === "number" && Number.isFinite(candidate.createdAt)
        ? candidate.createdAt
        : Date.now();
    return {
      kind: "live_handoff_proposal",
      proposalId,
      trigger,
      recommendedMode,
      recommendedModel,
      reason,
      reasonCode,
      ...(initialGoal ? { initialGoal } : {}),
      ...(targetUrl ? { targetUrl } : {}),
      ...(targetTitle ? { targetTitle } : {}),
      requiresConfirmation: true,
      createdAt,
    };
  } catch {
    return null;
  }
}

/**
 * Inspect a `page_snapshot` observation string for canvas/visual-surface signals so the
 * proactive handoff guardrail has real grounded DOM metrics.
 */
export function updateLiveHandoffMetricsFromToolResult(
  state: LiveHandoffSessionState,
  toolName: string,
  ok: boolean,
  observation: string | undefined,
): void {
  const isDomInteraction =
    toolName === "click_element" ||
    toolName === "input_text" ||
    toolName === "select_option" ||
    toolName === "check_element" ||
    toolName === "hover_element" ||
    toolName === "drag_element" ||
    toolName === "page_batch_actions";

  if (isDomInteraction) {
    if (!ok) {
      state.domStallCount += 1;
      state.domChanged = false;
    } else if (
      observation &&
      /no\s+(?:dom|visible)\s+change|未检测到变化|did\s+not\s+change|unchanged/iu.test(observation)
    ) {
      state.domStallCount += 1;
      state.domChanged = false;
    } else {
      state.domStallCount = 0;
      state.domChanged = true;
    }
    return;
  }

  if (toolName === "page_snapshot" && ok && observation) {
    try {
      const parsed = JSON.parse(observation) as Record<string, unknown>;
      const elements = Array.isArray(parsed.elements) ? parsed.elements : [];
      const rawText = JSON.stringify(parsed);
      const mentionsCanvas =
        /\bcanvas\b|\bwebgl\b|excalidraw|figma|mapbox|leaflet/iu.test(rawText) ||
        parsed.hasCanvas === true;
      if (mentionsCanvas) {
        state.hasCanvas = true;
      }
      if (typeof parsed.canvasCoverage === "number" && Number.isFinite(parsed.canvasCoverage)) {
        state.canvasCoverage = Math.max(0, Math.min(1, parsed.canvasCoverage));
      } else if (mentionsCanvas && elements.length <= 8) {
        state.canvasCoverage = Math.max(state.canvasCoverage, 0.35);
      }
      if (typeof parsed.domCoverage === "number" && Number.isFinite(parsed.domCoverage)) {
        state.domCoverage = Math.max(0, Math.min(1, parsed.domCoverage));
      } else if (mentionsCanvas && elements.length <= 8) {
        state.domCoverage = Math.min(state.domCoverage, 0.45);
      }
    } catch {
      if (/\bcanvas\b|\bwebgl\b/iu.test(observation)) {
        state.hasCanvas = true;
      }
    }
  }
}
