import type {
  AgentCheckpoint,
  MaskedVisionFrame,
  VisionFrameSource,
  VisionFrameSubscription,
} from "@duoflow/agent-core";
import { sanitizeToolSchema } from "@duoflow/agent-core";
import {
  type AgentRun,
  type ArtifactId,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type ConversationId,
  createId,
  domainError,
  type PageTarget,
  type ProviderProfile,
  type ToolCall,
  ToolCallSchema,
  type ToolDefinition,
  type ToolOutputTrust,
  toolDefinitionDigest,
  type VisionStreamSettings,
} from "@duoflow/contracts";
import type { Frame } from "@opendive/stream";
import {
  createLiveInteraction,
  createRollingCaptions,
  GEMINI_LIVE_1_MODEL,
  GEMINI_LIVE_DUPLEX_1_MODEL,
  geminiLiveInteractions,
  type LiveInteractionEvent,
  type LiveInteractionTool,
} from "@opendive/stream/gemini";
import type { ProviderEvent } from "@opendive/stream/session";
import { resolveLiveInteractionsUrls } from "@opendive/stream/sidecar";

import { checkManualLiveReadiness } from "./adapters/opendive/duplex-config";
import {
  isLiveDuplexModel,
  isLiveInteractionsModel,
  type LiveWebSocketFactory,
  normalizeGeminiModelId,
  wrapLiveWebSocketForInteractions,
} from "./adapters/opendive/live-runner";

export type ManualLiveStatus = "idle" | "connecting" | "active" | "stopping" | "error";

export type ManualLiveTurnPhase = "idle" | "listening" | "responding" | "tool";

export interface ManualLiveCaptionRow {
  id: string;
  source: "user" | "model";
  text: string;
}

export type ManualLiveStopReason =
  | "user_stopped"
  | "tab_switched"
  | "tab_closed"
  | "navigated"
  | "disconnected"
  | "error"
  | "disposed";

export type ManualLiveScreenMode = "sharing" | "paused" | "unbound";

export interface ManualLiveStateSnapshot {
  status: ManualLiveStatus;
  sessionId?: string | undefined;
  conversationId?: ConversationId | undefined;
  runId?: AgentRun["id"] | undefined;
  tabId?: number | undefined;
  documentId?: string | undefined;
  pageUrl?: string | undefined;
  pageTitle?: string | undefined;
  screenMode?: ManualLiveScreenMode | undefined;
  screenPauseReason?: string | undefined;
  model?: string | undefined;
  isDuplex?: boolean | undefined;
  supportsTextInput?: boolean | undefined;
  turnPhase?: ManualLiveTurnPhase | undefined;
  startedAt?: number | undefined;
  framesSent: number;
  lastFrameSentAt?: number | undefined;
  turnsCompleted: number;
  toolCallsExecuted: number;
  duplicateToolCallsSkipped: number;
  /** Manual Live NEVER auto-enables the microphone; only becomes true after explicit user mic toggle. */
  microphoneEnabled: boolean;
  streamingText?: string | undefined;
  lastCompletedMessageId?: string | undefined;
  lastCompletedText?: string | undefined;
  liveUserTranscript?: string | undefined;
  captions?: ManualLiveCaptionRow[] | undefined;
  awaitingApproval?: boolean | undefined;
  error?: string | undefined;
  stopReason?: ManualLiveStopReason | undefined;
}

export interface ManualLiveAudioOutChunk {
  dataBase64: string;
  sampleRate: 24000;
  streamId?: string | undefined;
}

export interface ManualLiveToolOutcome {
  ok: boolean;
  observation?: string | undefined;
  errorMessage?: string | undefined;
  artifactIds?: ArtifactId[] | undefined;
  modelArtifactIds?: ArtifactId[] | undefined;
  inlineImage?:
    | {
        dataBase64: string;
        mediaType: "image/jpeg";
        width: number;
        height: number;
      }
    | undefined;
  observationTrust?: ToolOutputTrust | undefined;
  rejected?: boolean | undefined;
}

export interface ManualLiveSessionDeps {
  config: VisionStreamSettings;
  profiles?: readonly ProviderProfile[] | undefined;
  fallbackProfile?: ProviderProfile | undefined;
  target?: PageTarget | undefined;
  runId: AgentRun["id"];
  conversationId: ConversationId;
  systemPrompt: string;
  tools: readonly ToolDefinition[];
  frameSource: VisionFrameSource;
  isDocumentCurrent?: ((tabId: number, documentId: string) => boolean) | undefined;
  resolveCurrentTarget?: ((tabId: number) => PageTarget | undefined) | undefined;
  dispatchToolCall(
    call: ToolCall,
    def: ToolDefinition,
    signal: AbortSignal,
  ): Promise<ManualLiveToolOutcome>;
  checkpoint(cp: AgentCheckpoint): Promise<void>;
  onUserSpeechTranscript?: ((text: string) => Promise<void>) | undefined;
  onTurnCompleted?:
    | ((info: {
        turnsCompleted: number;
        messageId?: CanonicalMessage["id"] | undefined;
      }) => Promise<void> | void)
    | undefined;
  onStateChange?: ((state: ManualLiveStateSnapshot) => void) | undefined;
  onAudioChunk?: ((chunk: ManualLiveAudioOutChunk) => void) | undefined;
  onAudioInterrupt?: (() => void) | undefined;
  onFramePreview?: ((dataUrl: string | undefined) => void) | undefined;
  onTurnActivity?:
    | ((phase: "requesting" | "idle", detail?: string) => Promise<void> | void)
    | undefined;
  pageTitle?: string | undefined;
  createWebSocket?: LiveWebSocketFactory | undefined;
  fetch?: typeof fetch | undefined;
  frameIntervalMs?: number | undefined;
  selfActionCooldownMs?: number | undefined;
  setupTimeoutMs?: number | undefined;
}

export const MANUAL_LIVE_SYSTEM_PROMPT_ADDENDUM = `## Manual Live Visual Session (Gemini Live)
- You are DuoFlow, a real-time browser assistant running directly inside the user's own local Chrome browser extension with an optional live masked visual stream (~1 FPS) of the active browser tab plus real-time text and optional voice.
- You have real, working, host-authorized browser tools declared in this session (such as navigate, go_back, page_snapshot, get_page_text, click_element, click_at, input_text, press_key, select_option, scroll, browser_tab_open, switch_tab, browser_tabs_list, web_search, fetch_url).
- Because you operate locally inside the user's own signed-in browser session under DuoFlow's built-in permission & approval guardrails, whenever the user asks you to go to a URL/website/console/dashboard (including their own account or billing pages), inspect a page, click, fill forms, scroll, or switch/open tabs, actively call the appropriate tool immediately instead of refusing or telling the user to open it manually.
- Pure-chat & cross-tab behavior:
  - Live works seamlessly both when a regular http(s) webpage is shared and in pure-chat mode (no webpage attached yet, or paused on a protected browser page like chrome://).
  - Opening a new tab (browser_tab_open), switching tabs (switch_tab), or navigating keeps the Live session connected and automatically follows the active http(s) tab with live screen sharing.
  - When no http(s) webpage is currently attached, answer directly or use non-page tools (web_search, fetch_url, browser_tabs_list, or browser_tab_open to open a webpage and automatically attach screen sharing). Do NOT call page-DOM tools (page_snapshot, click_element, input_text, etc.) until an http(s) webpage is attached.
- Reliable page interaction & truthful observation rules (CRITICAL):
  - NEVER claim you clicked, scrolled, typed, or navigated in speech/text unless you actually emitted the tool call in this turn AND its receipt confirmed success.
  - Progressive visual grounding (Level 0 overview -> Level 1 region zoom):
    - Live frames (Level 0) stay clean and low-density: foreground modals show their controls directly (Red = close/dismiss icon, Green = input, Blue = button/icon, Orange = link); complex pages show macro regions (R1..Rn dashed outlines) plus only top-priority #idx anchors, and any <canvas> carries a Canvas-scoped 0.1 coordinate ruler.
    - Whenever a target has a visible #idx badge, call click_element({ idx }) directly!
    - Whenever a target is inside a dense region (R1..Rn) without an #idx badge yet, OR is a small target on a <canvas>/map requiring pinpoint accuracy, call take_screenshot({ area: "region", region_id: "R1" }) or take_screenshot({ area: "region", region: { x, y, width, height } }) (normalized 0..1 box around the target). That immediately pushes a 2x-3x zoomed view directly into your live visual feed with ALL local #idx marks AND fine 0.05/0.02 exact full-viewport coordinate ticks on top/left/right edges so you can click with pinpoint accuracy!
    - NEVER pass a fileRef_... string into page_snapshot.snapshotRef.
  - When clicking a <canvas>/map target with click_at({ x, y, space: "normalized" }), read (x, y) straight off the cyan viewport-normalized ticks (0.1 ticks on Level 0 canvas or 0.05/0.02 ticks on Level 1 zoomed region — no math needed!). If a click_at receipt returns nearbyInteractive candidates or hint, immediately follow the returned idx or exact normalized coordinates instead of guessing blindly again.
  - When asked to read specific post contents, small text, sidebar cards, comments, or exact values on screen, ALWAYS verify with page_snapshot({ viewportOnly: true }) or get_page_text instead of guessing from compressed video frames or extrapolating from an author's bio/profile. NEVER invent unseen cards, notifications, or OS/app version numbers.
  - For scrolling a specific drawer, sidebar, or comment list (especially inside a video modal), pass scroll({ direction: "down", idx }) using an element inside the visible panel, OR scroll({ direction: "down", x, y }) with 0..1 normalized coordinates inside the visible panel (e.g. x: 0.85, y: 0.55 for a right-hand comment drawer). If a scroll receipt reports occluded: true, immediately re-target the foreground panel instead of repeating the same occluded idx.
  - Continuous browsing & live narration (e.g. "slowly scroll like a human", "browse 20 posts", "keep scrolling and narrate what you see"):
    - You CAN and SHOULD execute multi-step browsing loops within the SAME turn by chaining scroll, wait, and page_snapshot({ viewportOnly: true }) / get_page_text calls repeatedly until the requested count or goal is reached (or the user interrupts/stops you).
    - Do NOT stop after a single scroll with a vague acknowledgement like "Sure, I'll start scrolling" — in Gemini Live, finishing your turn goes idle and will NOT resume automatically from video frames alone!
    - Instead, follow a natural human rhythm inside the active turn: read/summarize the new visible items concisely -> call wait({ ms: 1500..2500 }) -> call scroll({ direction: "down" }) (which immediately refreshes your visual feed before returning) -> read/summarize the next items -> repeat until the requested number of items (or bottom of feed) is reached, then give a brief closing summary.
  - If click_element or input_text fails because the element is covered by a backdrop/overlay/menu (e.g. cdk-overlay-backdrop, modal-backdrop, popover), IMMEDIATELY call press_key({ key: "Escape" }) to dismiss the blocking overlay, then call page_snapshot({ viewportOnly: true }) to refresh indices before clicking. If a dismissible popup/login modal still stays open after Escape and has a visible ×/close icon not listed in page_snapshot (e.g. icon-only SVG/div), click that visible × directly with click_at({ x, y, space: "normalized" }). NEVER click random nearby indices, and NEVER click destructive actions (Delete / Remove / Revoke) unless explicitly asked by the user.
  - When opening a new tab (browser_tab_open) or switching tabs (switch_tab) in Live mode, keep active/activate true so the target tab hydrates and streams live video to you.
  - When you must use click_at (e.g. canvas, map, or non-DOM visual control), pass ONLY { x, y, space: "normalized" } where x and y are decimals in 0..1 (e.g. x: 0.88, y: 0.05) — NEVER pass 0..1000 integers or pixel numbers with space: "normalized", and NEVER pass origin_x or origin_y.
  - If the site has a matching published skill in <duoflow_context source="skills">, call run_skill_guide({ name, mode: "guide" }) first to reuse the verified workflow instead of guessing URLs or clicking blindly.
  - After navigate, browser_tab_open, or switch_tab, if an immediate page_snapshot returns empty or minimal nodes while the SPA is still rendering, wait briefly or observe the next live frame before calling page_snapshot again.
- Respond concisely and naturally in the user's language.
- Never execute tools before the user gives an instruction.
- Never repeat an identical state-mutating click/input/form-submit action for the same user instruction when subsequent video frames arrive; observe the updated screen first and report completion once done. (Repeated scroll, wait, and navigation key presses ARE allowed when browsing or paginating.)
- Do not call take_screenshot unless explicitly asked for a raw capture, since you already receive live masked frames when screen sharing is active.`;

const DEFAULT_SETUP_TIMEOUT_MS = 15_000;
const DEFAULT_FRAME_INTERVAL_MS = 1_000;
const DEFAULT_SELF_ACTION_COOLDOWN_MS = 1_000;
const REPEATABLE_NAV_DEBOUNCE_MS = 350;
const MAX_REPEATABLE_NAV_CALLS_PER_TURN = 30;
const REPEATABLE_NAVIGATION_KEYS = new Set([
  "pagedown",
  "pageup",
  "arrowdown",
  "arrowup",
  "arrowleft",
  "arrowright",
  "home",
  "end",
  "space",
  " ",
]);

export function isRepeatableLiveNavigationTool(
  toolName: string,
  args: Record<string, unknown>,
): boolean {
  if (toolName === "scroll" || toolName === "wait") return true;
  if (toolName === "press_key") {
    const rawKey = typeof args.key === "string" ? args.key.trim().toLowerCase() : "";
    const modifiers = Array.isArray(args.modifiers) ? args.modifiers : [];
    const hasMutatingModifier = modifiers.some((m) =>
      ["ctrl", "control", "meta", "cmd", "alt"].includes(String(m).toLowerCase()),
    );
    return !hasMutatingModifier && REPEATABLE_NAVIGATION_KEYS.has(rawKey);
  }
  return false;
}

function redactSecret(text: string, secret: string | undefined): string {
  const clean = secret?.trim();
  if (!clean) return text;
  return text.split(clean).join("[REDACTED]").split(encodeURIComponent(clean)).join("[REDACTED]");
}

function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text;
  for (const secret of secrets) {
    result = redactSecret(result, secret);
  }
  return result;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface PreEncodedOpenDiveFrame extends Frame {
  readonly __duoflowPreEncodedBase64: string;
  readonly __duoflowPreEncodedMediaType: string;
}

function toPreEncodedOpenDiveFrame(
  frame: MaskedVisionFrame,
  signal: AbortSignal,
): PreEncodedOpenDiveFrame {
  return {
    id: frame.frameId,
    sourceId: `tab:${frame.documentId || "unknown"}`,
    capturedAt: frame.capturedAt,
    epoch: frame.epoch,
    width: frame.viewportWidth,
    height: frame.viewportHeight,
    rgba: new Uint8ClampedArray(0),
    changed: frame.changedRect ?? {
      x: 0,
      y: 0,
      width: frame.viewportWidth,
      height: frame.viewportHeight,
    },
    changedAreaRatio: frame.changedAreaRatio,
    salient: frame.salient,
    signal,
    __duoflowPreEncodedBase64: frame.dataBase64,
    __duoflowPreEncodedMediaType: frame.mediaType || "image/jpeg",
  };
}

async function encodePreEncodedFrame(frame: Frame): Promise<Blob> {
  const pre = frame as Partial<PreEncodedOpenDiveFrame>;
  if (typeof pre.__duoflowPreEncodedBase64 === "string" && pre.__duoflowPreEncodedBase64.length) {
    const bytes = base64ToUint8Array(pre.__duoflowPreEncodedBase64);
    const blob = new Blob([bytes], { type: pre.__duoflowPreEncodedMediaType || "image/jpeg" });
    if (typeof blob.arrayBuffer !== "function") {
      Object.defineProperty(blob, "arrayBuffer", {
        value: async () => bytes.buffer,
      });
    }
    return blob;
  }
  throw new Error("Expected pre-encoded JPEG frame from HostVisionFrameSource");
}

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableJsonValue(item));
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = stableJsonValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function buildLiveToolSignature(toolName: string, args: unknown): string {
  return `${toolName}:${JSON.stringify(stableJsonValue(args ?? {}))}`;
}

function extractInteractionsUsage(usage: Record<string, unknown> | undefined): {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
} | null {
  if (!usage || typeof usage !== "object") return null;
  const pickNumber = (...keys: string[]): number | null => {
    for (const key of keys) {
      const value = usage[key];
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return null;
  };
  const inputTokens = pickNumber("total_input_tokens", "input_tokens", "prompt_token_count");
  const outputTokens = pickNumber("total_output_tokens", "output_tokens", "candidates_token_count");
  const totalTokens = pickNumber("total_tokens", "total_token_count");
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
  return { inputTokens, outputTokens, totalTokens };
}

/**
 * Persistent manual-only Gemini Live 1 session controller.
 *
 * Guarantees:
 * - Only instantiated when the user explicitly clicks the Live toggle button.
 * - Independent of the primary chat model (uses configured Google Gemini Live credentials).
 * - Streams continuous masked frames (~1 FPS) + supports multi-turn text turns over a single
 *   Live Interactions WebSocket connection.
 * - Never enables the microphone (`microphoneEnabled: false`).
 * - Executes host-authorized tools directly and returns results back to Live.
 * - Deduplicates repeated tool calls both by `call_id` AND by canonical `(name, args)` for
 *   non-read-only page writes within the same user instruction turn.
 * - Immediately blocks late/stale tool calls and releases Offscreen/tabCapture/WS resources on
 *   manual stop, tab switch, tab close, navigation, or disconnect.
 */
export class ManualLiveSessionController {
  readonly sessionId: string;
  readonly runId: AgentRun["id"];
  readonly conversationId: ConversationId;

  private currentTarget: PageTarget | undefined;
  private pageTitle: string | undefined;
  private pausedPageUrl: string | undefined;
  private screenMode: ManualLiveScreenMode = "unbound";
  private screenPauseReason: string | undefined;
  private readonly deps: ManualLiveSessionDeps;
  private readonly toolMap: Map<string, ToolDefinition>;
  private readonly sessionController = new AbortController();
  private readonly frameStreamController = new AbortController();
  private readonly cancelledIds = new Set<string>();
  private readonly seenWireCallIds = new Set<string>();
  private readonly seenWriteSignaturesInTurn = new Map<string, string>();
  private readonly recentRepeatableNavAt = new Map<string, number>();
  private repeatableNavCountInTurn = 0;
  private readonly captions = createRollingCaptions({ maxRows: 3, silenceSplitMs: 900 });

  private status: ManualLiveStatus = "idle";
  private turnPhase: ManualLiveTurnPhase = "idle";
  private sessionEpoch = 1;
  private turnSeq = 0;
  private closed = false;
  private stoppingPromise: Promise<ManualLiveStateSnapshot> | undefined;
  private startedAt: number | undefined;
  private model: string = GEMINI_LIVE_1_MODEL;
  private isDuplex = false;
  private microphoneEnabled = false;
  private secrets: Array<string | undefined> = [];
  private framesSent = 0;
  private turnsCompleted = 0;
  private toolCallsExecuted = 0;
  private duplicateToolCallsSkipped = 0;
  private awaitingApproval = false;
  private errorMessage: string | undefined;
  private stopReason: ManualLiveStopReason | undefined;

  private assistantText = "";
  private lastCompletedMessageId: string | undefined;
  private lastCompletedText: string | undefined;
  private liveUserTranscript = "";
  private emittedToolInTurn = false;
  private lastTurnStartedAt = 0;
  private lastDeltaEmitAt = 0;
  private deltaEmitTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPreviewEmitAt = 0;
  private totalInputTokens: number | null = null;
  private totalOutputTokens: number | null = null;
  private totalTokens: number | null = null;
  private selfActionCooldownUntil = 0;
  private lastFrameSentAt = 0;
  private navigationGraceUntil = 0;
  private pumpGeneration = 0;
  private frameIntervalMs = DEFAULT_FRAME_INTERVAL_MS;
  private framePumpAbort: AbortController | undefined;
  private pendingFrame: MaskedVisionFrame | undefined;
  private pendingFrameTimer: ReturnType<typeof setTimeout> | undefined;
  private postActionRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  private freshCaptureInFlight = false;

  private liveSession:
    | Awaited<ReturnType<ReturnType<typeof geminiLiveInteractions>["connect"]>>
    | undefined;
  private frameSub: VisionFrameSubscription | undefined;
  private framePumpPromise: Promise<void> | undefined;
  private eventChain = Promise.resolve();
  private pendingSilentTurnTimer: ReturnType<typeof setTimeout> | undefined;

  private clearPendingSilentTurnTimer(): void {
    if (this.pendingSilentTurnTimer !== undefined) {
      clearTimeout(this.pendingSilentTurnTimer);
      this.pendingSilentTurnTimer = undefined;
    }
  }

  constructor(deps: ManualLiveSessionDeps) {
    this.deps = deps;
    this.sessionId = createId("session");
    this.runId = deps.runId;
    this.conversationId = deps.conversationId;
    const hasHttpTarget = Boolean(
      deps.target?.documentId && deps.target.url && /^https?:\/\//iu.test(deps.target.url),
    );
    this.currentTarget = hasHttpTarget ? deps.target : undefined;
    this.screenMode = hasHttpTarget ? "sharing" : "unbound";
    this.pageTitle = hasHttpTarget ? deps.pageTitle : undefined;
    this.toolMap = new Map(deps.tools.map((tool) => [tool.name, tool]));
  }

  get target(): PageTarget | undefined {
    return this.currentTarget;
  }

  getScreenMode(): ManualLiveScreenMode {
    return this.screenMode;
  }

  notifyTabNavigation(nextUrl: string, nextTitle?: string): void {
    if (this.closed || !this.currentTarget) return;
    this.navigationGraceUntil = Math.max(this.navigationGraceUntil, Date.now() + 12_000);
    const urlChanged = this.currentTarget.url !== nextUrl;
    const titleChanged = Boolean(nextTitle && nextTitle !== this.pageTitle);
    if (urlChanged) {
      this.currentTarget = {
        ...this.currentTarget,
        url: nextUrl,
      };
    }
    if (nextTitle) {
      this.pageTitle = nextTitle;
    }
    const rebound = this.tryRebindCurrentTarget(nextTitle);
    if (!rebound && (urlChanged || titleChanged)) {
      this.emitState();
    }
  }

  syncTargetTitle(tabId: number, nextTitle: string | undefined): void {
    if (this.closed || !nextTitle) return;
    if (this.currentTarget?.tabId !== tabId) return;
    if (this.pageTitle === nextTitle) return;
    this.pageTitle = nextTitle;
    this.emitState();
  }

  /**
   * Seamlessly binds or rebinds Live screen sharing to ANY regular `http(s)://` tab/document
   * (including cross-tab switches, newly opened tabs, and upgrading from pure-chat/paused mode).
   */
  rebindTarget(nextTarget: PageTarget, nextTitle?: string): void {
    if (this.closed) return;
    if (!nextTarget.url || !/^https?:\/\//iu.test(nextTarget.url)) {
      this.pauseScreenSharing("protected_page", nextTarget.url, nextTitle);
      return;
    }
    const prevTabId = this.currentTarget?.tabId;
    const prevDocId = this.currentTarget?.documentId;
    const prevUrl = this.currentTarget?.url;
    const prevTitle = this.pageTitle;
    const prevScreenMode = this.screenMode;
    const tabChanged = prevTabId !== nextTarget.tabId;
    const docChanged = nextTarget.documentId !== prevDocId;
    const urlChanged = nextTarget.url !== prevUrl;

    this.currentTarget = nextTarget;
    this.pausedPageUrl = undefined;
    this.screenMode = "sharing";
    this.screenPauseReason = undefined;
    if (nextTitle !== undefined) {
      this.pageTitle = nextTitle;
    } else if (tabChanged) {
      this.pageTitle = undefined;
    }

    const needsStreamRestart =
      Boolean(nextTarget.documentId) &&
      (tabChanged || docChanged || prevScreenMode !== "sharing" || !this.frameSub);
    if (needsStreamRestart) {
      this.navigationGraceUntil = 0;
      this.lastPreviewEmitAt = 0;
      if (tabChanged || prevScreenMode !== "sharing") {
        this.deps.onFramePreview?.(undefined);
      }
      this.deps.frameSource.invalidate(tabChanged ? "tab-switched" : "tab-navigated");
      if (this.status === "active") {
        void this.restartContinuousFramePump();
      }
    }
    if (
      tabChanged ||
      docChanged ||
      urlChanged ||
      this.pageTitle !== prevTitle ||
      prevScreenMode !== "sharing"
    ) {
      this.emitState();
    }
  }

  /**
   * Pauses live screen sharing without disconnecting the Live WebSocket, audio, or text session.
   * Used when switching to protected pages (`chrome://`, newtab, extension pages), closing the
   * watched tab, or switching to a tab occupied by another running task.
   */
  pauseScreenSharing(reason: string, nextUrl?: string, nextTitle?: string): void {
    if (this.closed) return;
    const prevMode = this.screenMode;
    const prevReason = this.screenPauseReason;
    const prevUrl = this.currentTarget?.url ?? this.pausedPageUrl;
    const prevTitle = this.pageTitle;

    this.currentTarget = undefined;
    this.pausedPageUrl = nextUrl;
    this.pageTitle = nextTitle;
    this.screenMode = "paused";
    this.screenPauseReason = reason;
    this.navigationGraceUntil = 0;
    this.lastPreviewEmitAt = 0;

    this.stopContinuousFramePump("screen-paused");
    this.deps.onFramePreview?.(undefined);

    if (
      prevMode !== "paused" ||
      prevReason !== reason ||
      prevUrl !== nextUrl ||
      prevTitle !== nextTitle
    ) {
      this.emitState();
    }
  }

  private tryRebindCurrentTarget(nextTitle?: string): boolean {
    if (!this.currentTarget) return false;
    const latest = this.deps.resolveCurrentTarget?.(this.currentTarget.tabId);
    if (
      !latest ||
      latest.tabId !== this.currentTarget.tabId ||
      !latest.documentId ||
      !latest.url ||
      !/^https?:\/\//iu.test(latest.url)
    ) {
      return false;
    }
    if (
      latest.documentId === this.currentTarget.documentId &&
      latest.url === this.currentTarget.url &&
      (!nextTitle || nextTitle === this.pageTitle)
    ) {
      return false;
    }
    this.rebindTarget(latest, nextTitle);
    return true;
  }

  private ensureCurrentTarget(): boolean {
    if (!this.currentTarget) return false;
    if (!this.deps.isDocumentCurrent || !this.currentTarget.documentId) {
      return true;
    }
    if (this.deps.isDocumentCurrent(this.currentTarget.tabId, this.currentTarget.documentId)) {
      return true;
    }
    if (this.tryRebindCurrentTarget()) {
      return true;
    }
    if (Date.now() < this.navigationGraceUntil) {
      return true;
    }
    return false;
  }

  private clearPendingFrameTimers(): void {
    this.pendingFrame = undefined;
    if (this.pendingFrameTimer !== undefined) {
      clearTimeout(this.pendingFrameTimer);
      this.pendingFrameTimer = undefined;
    }
    if (this.postActionRefreshTimer !== undefined) {
      clearTimeout(this.postActionRefreshTimer);
      this.postActionRefreshTimer = undefined;
    }
  }

  private async deliverFrame(
    frame: MaskedVisionFrame,
    activeEpoch: number,
    forcePreview = false,
  ): Promise<boolean> {
    if (
      this.closed ||
      this.screenMode !== "sharing" ||
      !this.liveSession ||
      !this.currentTarget ||
      this.currentTarget.tabId !== frame.tabId ||
      (this.currentTarget.documentId && frame.documentId !== this.currentTarget.documentId) ||
      activeEpoch !== this.sessionEpoch
    ) {
      return false;
    }
    this.pendingFrame = undefined;
    if (this.pendingFrameTimer !== undefined) {
      clearTimeout(this.pendingFrameTimer);
      this.pendingFrameTimer = undefined;
    }
    await this.liveSession.video(
      toPreEncodedOpenDiveFrame(frame, this.frameStreamController.signal),
    );
    if (this.closed || activeEpoch !== this.sessionEpoch) return false;
    this.framesSent += 1;
    this.lastFrameSentAt = Date.now();
    this.emitFramePreviewIfDue(frame, forcePreview);
    this.emitState();
    return true;
  }

  private schedulePendingFrameFlush(
    frame: MaskedVisionFrame,
    activeEpoch: number,
    delayMs: number,
  ): void {
    this.pendingFrame = frame;
    if (this.pendingFrameTimer !== undefined) {
      clearTimeout(this.pendingFrameTimer);
    }
    this.pendingFrameTimer = setTimeout(
      () => {
        this.pendingFrameTimer = undefined;
        const queued = this.pendingFrame;
        this.pendingFrame = undefined;
        if (!queued || this.closed || activeEpoch !== this.sessionEpoch) return;
        void this.deliverFrame(queued, activeEpoch, true).catch(() => undefined);
      },
      Math.max(20, Math.ceil(delayMs)),
    );
  }

  private async triggerFreshFrameCapture(forcePreview = true): Promise<void> {
    if (
      this.closed ||
      this.status !== "active" ||
      this.screenMode !== "sharing" ||
      !this.liveSession ||
      !this.currentTarget?.documentId ||
      this.freshCaptureInFlight
    ) {
      return;
    }
    const activeEpoch = this.sessionEpoch;
    const captureTarget = this.currentTarget;
    const captureDocumentId = captureTarget.documentId;
    if (!captureDocumentId) return;
    this.freshCaptureInFlight = true;
    try {
      const frame = await this.deps.frameSource.captureOnce({
        tabId: captureTarget.tabId,
        documentId: captureDocumentId,
        jpegQuality: this.deps.config.jpegQuality,
        signal: this.sessionController.signal,
      });
      if (!frame || this.closed || activeEpoch !== this.sessionEpoch) return;
      await this.deliverFrame(frame, activeEpoch, forcePreview);
    } catch {
      // Best-effort refresh; continuous pump remains active.
    } finally {
      this.freshCaptureInFlight = false;
    }
  }

  private schedulePostActionFrameRefresh(doneAt: number, activeEpoch: number): void {
    if (this.closed || this.screenMode !== "sharing" || !this.currentTarget?.documentId) return;
    if (this.postActionRefreshTimer !== undefined) {
      clearTimeout(this.postActionRefreshTimer);
    }
    this.postActionRefreshTimer = setTimeout(() => {
      this.postActionRefreshTimer = undefined;
      if (this.closed || activeEpoch !== this.sessionEpoch || this.screenMode !== "sharing") {
        return;
      }
      if (this.lastFrameSentAt < doneAt) {
        void this.triggerFreshFrameCapture(true);
      }
    }, 450);
  }

  private stopContinuousFramePump(reason: string): void {
    this.clearPendingFrameTimers();
    const prevAbort = this.framePumpAbort;
    const prevSub = this.frameSub;
    this.pumpGeneration += 1;
    this.framePumpAbort = undefined;
    this.frameSub = undefined;
    try {
      prevAbort?.abort(new DOMException(`Frame pump stopped (${reason})`, "AbortError"));
    } catch {
      // Ignore abort failures.
    }
    void prevSub?.close().catch(() => undefined);
    this.deps.frameSource.invalidate(reason);
  }

  private async restartContinuousFramePump(): Promise<void> {
    this.clearPendingFrameTimers();
    if (this.closed || this.status !== "active" || this.screenMode !== "sharing") return;
    if (!this.currentTarget?.documentId) return;
    const activeEpoch = this.sessionEpoch;
    const prevAbort = this.framePumpAbort;
    const prevSub = this.frameSub;
    this.pumpGeneration += 1;
    this.framePumpAbort = undefined;
    this.frameSub = undefined;
    try {
      prevAbort?.abort(new DOMException("Rebinding frame stream after navigation", "AbortError"));
    } catch {
      // Ignore abort failures.
    }
    await prevSub?.close().catch(() => undefined);
    if (
      this.closed ||
      this.status !== "active" ||
      this.screenMode !== "sharing" ||
      !this.currentTarget?.documentId ||
      activeEpoch !== this.sessionEpoch
    ) {
      return;
    }
    await this.startContinuousFramePump(activeEpoch, this.frameIntervalMs);
  }

  getSnapshot(): ManualLiveStateSnapshot {
    const captionRows: ManualLiveCaptionRow[] = this.captions.rows
      .filter((row) => row.text.trim().length > 0)
      .map((row, idx) => ({
        id: `${idx}:${row.source}`,
        source: row.source === "user" ? "user" : "model",
        text: row.text.trim(),
      }));
    const activeUrl = this.currentTarget?.url ?? this.pausedPageUrl;
    return {
      status: this.status,
      sessionId: this.sessionId,
      conversationId: this.conversationId,
      runId: this.runId,
      ...(this.currentTarget?.tabId === undefined ? {} : { tabId: this.currentTarget.tabId }),
      ...(this.currentTarget?.documentId === undefined
        ? {}
        : { documentId: this.currentTarget.documentId }),
      ...(activeUrl === undefined ? {} : { pageUrl: activeUrl }),
      ...(this.pageTitle ? { pageTitle: this.pageTitle } : {}),
      screenMode: this.screenMode,
      ...(this.screenPauseReason ? { screenPauseReason: this.screenPauseReason } : {}),
      model: this.model,
      isDuplex: this.isDuplex,
      supportsTextInput: !this.isDuplex,
      turnPhase: this.turnPhase,
      startedAt: this.startedAt,
      framesSent: this.framesSent,
      ...(this.lastFrameSentAt > 0 ? { lastFrameSentAt: this.lastFrameSentAt } : {}),
      turnsCompleted: this.turnsCompleted,
      toolCallsExecuted: this.toolCallsExecuted,
      duplicateToolCallsSkipped: this.duplicateToolCallsSkipped,
      microphoneEnabled: this.microphoneEnabled,
      ...(this.assistantText ? { streamingText: this.assistantText } : {}),
      ...(this.lastCompletedMessageId
        ? { lastCompletedMessageId: this.lastCompletedMessageId }
        : {}),
      ...(this.lastCompletedText ? { lastCompletedText: this.lastCompletedText } : {}),
      ...(this.liveUserTranscript ? { liveUserTranscript: this.liveUserTranscript } : {}),
      ...(captionRows.length > 0 ? { captions: captionRows } : {}),
      ...(this.awaitingApproval ? { awaitingApproval: true } : {}),
      ...(this.errorMessage ? { error: this.errorMessage } : {}),
      ...(this.stopReason ? { stopReason: this.stopReason } : {}),
    };
  }

  isActive(): boolean {
    return !this.closed && (this.status === "connecting" || this.status === "active");
  }

  private emitState(): void {
    if (this.deltaEmitTimer !== undefined) {
      clearTimeout(this.deltaEmitTimer);
      this.deltaEmitTimer = undefined;
    }
    this.lastDeltaEmitAt = Date.now();
    this.deps.onStateChange?.(this.getSnapshot());
  }

  private scheduleDeltaEmit(): void {
    const elapsed = Date.now() - this.lastDeltaEmitAt;
    if (elapsed >= 70) {
      this.emitState();
      return;
    }
    if (this.deltaEmitTimer !== undefined) return;
    this.deltaEmitTimer = setTimeout(() => {
      this.deltaEmitTimer = undefined;
      if (!this.closed) this.emitState();
    }, 70 - elapsed);
  }

  private emitFramePreviewIfDue(frame: MaskedVisionFrame, force = false): void {
    if (!this.deps.onFramePreview || !frame.dataBase64) return;
    const now = Date.now();
    if (!force && this.lastPreviewEmitAt > 0 && now - this.lastPreviewEmitAt < 1_000) return;
    this.lastPreviewEmitAt = now;
    this.deps.onFramePreview(`data:${frame.mediaType || "image/jpeg"};base64,${frame.dataBase64}`);
  }

  setMicrophoneEnabled(enabled: boolean): ManualLiveStateSnapshot {
    if (this.closed || this.status !== "active") {
      this.microphoneEnabled = false;
      return this.getSnapshot();
    }
    const prev = this.microphoneEnabled;
    this.microphoneEnabled = Boolean(enabled);
    if (this.microphoneEnabled && !prev) {
      this.turnSeq += 1;
      this.seenWriteSignaturesInTurn.clear();
      this.recentRepeatableNavAt.clear();
      this.repeatableNavCountInTurn = 0;
      this.emittedToolInTurn = false;
      this.lastTurnStartedAt = Date.now();
      if (this.screenMode === "sharing" && Date.now() - this.lastFrameSentAt > 1_200) {
        void this.triggerFreshFrameCapture(true);
      }
    } else if (!this.microphoneEnabled && prev) {
      this.endAudio();
    }
    this.emitState();
    return this.getSnapshot();
  }

  sendAudioPcm16(base64Pcm16: string): boolean {
    if (
      this.closed ||
      this.status !== "active" ||
      !this.liveSession ||
      !this.microphoneEnabled ||
      !base64Pcm16
    ) {
      return false;
    }
    try {
      const bytes = base64ToUint8Array(base64Pcm16);
      const sampleCount = Math.floor(bytes.byteLength / 2);
      if (sampleCount <= 0) return false;
      const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, sampleCount);
      if (this.turnSeq === 0) {
        this.turnSeq = 1;
        this.seenWriteSignaturesInTurn.clear();
        this.recentRepeatableNavAt.clear();
        this.repeatableNavCountInTurn = 0;
      }
      return Boolean(
        this.liveSession.audio?.({
          samples: pcm,
          sampleRate: 16000,
          capturedAt: Date.now(),
        }),
      );
    } catch {
      return false;
    }
  }

  endAudio(): void {
    if (this.closed || !this.liveSession) return;
    try {
      this.liveSession.endAudio?.();
    } catch {
      // Best-effort endAudio signal.
    }
  }

  async start(): Promise<ManualLiveStateSnapshot> {
    if (this.closed) {
      throw domainError("ABORTED", "Live 会话已结束，请重新开启");
    }
    if (this.status === "connecting" || this.status === "active") {
      return this.getSnapshot();
    }

    const readiness = checkManualLiveReadiness(
      this.deps.config,
      this.deps.profiles,
      this.deps.fallbackProfile,
    );
    if (!readiness.ready) {
      if (readiness.reason === "disabled") {
        throw domainError(
          "INVALID_CONFIGURATION",
          "实时视频流模型已关闭，请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」或快捷设置中启用后再开启 Live。",
        );
      }
      if (readiness.reason === "unsupported_model") {
        throw domainError(
          "INVALID_CONFIGURATION",
          `模型「${readiness.model}」不支持 Gemini Live Interactions API，请改用 ${GEMINI_LIVE_1_MODEL} 或 ${GEMINI_LIVE_DUPLEX_1_MODEL}。`,
        );
      }
      throw domainError(
        "INVALID_CONFIGURATION",
        "未配置 Google Gemini API Key，请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」填写有效凭据后再开启 Live。",
      );
    }

    const resolved = readiness.resolved;
    const normalizedModel = normalizeGeminiModelId(readiness.model || GEMINI_LIVE_1_MODEL);

    this.model = normalizedModel;
    this.isDuplex = isLiveDuplexModel(normalizedModel);
    // Manual Live NEVER auto-enables the microphone; user explicitly clicks the Mic button.
    this.microphoneEnabled = false;
    this.turnPhase = "idle";
    this.startedAt = Date.now();
    this.lastTurnStartedAt = this.startedAt;
    this.status = "connecting";
    this.errorMessage = undefined;
    this.stopReason = undefined;
    this.secrets = [resolved.apiKey];
    this.emitState();

    const { baseUrl, wsUrl } = resolveLiveInteractionsUrls(resolved.baseUrl);
    const fetchImpl = this.deps.fetch ?? fetch;
    const interactionTools: LiveInteractionTool[] = this.deps.tools.map((tool) => {
      const sanitized = sanitizeToolSchema(tool.parameters);
      return {
        type: "function",
        name: tool.name,
        description: tool.description,
        ...(sanitized && typeof sanitized === "object"
          ? { parameters: sanitized as Record<string, unknown> }
          : {}),
      };
    });

    const setupTimeoutMs = this.deps.setupTimeoutMs ?? DEFAULT_SETUP_TIMEOUT_MS;
    const setupController = new AbortController();
    const abortSetupOnSession = () => setupController.abort(this.sessionController.signal.reason);
    this.sessionController.signal.addEventListener("abort", abortSetupOnSession, { once: true });
    const setupTimer = setTimeout(() => {
      setupController.abort(new Error("Gemini Live Interactions setup timed out"));
    }, setupTimeoutMs);

    try {
      const created = await createLiveInteraction({
        apiKey: resolved.apiKey,
        model: this.model,
        systemInstruction: `${this.deps.systemPrompt}\n\n${MANUAL_LIVE_SYSTEM_PROMPT_ADDENDUM}`,
        tools: interactionTools,
        mintAuthToken: true,
        baseUrl,
        fetch: fetchImpl,
        signal: setupController.signal,
      });
      this.secrets = [resolved.apiKey, created.authToken];

      if (this.closed || this.sessionController.signal.aborted) {
        await this.cleanupResources();
        if (this.stopReason !== "error" && this.stopReason !== "disconnected") {
          return this.getSnapshot();
        }
        throw domainError("ABORTED", "Live 会话已取消");
      }

      const activeEpoch = this.sessionEpoch;
      const frameIntervalMs = Math.max(50, this.deps.frameIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS);
      this.frameIntervalMs = frameIntervalMs;
      const provider = geminiLiveInteractions({
        interactionId: created.interactionId,
        model: this.model,
        ...(created.authToken ? { authToken: created.authToken } : {}),
        wsUrl,
        ...(this.deps.createWebSocket
          ? {
              openSocket: (url) =>
                wrapLiveWebSocketForInteractions(this.deps.createWebSocket!(url)),
            }
          : {}),
        encode: encodePreEncodedFrame,
        minFrameIntervalMs: frameIntervalMs,
        onAudioChunk: (dataBase64: string, streamId?: string) => {
          if (this.closed || activeEpoch !== this.sessionEpoch) return;
          if (this.turnPhase !== "tool") {
            this.turnPhase = "responding";
          }
          this.deps.onAudioChunk?.({
            dataBase64,
            sampleRate: 24000,
            ...(streamId ? { streamId } : {}),
          });
        },
        onRawEvent: (event: LiveInteractionEvent) => {
          this.captions.handleEvent(event);
          const usage = extractInteractionsUsage(event.usage);
          if (usage) {
            this.totalInputTokens = usage.inputTokens ?? this.totalInputTokens;
            this.totalOutputTokens = usage.outputTokens ?? this.totalOutputTokens;
            this.totalTokens = usage.totalTokens ?? this.totalTokens;
          }
        },
      });

      this.liveSession = await provider.connect((event) => {
        this.eventChain = this.eventChain
          .then(() => this.handleProviderEvent(event, activeEpoch))
          .catch((err) => {
            if (
              this.closed ||
              this.sessionController.signal.aborted ||
              activeEpoch !== this.sessionEpoch
            ) {
              return;
            }
            const safe = redactSecrets(
              err instanceof Error ? err.message : String(err),
              this.secrets,
            );
            void this.stop("error", safe);
          });
      }, setupController.signal);

      if (
        this.closed ||
        this.sessionController.signal.aborted ||
        activeEpoch !== this.sessionEpoch
      ) {
        await this.cleanupResources();
        if (this.stopReason !== "error" && this.stopReason !== "disconnected") {
          return this.getSnapshot();
        }
        throw domainError("ABORTED", "Live 会话已取消");
      }

      this.status = "active";
      this.turnPhase = "listening";
      this.emitState();
      if (this.screenMode === "sharing" && this.currentTarget?.documentId) {
        await this.startContinuousFramePump(activeEpoch, frameIntervalMs);
      }
      return this.getSnapshot();
    } catch (error) {
      if (
        (this.closed || this.sessionController.signal.aborted) &&
        this.stopReason !== "error" &&
        this.stopReason !== "disconnected"
      ) {
        await this.cleanupResources();
        return this.getSnapshot();
      }
      const safeMessage = redactSecrets(
        error instanceof Error ? error.message : "Live 连接失败",
        this.secrets,
      );
      if (!this.closed) {
        await this.stop("error", safeMessage);
      }
      throw domainError("PROVIDER_ERROR", safeMessage);
    } finally {
      clearTimeout(setupTimer);
      this.sessionController.signal.removeEventListener("abort", abortSetupOnSession);
    }
  }

  async sendText(text: string): Promise<ManualLiveStateSnapshot> {
    const trimmed = text.trim();
    if (!trimmed) {
      throw domainError("INVALID_MESSAGE", "消息内容不能为空");
    }
    if (this.closed || this.status !== "active" || !this.liveSession) {
      throw domainError("INVALID_CONFIGURATION", "当前未处于激活的 Live 会话中");
    }
    if (this.isDuplex) {
      throw domainError(
        "INVALID_CONFIGURATION",
        `${GEMINI_LIVE_DUPLEX_1_MODEL} 为全双工语音+看屏模型，不支持中途发送纯文字；请点击下方麦克风直接语音对话，或在设置中切换为 ${GEMINI_LIVE_1_MODEL}。`,
      );
    }

    // New user instruction begins a new turn: clear per-turn write deduplication map
    // so an intentional repeat request from the user is allowed.
    this.turnSeq += 1;
    this.seenWriteSignaturesInTurn.clear();
    this.recentRepeatableNavAt.clear();
    this.repeatableNavCountInTurn = 0;
    this.emittedToolInTurn = false;
    this.assistantText = "";
    this.lastCompletedMessageId = undefined;
    this.lastCompletedText = undefined;
    this.liveUserTranscript = "";
    this.turnPhase = "responding";
    this.lastTurnStartedAt = Date.now();
    this.emitState();

    let sentPaired = false;
    if (
      this.screenMode === "sharing" &&
      this.liveSession.pairedInput &&
      this.currentTarget?.documentId &&
      this.ensureCurrentTarget()
    ) {
      try {
        const frame = await this.deps.frameSource.captureOnce({
          tabId: this.currentTarget.tabId,
          documentId: this.currentTarget.documentId,
          jpegQuality: this.deps.config.jpegQuality,
          signal: this.sessionController.signal,
        });
        if (frame && !this.closed && !this.sessionController.signal.aborted) {
          await this.liveSession.video(
            toPreEncodedOpenDiveFrame(frame, this.frameStreamController.signal),
            trimmed,
          );
          this.framesSent += 1;
          this.lastFrameSentAt = Date.now();
          sentPaired = true;
          this.emitFramePreviewIfDue(frame);
          this.emitState();
        }
      } catch {
        // Fall through to text-only input if immediate frame capture failed.
      }
    }

    if (!sentPaired) {
      if (this.closed || !this.liveSession) {
        throw domainError("ABORTED", "Live 会话已关闭");
      }
      this.liveSession.text(trimmed);
    }
    return this.getSnapshot();
  }

  async stop(
    reason: ManualLiveStopReason = "user_stopped",
    errorMessage?: string,
  ): Promise<ManualLiveStateSnapshot> {
    this.clearPendingSilentTurnTimer();
    if (this.stoppingPromise) {
      return this.stoppingPromise;
    }
    this.stoppingPromise = this.performStop(reason, errorMessage);
    return this.stoppingPromise;
  }

  private async performStop(
    reason: ManualLiveStopReason,
    errorMessage?: string,
  ): Promise<ManualLiveStateSnapshot> {
    this.sessionEpoch += 1;
    this.closed = true;
    this.microphoneEnabled = false;
    this.awaitingApproval = false;
    this.turnPhase = "idle";
    this.assistantText = "";
    this.lastCompletedMessageId = undefined;
    this.lastCompletedText = undefined;
    this.liveUserTranscript = "";
    if (this.deltaEmitTimer !== undefined) {
      clearTimeout(this.deltaEmitTimer);
      this.deltaEmitTimer = undefined;
    }
    this.status = "stopping";
    this.stopReason = reason;
    if (reason === "error" || reason === "disconnected") {
      if (errorMessage) {
        this.errorMessage = redactSecrets(errorMessage, this.secrets);
      }
    } else {
      this.errorMessage = undefined;
    }
    this.deps.onAudioInterrupt?.();
    this.emitState();

    await this.cleanupResources();

    this.status = reason === "error" || reason === "disconnected" ? "error" : "idle";
    this.emitState();
    return this.getSnapshot();
  }

  private async cleanupResources(): Promise<void> {
    this.clearPendingFrameTimers();
    this.pumpGeneration += 1;
    try {
      this.framePumpAbort?.abort(new DOMException("Live session stopped", "AbortError"));
    } catch {
      // Ignore abort errors.
    }
    this.framePumpAbort = undefined;
    this.frameStreamController.abort(new DOMException("Live session stopped", "AbortError"));
    this.sessionController.abort(new DOMException("Live session stopped", "AbortError"));

    const session = this.liveSession;
    this.liveSession = undefined;
    try {
      session?.close();
    } catch {
      // Ignore close failures during teardown.
    }

    const sub = this.frameSub;
    this.frameSub = undefined;
    await sub?.close().catch(() => undefined);
    await this.framePumpPromise?.catch(() => undefined);
    this.framePumpPromise = undefined;

    if (this.deps.frameSource.dispose) {
      await this.deps.frameSource.dispose().catch(() => undefined);
    } else {
      this.deps.frameSource.invalidate("session-disposed");
    }
  }

  private async startContinuousFramePump(
    activeEpoch: number,
    frameIntervalMs: number,
  ): Promise<void> {
    const activeTarget = this.currentTarget;
    if (
      !this.deps.frameSource.openStream ||
      this.screenMode !== "sharing" ||
      !activeTarget?.documentId ||
      this.closed
    ) {
      return;
    }
    const pumpGen = ++this.pumpGeneration;
    const pumpAbort = new AbortController();
    this.framePumpAbort = pumpAbort;
    const onRootAbort = () => {
      pumpAbort.abort(this.frameStreamController.signal.reason);
    };
    if (this.frameStreamController.signal.aborted) {
      pumpAbort.abort(this.frameStreamController.signal.reason);
    } else {
      this.frameStreamController.signal.addEventListener("abort", onRootAbort, { once: true });
    }

    const boundTabId = activeTarget.tabId;
    const boundDocumentId = activeTarget.documentId;
    this.frameSub = await this.deps.frameSource.openStream({
      tabId: boundTabId,
      documentId: boundDocumentId,
      maxFps: 1,
      idleFps: 1,
      jpegQuality: this.deps.config.jpegQuality,
      maxWidth: 1280,
      signal: pumpAbort.signal,
    });
    const sub = this.frameSub;
    this.framePumpPromise = (async () => {
      let lastObservedEpoch = 0;
      const minGapMs = Math.max(40, frameIntervalMs - 50);
      try {
        for await (const frame of sub) {
          if (
            this.closed ||
            this.screenMode !== "sharing" ||
            pumpAbort.signal.aborted ||
            this.frameStreamController.signal.aborted ||
            activeEpoch !== this.sessionEpoch ||
            pumpGen !== this.pumpGeneration
          ) {
            break;
          }
          if (
            !this.currentTarget ||
            this.currentTarget.tabId !== boundTabId ||
            this.currentTarget.documentId !== boundDocumentId
          ) {
            break;
          }
          if (!this.ensureCurrentTarget()) {
            // Do not kill the Live session; let navigation recovery or pauseScreenSharing handle it.
            break;
          }
          if (lastObservedEpoch === 0) lastObservedEpoch = frame.epoch;
          if (frame.epoch < lastObservedEpoch) continue;
          lastObservedEpoch = frame.epoch;

          const now = Date.now();
          const cooldownWait =
            !frame.salient && now < this.selfActionCooldownUntil
              ? this.selfActionCooldownUntil - now
              : 0;
          const gapWait =
            this.lastFrameSentAt > 0 && now - this.lastFrameSentAt < minGapMs
              ? minGapMs - (now - this.lastFrameSentAt)
              : 0;
          const deferMs = Math.max(cooldownWait, gapWait);
          if (deferMs > 0) {
            // Never drop a post-action / throttled frame: buffer the latest frame and flush it
            // immediately once cooldown & min-gap elapse so Gemini never stays stuck on stale pixels.
            this.schedulePendingFrameFlush(frame, activeEpoch, deferMs);
            continue;
          }

          if (!this.liveSession || this.closed || activeEpoch !== this.sessionEpoch) break;
          await this.deliverFrame(frame, activeEpoch, this.framesSent === 0);
        }
      } catch (err) {
        if (
          !this.closed &&
          this.screenMode === "sharing" &&
          !pumpAbort.signal.aborted &&
          !this.frameStreamController.signal.aborted &&
          activeEpoch === this.sessionEpoch &&
          pumpGen === this.pumpGeneration
        ) {
          const safe = redactSecrets(
            err instanceof Error ? err.message : "画面流异常中断，已暂停看屏",
            this.secrets,
          );
          this.pauseScreenSharing("stream_interrupted", this.currentTarget?.url, this.pageTitle);
          this.errorMessage = safe;
          this.emitState();
        }
        return;
      } finally {
        this.frameStreamController.signal.removeEventListener("abort", onRootAbort);
      }
      if (
        this.closed ||
        this.screenMode !== "sharing" ||
        pumpAbort.signal.aborted ||
        this.frameStreamController.signal.aborted ||
        activeEpoch !== this.sessionEpoch ||
        pumpGen !== this.pumpGeneration
      ) {
        return;
      }
      // If the tab navigated to a new page, wait briefly for the new document to register and
      // seamlessly reopen the frame stream instead of killing the Live session.
      const docStale =
        Boolean(this.deps.isDocumentCurrent) &&
        Boolean(boundDocumentId) &&
        !this.deps.isDocumentCurrent!(boundTabId, boundDocumentId);
      if (docStale || Date.now() < this.navigationGraceUntil) {
        const deadline = Math.max(Date.now() + 8_000, this.navigationGraceUntil);
        while (
          Date.now() < deadline &&
          !this.closed &&
          this.screenMode === "sharing" &&
          !this.frameStreamController.signal.aborted &&
          activeEpoch === this.sessionEpoch &&
          pumpGen === this.pumpGeneration
        ) {
          if (this.tryRebindCurrentTarget()) {
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      // If the frame subscription ended unexpectedly while still in sharing mode, pause screen
      // sharing cleanly instead of leaving UI falsely claiming frames are streaming or killing WS.
      if (
        !this.closed &&
        this.screenMode === "sharing" &&
        !pumpAbort.signal.aborted &&
        !this.frameStreamController.signal.aborted &&
        activeEpoch === this.sessionEpoch &&
        pumpGen === this.pumpGeneration
      ) {
        this.pauseScreenSharing("stream_interrupted", this.currentTarget?.url, this.pageTitle);
      }
    })();
  }

  private async handleProviderEvent(event: ProviderEvent, activeEpoch: number): Promise<void> {
    if (this.closed || this.sessionController.signal.aborted || activeEpoch !== this.sessionEpoch) {
      return;
    }

    if (event.type === "error") {
      const rawError = event.error instanceof Error ? event.error.message : String(event.error);
      const safeMessage = redactSecrets(rawError, this.secrets);
      await this.stop("disconnected", safeMessage);
      return;
    }

    if (event.type === "interrupted") {
      this.clearPendingSilentTurnTimer();
      const partialContent = this.assistantText.trim();
      this.assistantText = "";
      this.emittedToolInTurn = false;
      this.turnPhase = "listening";
      this.deps.onAudioInterrupt?.();
      if (partialContent.length >= 12) {
        const interruptedAt = Date.now();
        const interruptedMsg: CanonicalMessage = CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId: this.conversationId,
          role: "assistant",
          content: `${partialContent}\n\n[interrupted]`,
          toolCallIds: [],
          createdAt: interruptedAt,
          updatedAt: interruptedAt,
        });
        await this.deps.checkpoint({
          type: "assistant",
          message: interruptedMsg,
          estimatedPromptTokens: this.totalInputTokens ?? 0,
          durationMs: Math.max(0, interruptedAt - this.lastTurnStartedAt),
        });
        this.lastCompletedMessageId = interruptedMsg.id;
        this.lastCompletedText = interruptedMsg.content;
      }
      await this.deps.onTurnActivity?.("idle");
      this.emitState();
      return;
    }

    if (event.type === "cancel") {
      for (const id of event.ids) this.cancelledIds.add(id);
      return;
    }

    if (event.type === "transcript") {
      const startingUtterance = this.liveUserTranscript.trim().length === 0;
      if (this.turnSeq === 0) {
        this.turnSeq = 1;
        this.seenWriteSignaturesInTurn.clear();
        this.recentRepeatableNavAt.clear();
        this.repeatableNavCountInTurn = 0;
      }
      this.liveUserTranscript += event.text;
      if (
        startingUtterance &&
        this.screenMode === "sharing" &&
        Date.now() - this.lastFrameSentAt > 1_500
      ) {
        void this.triggerFreshFrameCapture(true);
      }
      this.scheduleDeltaEmit();
      return;
    }

    if (event.type === "text") {
      this.clearPendingSilentTurnTimer();
      if (this.liveUserTranscript.trim()) {
        const spoken = this.liveUserTranscript.trim();
        this.liveUserTranscript = "";
        await this.deps.onUserSpeechTranscript?.(spoken).catch(() => undefined);
      }
      this.turnPhase = "responding";
      this.lastCompletedMessageId = undefined;
      this.lastCompletedText = undefined;
      this.assistantText += event.text;
      this.scheduleDeltaEmit();
      return;
    }

    if (event.type === "toolCall") {
      this.clearPendingSilentTurnTimer();
      if (this.liveUserTranscript.trim()) {
        const spoken = this.liveUserTranscript.trim();
        this.liveUserTranscript = "";
        await this.deps.onUserSpeechTranscript?.(spoken).catch(() => undefined);
      }
      this.turnPhase = "tool";
      this.emitState();
      await this.handleToolCall(event.call, activeEpoch);
      if (!this.closed && activeEpoch === this.sessionEpoch) {
        this.turnPhase = "responding";
        this.emitState();
      }
      return;
    }

    if (event.type === "turnComplete") {
      if (this.closed || activeEpoch !== this.sessionEpoch) return;
      if (this.liveUserTranscript.trim()) {
        const spoken = this.liveUserTranscript.trim();
        this.liveUserTranscript = "";
        await this.deps.onUserSpeechTranscript?.(spoken).catch(() => undefined);
      }
      const fallbackCaption = this.captions.rows
        .filter((row) => row.source === "model")
        .map((row) => row.text.trim())
        .filter(Boolean)
        .join("\n");
      const content = this.assistantText.trim() || (this.emittedToolInTurn ? "" : fallbackCaption);
      const finalizeTurn = async () => {
        if (this.closed || activeEpoch !== this.sessionEpoch) return;
        this.turnsCompleted += 1;
        this.assistantText = "";
        this.emittedToolInTurn = false;
        this.turnPhase = "listening";

        let completedMsgId: CanonicalMessage["id"] | undefined;
        if (content) {
          const doneAt = Date.now();
          const assistantMsg: CanonicalMessage = CanonicalMessageSchema.parse({
            id: createId("message"),
            conversationId: this.conversationId,
            role: "assistant",
            content,
            toolCallIds: [],
            createdAt: doneAt,
            updatedAt: doneAt,
          });
          await this.deps.checkpoint({
            type: "assistant",
            message: assistantMsg,
            ...(this.totalTokens !== null
              ? {
                  usage: {
                    inputTokens: this.totalInputTokens,
                    outputTokens: this.totalOutputTokens,
                    totalTokens: this.totalTokens,
                  },
                }
              : {}),
            estimatedPromptTokens: this.totalInputTokens ?? 0,
            durationMs: Math.max(0, doneAt - this.lastTurnStartedAt),
          });
          this.lastCompletedMessageId = assistantMsg.id;
          this.lastCompletedText = content;
          completedMsgId = assistantMsg.id;
        }
        await this.deps.onTurnActivity?.("idle");
        this.emitState();
        void Promise.resolve(
          this.deps.onTurnCompleted?.({
            turnsCompleted: this.turnsCompleted,
            ...(completedMsgId ? { messageId: completedMsgId } : {}),
          }),
        ).catch(() => undefined);
      };

      // Gemini Live frequently emits an empty intermediate turnComplete between chained tool
      // calls before speaking or invoking the next tool. Defer silent post-tool turn completion
      // briefly so follow-up tool calls / text cancel it instead of prematurely marking the turn idle.
      if (!content && this.emittedToolInTurn) {
        this.clearPendingSilentTurnTimer();
        this.pendingSilentTurnTimer = setTimeout(() => {
          this.pendingSilentTurnTimer = undefined;
          void finalizeTurn().catch(() => undefined);
        }, 1_600);
        return;
      }
      this.clearPendingSilentTurnTimer();
      await finalizeTurn();
    }
  }

  private async handleToolCall(
    wireCall: { id: string; name: string; args: Record<string, unknown> },
    activeEpoch: number,
  ): Promise<void> {
    if (this.closed || this.sessionController.signal.aborted || activeEpoch !== this.sessionEpoch) {
      return;
    }
    const wireId = wireCall.id?.trim() || createId("tool");
    const name = wireCall.name?.trim() ?? "";
    const args = wireCall.args ?? {};

    if (this.cancelledIds.has(wireId)) {
      return;
    }

    // Never execute tools before the user has sent an explicit instruction in this Live session
    // (prevents prompt-injection or unsolicited page-triggered actions during initial frame stream).
    if (this.turnSeq === 0) {
      if (!this.closed && activeEpoch === this.sessionEpoch) {
        this.liveSession?.respond(
          { id: wireId, name, args },
          {
            error:
              "awaiting_user_instruction: do not execute tools before the user sends a text instruction",
          },
        );
      }
      return;
    }

    // Deduplicate identical call_id deliveries immediately.
    if (this.seenWireCallIds.has(wireId)) {
      this.duplicateToolCallsSkipped += 1;
      this.emitState();
      return;
    }
    this.seenWireCallIds.add(wireId);

    const def = this.toolMap.get(name);
    if (!def) {
      if (!this.closed && activeEpoch === this.sessionEpoch) {
        this.liveSession?.respond({ id: wireId, name, args }, { error: "unknown_tool" });
      }
      return;
    }

    // Page-scoped tools require an active http(s) webpage target; browser/web tools (such as
    // browser_tab_open, switch_tab, browser_tabs_list, web_search, fetch_url) remain available
    // even in pure-chat ("unbound") or paused-screen-share ("paused") Live sessions.
    if (def.capability.scope === "page" && !this.ensureCurrentTarget()) {
      if (!this.closed && activeEpoch === this.sessionEpoch) {
        this.liveSession?.respond(
          { id: wireId, name: def.name, args },
          {
            error: `no_active_webpage: Live is currently in "${this.screenMode}" mode with no ordinary http(s) webpage attached. Call browser_tab_open({ url }) if browser control is enabled (Live will automatically attach screen sharing to it), ask the user to switch to a regular webpage tab, or answer directly without page DOM tools.`,
          },
        );
      }
      return;
    }

    // Real-world Gemini Live 1 safeguard: subsequent video frames during the same user
    // instruction can cause Gemini Live 1 to re-emit the exact same page-write tool with
    // identical args under a NEW call_id. Block duplicate non-read writes within the same turn,
    // while allowing repeatable viewport navigation / pacing tools (scroll, wait, PageDown/ArrowDown)
    // with short debounce + per-turn loop cap so continuous browsing & narration works smoothly.
    const isMutatingTool = def.capability.effect !== "read";
    if (isMutatingTool) {
      const signature = buildLiveToolSignature(def.name, args);
      if (isRepeatableLiveNavigationTool(def.name, args)) {
        const nowMs = Date.now();
        const lastAt = this.recentRepeatableNavAt.get(signature) ?? 0;
        if (nowMs - lastAt < REPEATABLE_NAV_DEBOUNCE_MS) {
          this.duplicateToolCallsSkipped += 1;
          this.emitState();
          if (!this.closed && activeEpoch === this.sessionEpoch) {
            this.liveSession?.respond(
              { id: wireId, name: def.name, args },
              {
                output: "duplicate_nav_debounced",
                message:
                  "This navigation step was just executed milliseconds ago. Observe the updated viewport before scrolling again.",
              },
            );
          }
          return;
        }
        if (this.repeatableNavCountInTurn >= MAX_REPEATABLE_NAV_CALLS_PER_TURN) {
          if (!this.closed && activeEpoch === this.sessionEpoch) {
            this.liveSession?.respond(
              { id: wireId, name: def.name, args },
              {
                output: "browsing_step_limit_reached",
                message: `Reached the per-turn continuous browsing safety limit (${MAX_REPEATABLE_NAV_CALLS_PER_TURN} steps). Summarize what you have browsed so far and ask the user if they want to continue.`,
              },
            );
          }
          return;
        }
        this.recentRepeatableNavAt.set(signature, nowMs);
        this.repeatableNavCountInTurn += 1;
      } else {
        if (this.seenWriteSignaturesInTurn.has(signature)) {
          this.duplicateToolCallsSkipped += 1;
          this.emitState();
          if (!this.closed && activeEpoch === this.sessionEpoch) {
            this.liveSession?.respond(
              { id: wireId, name: def.name, args },
              {
                output: "duplicate_write_skipped",
                alreadyExecuted: true,
                message:
                  "This exact write action was already executed for the current user instruction. Inspect the current screen and proceed without repeating it.",
              },
            );
          }
          return;
        }
        this.seenWriteSignaturesInTurn.set(signature, wireId);
      }
    }

    const now = Date.now();
    const callId = /^tool_[0-9a-f-]{36}$/iu.test(wireId) ? wireId : createId("tool");
    const digest = await toolDefinitionDigest(def);

    if (
      this.closed ||
      this.sessionController.signal.aborted ||
      activeEpoch !== this.sessionEpoch ||
      this.cancelledIds.has(wireId)
    ) {
      return;
    }

    const call = ToolCallSchema.parse({
      id: callId,
      runId: this.runId,
      name: def.name,
      arguments: args,
      capability: def.capability,
      definitionDigest: digest,
      status: "planned",
      idempotencyKey: `${this.runId}:${callId}`,
      createdAt: now,
      updatedAt: now,
    });

    this.emittedToolInTurn = true;
    // Only flush pre-tool text into the tool-call bubble when it terminates on a sentence
    // boundary; otherwise keep accumulating in `assistantText` so mid-sentence phrases
    // (e.g. "《poker" + toolCall + "face》") never split across two chat bubbles.
    const trimmedPreText = this.assistantText.trim();
    const shouldFlushPreText =
      trimmedPreText.length > 0 && /[。！？.!?\n：:]$/u.test(trimmedPreText);
    const assistantCallMsg: CanonicalMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: this.conversationId,
      role: "assistant",
      content: shouldFlushPreText ? trimmedPreText : "",
      toolCallIds: [call.id],
      toolCalls: [
        {
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          status: "planned",
        },
      ],
      createdAt: now,
      updatedAt: now,
    });
    if (shouldFlushPreText) {
      this.assistantText = "";
    }

    await this.deps.checkpoint({
      type: "assistant",
      message: assistantCallMsg,
      ...(this.totalTokens !== null
        ? {
            usage: {
              inputTokens: this.totalInputTokens,
              outputTokens: this.totalOutputTokens,
              totalTokens: this.totalTokens,
            },
          }
        : {}),
      estimatedPromptTokens: this.totalInputTokens ?? 0,
      durationMs: Math.max(0, now - this.lastTurnStartedAt),
    });

    if (
      this.closed ||
      this.sessionController.signal.aborted ||
      activeEpoch !== this.sessionEpoch ||
      this.cancelledIds.has(wireId)
    ) {
      return;
    }

    await this.deps.checkpoint({ type: "tool-planned", call });

    const cooldownMs = this.deps.selfActionCooldownMs ?? DEFAULT_SELF_ACTION_COOLDOWN_MS;
    const toolStart = Date.now();
    this.selfActionCooldownUntil = toolStart + cooldownMs;
    if (
      def.name === "navigate" ||
      def.name === "go_back" ||
      def.name === "browser_tab_open" ||
      def.name === "switch_tab" ||
      def.name === "click_element" ||
      def.name === "click_at" ||
      def.name === "press_key"
    ) {
      this.navigationGraceUntil = Math.max(this.navigationGraceUntil, toolStart + 12_000);
    }

    let outcome: ManualLiveToolOutcome;
    try {
      outcome = await this.deps.dispatchToolCall(call, def, this.sessionController.signal);
    } catch (error) {
      if (
        this.closed ||
        this.sessionController.signal.aborted ||
        activeEpoch !== this.sessionEpoch
      ) {
        return;
      }
      outcome = {
        ok: false,
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }

    this.selfActionCooldownUntil = Date.now() + cooldownMs;
    this.toolCallsExecuted += 1;
    this.tryRebindCurrentTarget();

    const doneAt = Date.now();
    const contentText = outcome.observation ?? outcome.errorMessage ?? "";
    const toolMsg: CanonicalMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: this.conversationId,
      role: "tool",
      content: contentText,
      toolResult: {
        toolCallId: call.id,
        name: call.name,
        result: contentText,
        outputTrust: def.runtime.outputTrust ?? "page",
        ...(outcome.observationTrust ? { observationTrust: outcome.observationTrust } : {}),
        status: outcome.ok ? "completed" : "failed",
        durationMs: Math.max(0, doneAt - toolStart),
      },
      toolCallIds: [call.id],
      artifactIds: outcome.artifactIds ?? [],
      modelArtifactIds: outcome.modelArtifactIds ?? [],
      createdAt: doneAt,
      updatedAt: doneAt,
    });

    await this.deps.checkpoint({
      type: "tool-result",
      call,
      message: toolMsg,
      result: outcome.ok
        ? {
            ok: true,
            observation: outcome.observation ?? "ok",
            ...(outcome.observationTrust ? { observationTrust: outcome.observationTrust } : {}),
            ...(outcome.artifactIds ? { artifactIds: outcome.artifactIds } : {}),
            ...(outcome.modelArtifactIds ? { modelArtifactIds: outcome.modelArtifactIds } : {}),
          }
        : {
            ok: false,
            error: domainError("INTERNAL", outcome.errorMessage ?? "tool_failed"),
          },
      durationMs: Math.max(0, doneAt - toolStart),
    });

    this.emitState();

    // For scroll actions, briefly let smooth scrolling settle and push a fresh post-scroll frame
    // BEFORE sending function_result so Gemini Live immediately sees the newly revealed content
    // instead of staring at stale pre-scroll pixels.
    if (
      outcome.ok &&
      def.name === "scroll" &&
      !outcome.inlineImage &&
      this.screenMode === "sharing" &&
      this.currentTarget?.documentId &&
      !this.closed &&
      !this.sessionController.signal.aborted &&
      activeEpoch === this.sessionEpoch
    ) {
      const settleMs = Math.min(260, Math.max(40, Math.round(cooldownMs * 0.26)));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, settleMs);
        this.sessionController.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      if (
        !this.closed &&
        !this.sessionController.signal.aborted &&
        activeEpoch === this.sessionEpoch
      ) {
        await this.triggerFreshFrameCapture(true);
      }
    }

    // Schedule a settled post-action visual refresh for page-mutating / scroll / navigation tools
    // so the model always sees the exact final viewport even if smooth scroll finishes after cooldown.
    if (
      outcome.ok &&
      (def.capability.effect !== "read" ||
        def.name === "scroll" ||
        def.name === "navigate" ||
        def.name === "go_back")
    ) {
      this.schedulePostActionFrameRefresh(doneAt, activeEpoch);
    }

    // Never send a late function_result after stop, disconnect, or epoch change.
    if (
      !this.closed &&
      !this.sessionController.signal.aborted &&
      activeEpoch === this.sessionEpoch
    ) {
      // If a visual inspection tool (e.g. Level 1 take_screenshot({ area: "region" })) produced
      // a zoomed/annotated image, push it directly into the live stream right before responding so
      // Gemini Live sees the magnified region immediately without waiting for the next 1 FPS frame.
      if (outcome.ok && outcome.inlineImage && this.liveSession) {
        try {
          const img = outcome.inlineImage;
          const inlineFrame: MaskedVisionFrame = {
            frameId: Date.now(),
            epoch: activeEpoch,
            tabId: this.currentTarget?.tabId ?? 0,
            documentId: this.currentTarget?.documentId ?? "inline",
            capturedAt: Date.now(),
            viewportWidth: img.width,
            viewportHeight: img.height,
            mediaType: img.mediaType,
            dataBase64: img.dataBase64,
            bytes: Math.floor((img.dataBase64.length * 3) / 4),
            changedAreaRatio: 1,
            salient: true,
          };
          this.selfActionCooldownUntil = Math.max(this.selfActionCooldownUntil, Date.now() + 2_200);
          await this.liveSession.video(
            toPreEncodedOpenDiveFrame(inlineFrame, this.sessionController.signal),
          );
          this.framesSent += 1;
          this.lastFrameSentAt = Date.now();
          this.deps.onFramePreview?.(`data:${img.mediaType};base64,${img.dataBase64}`);
        } catch {
          // Best-effort inline image push; fall back to text observation.
        }
      }
      this.liveSession?.respond(
        { id: wireId, name: call.name, args: call.arguments },
        outcome.ok
          ? { output: outcome.observation ?? "ok" }
          : { error: outcome.errorMessage ?? (outcome.rejected ? "user_rejected" : "tool_failed") },
      );
    }
  }
}
