import { deriveConversationActivity } from "@duoflow/agent-core";
import {
  type AgentContextReference,
  type CanonicalMessage,
  type CanonicalToolCall,
  type ConversationActivityState,
  DEFAULT_STARTER_TEMPLATES,
  type RunStatus,
  type StarterTemplate,
} from "@duoflow/contracts";
import {
  ArrowDown,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CornerUpLeft,
  Download,
  Eye,
  GitFork,
  Globe,
  Image as ImageIcon,
  Link2,
  Paperclip,
  Pencil,
  Quote,
  RefreshCw,
  RotateCcw,
  Square,
} from "lucide-react";
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { normalizeSelectionText } from "../../platform/page-selection";
import type { ResolvedArtifact } from "../artifacts/service";
import { SpeechPlaybackButtons } from "../audio/SpeechPlaybackButtons";
import type { SpeechPlaybackController } from "../audio/use-speech-playback";
import {
  extractSkillDraftFromToolResult,
  SkillDraftCard,
  type SkillDraftCardData,
} from "../skill-recording/SkillDraftCard";
import {
  CompactionBoundaryMarker,
  CompactionFeedback,
  type CompactionFeedbackState,
  ContextSummaryCard,
} from "./CompactionFeedback";
import { copyText } from "./conversation-download";
import { presentError } from "./error-presentation";
import {
  providerOnboardingAction,
  providerOnboardingHint,
  providerOnboardingPermissions,
  providerOnboardingTitle,
} from "./provider-onboarding";
import { SafeMarkdown } from "./SafeMarkdown";
import { StarterTemplatesDialog } from "./StarterTemplatesDialog";
import { starterTemplateVisual } from "./starter-template-visual";
import { Trace } from "./Trace";
import { UserInputCard, type UserInputChange } from "./UserInputCard";

const MESSAGE_RENDER_BATCH = 100;
/** Upper bound for the per-conversation scroll memory; visited conversations are otherwise unbounded. */
const MAX_CONVERSATION_SCROLL_STATES = 64;
const CONVERSATION_SCROLL_STORAGE_KEY = "duoflow:conversation-scroll-positions:v1";

interface ConversationScrollState {
  scrollTop: number;
  following: boolean;
}

function loadPersistedScrollStates(): Map<string, ConversationScrollState> {
  const states = new Map<string, ConversationScrollState>();
  if (typeof window === "undefined") return states;
  try {
    const raw = window.sessionStorage?.getItem(CONVERSATION_SCROLL_STORAGE_KEY);
    if (!raw) return states;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return states;
    for (const entry of parsed) {
      if (
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        entry[0] &&
        entry[0] !== "default" &&
        entry[1] &&
        typeof entry[1] === "object"
      ) {
        const record = entry[1] as { scrollTop?: unknown; following?: unknown };
        if (
          typeof record.scrollTop === "number" &&
          Number.isFinite(record.scrollTop) &&
          record.scrollTop >= 0 &&
          typeof record.following === "boolean"
        ) {
          states.set(entry[0], { scrollTop: record.scrollTop, following: record.following });
        }
      }
    }
  } catch {
    // Ignore storage read failures in restricted environments.
  }
  return states;
}

function persistScrollStates(states: Map<string, ConversationScrollState>): void {
  if (typeof window === "undefined") return;
  try {
    const entries = [...states.entries()]
      .filter(([key]) => key !== "default")
      .slice(-MAX_CONVERSATION_SCROLL_STATES);
    window.sessionStorage?.setItem(CONVERSATION_SCROLL_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota or access errors.
  }
}
const SHORT_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export type MessageActionResult = Promise<boolean | undefined> | boolean | undefined;

function scrollMessageListToBottom(boundary: HTMLElement, smooth: boolean): void {
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (smooth && !reducedMotion && typeof boundary.scrollTo === "function") {
    boundary.scrollTo({ top: boundary.scrollHeight, behavior: "smooth" });
  } else {
    boundary.scrollTop = boundary.scrollHeight;
  }
}

import { toolOutputSourceLabel } from "./tool-presentation";

function formatSkillRecordingUserSummary(content: string): string | null {
  const continueMatch = content
    .trim()
    .match(/^我已完成网页演示教学并希望你照此继续完成剩余项（目标：(.+?)，共\s*(\d+)\s*步）。/u);
  if (continueMatch) {
    const [, goal, count] = continueMatch;
    return `演示完毕，继续执行剩余项：${goal}（共 ${count} 步）`;
  }
  const match = content.trim().match(/^我已完成网页演示教学（目标：(.+?)，共\s*(\d+)\s*步）。/u);
  if (!match) return null;
  const [, goal, count] = match;
  return `已完成演示教学：${goal}（共 ${count} 步）`;
}

function formatUserInputAnswerSummary(
  content: string,
  t: ReturnType<typeof useI18n>["t"],
): string | null {
  const trimmed = content.trim();
  if (
    !trimmed.startsWith("{") ||
    !trimmed.includes('"requestId"') ||
    !trimmed.includes('"answers"')
  ) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      requestId?: unknown;
      answers?: Record<string, unknown>;
    };
    if (
      typeof parsed.requestId !== "string" ||
      !parsed.answers ||
      typeof parsed.answers !== "object" ||
      Array.isArray(parsed.answers)
    ) {
      return null;
    }
    const entries = Object.entries(parsed.answers);
    const hasProtectedFill = entries.some(
      ([, v]) =>
        typeof v === "object" &&
        v !== null &&
        "filled" in v &&
        (v as { filled?: unknown }).filled === true,
    );
    return hasProtectedFill
      ? t("chat.userInputProtectedSubmitted", { count: entries.length })
      : t("chat.userInputSubmitted", { count: entries.length });
  } catch {
    return null;
  }
}

function formatMessageTime(timestamp: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatConversationProgressElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1_000));
  if (seconds >= 3_600)
    return `${Math.floor(seconds / 3_600)}小时${Math.floor((seconds % 3_600) / 60)}分`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
  return `${seconds}秒`;
}

/**
 * Owns the 1s elapsed-time ticker in isolation so `MessageList` does not re-render every second
 * while an Agent run is active.
 */
function ConversationProgressElapsed({
  startedAt,
  runStartedAt,
  compact,
  label,
}: {
  startedAt: number;
  runStartedAt?: number | undefined;
  compact: boolean;
  label: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  const anchor = compact && runStartedAt !== undefined ? runStartedAt : startedAt;
  useEffect(() => {
    void anchor;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [anchor]);
  return (
    <time>
      {label} {formatConversationProgressElapsed(Math.max(0, now - anchor))}
    </time>
  );
}

function shouldShowAssistantTrace(message: CanonicalMessage, streaming: boolean): boolean {
  return (
    streaming ||
    Boolean(message.reasoning?.trim()) ||
    Boolean(message.toolCalls?.length) ||
    Boolean(message.traceError) ||
    Boolean(message.incompleteReason) ||
    message.runOutcome === "aborted" ||
    message.runOutcome === "error" ||
    message.runOutcome === "limit"
  );
}

interface RenderMessage {
  message: CanonicalMessage;
  toolResults: CanonicalMessage[];
}

function projectMessagesForDisplay(messages: CanonicalMessage[]): RenderMessage[] {
  const projected: RenderMessage[] = [];
  for (const message of messages) {
    if (
      message.role === "system" &&
      message.kind !== "notice" &&
      message.contextSummary === undefined
    ) {
      continue;
    }
    const providerCallId = message.toolResult?.toolCallId;
    if (message.role === "tool" && providerCallId !== undefined) {
      let owner: RenderMessage | undefined;
      for (let index = projected.length - 1; index >= 0; index -= 1) {
        const candidate = projected[index];
        if (
          candidate?.message.role === "assistant" &&
          candidate.message.toolCalls?.some(({ id }) => id === providerCallId)
        ) {
          owner = candidate;
          break;
        }
      }
      if (owner) {
        owner.toolResults.push(message);
        continue;
      }
    }
    projected.push({ message, toolResults: [] });
  }
  return projected;
}

/**
 * One complete Agent reply spans several persisted assistant messages — one per model round
 * (thinking/tool rounds plus the final text round). The reply presents as one unit: the
 * "Agent" speaker marks the first step, and the persistent actions+time bar renders once,
 * after the reply's last step (even when that step is trace/error-only), with copy reading
 * the whole reply. Boundaries follow the real transcript data: a user message starts a new
 * reply, an assistant message carrying a terminal `runOutcome` ends one (each run stamps its
 * last step), and replies whose steps never produce text keep no action bar.
 */
interface ReplyPresentation {
  speakerIds: ReadonlySet<string>;
  stepsByBarId: ReadonlyMap<string, CanonicalMessage[]>;
}

function deriveReplyPresentation(
  messages: CanonicalMessage[],
  streamingAssistantId?: string,
): ReplyPresentation {
  const speakerIds = new Set<string>();
  const stepsByBarId = new Map<string, CanonicalMessage[]>();
  let steps: CanonicalMessage[] = [];
  const settle = () => {
    const last = steps.at(-1);
    if (!last) return;
    speakerIds.add(steps[0]!.id);
    const activeReply =
      streamingAssistantId !== undefined &&
      last.runOutcome === undefined &&
      steps.some((step) => step.id === streamingAssistantId);
    if (!activeReply && steps.some((step) => step.content.trim())) {
      stepsByBarId.set(last.id, steps);
    }
    steps = [];
  };
  for (const message of messages) {
    if (message.role === "user" && message.kind !== "background-tab-outcome") settle();
    else if (message.role === "assistant") {
      steps.push(message);
      // runOutcome is the per-run terminal marker; never merge independent replies across it.
      if (message.runOutcome !== undefined) settle();
    }
    // tool entries fold into their step; notices and background outcomes interleave without
    // cutting the active reply.
  }
  settle();
  return { speakerIds, stepsByBarId };
}

function replyCopyText(steps: readonly CanonicalMessage[]): string {
  return steps
    .map((step) => step.content.trim())
    .filter(Boolean)
    .join("\n\n");
}

function MessageContentParagraph({ children }: { children?: ReactNode }) {
  return <p className="wa-message-content">{children}</p>;
}

const ASSISTANT_MARKDOWN_COMPONENTS = { p: MessageContentParagraph };

/** Streaming UI re-renders are throttled to this cadence; idle messages parse once. */
const STREAM_CONTENT_SYNC_INTERVAL_MS = 250;

const CollapsibleAssistantContent = memo(
  function CollapsibleAssistantContent({
    message,
    streaming,
    onToggle,
  }: {
    message: CanonicalMessage;
    streaming: boolean;
    onToggle?: ((message: CanonicalMessage, collapsed: boolean) => MessageActionResult) | undefined;
  }) {
    const contentRef = useRef<HTMLDivElement>(null);
    const [long, setLong] = useState(false);
    const [collapsed, setCollapsed] = useState(message.collapsed ?? true);
    const [contentHeight, setContentHeight] = useState(0);
    /** True only while the 220ms max-height transition runs; the cap is released afterwards. */
    const [expanding, setExpanding] = useState(false);
    const expandTimer = useRef<number | undefined>(undefined);
    const [saving, setSaving] = useState(false);
    const contentId = useId();
    // The streaming message grows per checkpoint; re-parsing the whole markdown on every one is
    // the dominant CPU cost of a running turn. Show content on a bounded cadence instead: one
    // leading sync, then at most one trailing sync per window with the newest text.
    const [displayedContent, setDisplayedContent] = useState(message.content);
    const lastSyncAtRef = useRef(0);
    const syncTimerRef = useRef<number | undefined>(undefined);
    const latestContentRef = useRef(message.content);
    useEffect(() => {
      latestContentRef.current = message.content;
      if (!streaming) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = undefined;
        setDisplayedContent(message.content);
        return;
      }
      const elapsed = Date.now() - lastSyncAtRef.current;
      if (elapsed >= STREAM_CONTENT_SYNC_INTERVAL_MS) {
        lastSyncAtRef.current = Date.now();
        setDisplayedContent(message.content);
        return;
      }
      if (syncTimerRef.current === undefined) {
        syncTimerRef.current = window.setTimeout(() => {
          syncTimerRef.current = undefined;
          lastSyncAtRef.current = Date.now();
          setDisplayedContent(latestContentRef.current);
        }, STREAM_CONTENT_SYNC_INTERVAL_MS - elapsed);
      }
    }, [message.content, streaming]);
    useEffect(() => () => window.clearTimeout(syncTimerRef.current), []);
    // The memo comparator ignores callback identity on purpose; keep the newest reachable here.
    const onToggleRef = useRef(onToggle);
    onToggleRef.current = onToggle;

    useLayoutEffect(() => {
      const content = contentRef.current;
      if (!content) return;
      // Measuring while streaming forces a synchronous layout per delta and cannot conclude
      // anything: the only reachable outcome would be `setLong(false)`. Observers are attached
      // once the stream settles, which is when the collapse decision becomes final.
      if (streaming) {
        setLong(false);
        return;
      }
      const measure = () => {
        const range = content.ownerDocument.createRange();
        range.selectNodeContents(content);
        const rangeHeight =
          typeof range.getBoundingClientRect === "function"
            ? range.getBoundingClientRect().height
            : 0;
        const height = rangeHeight || content.scrollHeight;
        setContentHeight(content.scrollHeight);
        setLong(!streaming && message.content.length > 0 && height > 480);
      };
      measure();
      const resize =
        typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
      resize?.observe(content);
      const intersection =
        typeof IntersectionObserver === "undefined"
          ? undefined
          : new IntersectionObserver((entries) => {
              if (entries.some((entry) => entry.isIntersecting)) measure();
            });
      intersection?.observe(content);
      content.addEventListener("load", measure, true);
      return () => {
        resize?.disconnect();
        intersection?.disconnect();
        content.removeEventListener("load", measure, true);
      };
    }, [streaming, message.content]);

    useEffect(() => {
      setCollapsed(message.collapsed ?? true);
    }, [message.collapsed]);

    useEffect(() => () => window.clearTimeout(expandTimer.current), []);

    const changeCollapsed = async () => {
      if (saving) return;
      const next = !collapsed;
      setCollapsed(next);
      // Expanding animates max-height 300px→measured height, then drops the cap entirely so
      // later layout changes (images, fonts, resized embeds) are not clipped by a stale number.
      window.clearTimeout(expandTimer.current);
      if (!next && long) {
        setExpanding(true);
        expandTimer.current = window.setTimeout(() => {
          setExpanding(false);
          expandTimer.current = undefined;
        }, 220);
      } else {
        setExpanding(false);
      }
      if (next && typeof contentRef.current?.scrollIntoView === "function") {
        contentRef.current.scrollIntoView({ block: "nearest" });
      }
      if (!onToggleRef.current) return;
      setSaving(true);
      try {
        if ((await onToggleRef.current(message, next)) === false) setCollapsed(!next);
      } catch {
        setCollapsed(!next);
      } finally {
        setSaving(false);
      }
    };

    return (
      <div className={`wa-message-content-wrap${collapsed && long ? " is-collapsed" : ""}`}>
        <div
          id={contentId}
          ref={contentRef}
          className="wa-message-content-inner"
          // Collapsed: fixed 300px cap. Expanding: the measured height so the 220ms transition
          // has a target. Expanded afterwards: no cap at all — content that grows later (images)
          // would otherwise be clipped at the height measured before it arrived.
          style={
            !long
              ? undefined
              : collapsed
                ? { maxHeight: 300 }
                : expanding
                  ? { maxHeight: contentHeight }
                  : undefined
          }
        >
          <SafeMarkdown components={ASSISTANT_MARKDOWN_COMPONENTS} streaming={streaming}>
            {streaming ? displayedContent : message.content}
          </SafeMarkdown>
        </div>
        {long ? (
          <button
            className={`wa-message-content-toggle${collapsed ? "" : " is-expanded"}`}
            type="button"
            aria-label={collapsed ? "展开全文" : "收起"}
            aria-expanded={!collapsed}
            aria-controls={contentId}
            disabled={saving}
            onClick={() => void changeCollapsed()}
          >
            {collapsed ? (
              <ChevronDown aria-hidden="true" size={14} />
            ) : (
              <ChevronUp aria-hidden="true" size={14} />
            )}
            <span>{collapsed ? "展开全文" : "收起"}</span>
            {collapsed ? (
              <span className="wa-message-content-lines">
                · 约 {Math.max(1, Math.round(contentHeight / 22))} 行
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
    );
  },
  function areAssistantContentsEquivalent(prevProps, nextProps) {
    if (prevProps.streaming !== nextProps.streaming) return false;
    // Callback identity is deliberately ignored (latest-ref pattern above). Message records are
    // recreated per snapshot; comparing persisted fields keeps unchanged assistant messages from
    // re-parsing their markdown on every streaming flush.
    const a = prevProps.message;
    const b = nextProps.message;
    return (
      a.id === b.id &&
      a.updatedAt === b.updatedAt &&
      a.status === b.status &&
      a.runOutcome === b.runOutcome &&
      a.content === b.content &&
      a.reasoning === b.reasoning &&
      a.collapsed === b.collapsed
    );
  },
);

export interface MessageListProps {
  compact?: boolean;
  footer?: ReactNode;
  runStartedAt?: number | undefined;
  compactionFeedback?: CompactionFeedbackState | undefined;
  onRetryCompact?: ((mode: "normal" | "super") => void) | undefined;
  onUserInputChange?: UserInputChange | undefined;
  messages: CanonicalMessage[];
  conversationKey?: string | undefined;
  onRegenerate?: ((message: CanonicalMessage) => MessageActionResult) | undefined;
  onToggleMessageCollapsed?:
    | ((message: CanonicalMessage, collapsed: boolean) => MessageActionResult)
    | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => MessageActionResult) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  completedTaskOrigin?:
    | {
        label: string;
        url: string;
        onOpen(): void;
      }
    | undefined;
  speechPlayback?: Pick<SpeechPlaybackController, "state" | "toggle" | "stop"> | undefined;
  onPreviewArtifact?: ((artifactId: string) => void) | undefined;
  onLoadArtifact?: ((artifactId: string) => Promise<ResolvedArtifact>) | undefined;
  onDownloadArtifact?: ((artifactId: string) => void) | undefined;
  onEmptyPrompt?: ((prompt: string) => void) | undefined;
  starterTemplates?: readonly StarterTemplate[] | undefined;
  onSaveStarterTemplates?: ((templates: StarterTemplate[]) => Promise<void>) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onConnectModel?: (() => void) | undefined;
  onManageStarterTemplates?: (() => void) | undefined;
  editStarterTemplatesInSettings?: boolean;
  /** 未配置时快捷项改为打开设置而不是直接发送。 */
  providerNotConfigured?: boolean | undefined;
  followRequest?: number | undefined;
  searchTarget?: { messageId: CanonicalMessage["id"]; request: number } | undefined;
  streaming?: boolean | undefined;
  stopping?: boolean | undefined;
  /** R7/P3: the only stop entry on a read-only follow surface (its composer is replaced). */
  onStop?: (() => void) | undefined;
  activity?: ConversationActivityState | undefined;
  onTestRunSkill?: ((skill: SkillDraftCardData) => void) | undefined;
  onPublishSkill?: ((skill: SkillDraftCardData) => Promise<boolean>) | undefined;
  onRepairSkill?: ((skill: SkillDraftCardData) => void) | undefined;
  onQuoteReply?: ((quote: { messageId: CanonicalMessage["id"]; text: string }) => void) | undefined;
  onLocateReference?: ((reference: AgentContextReference) => void) | undefined;
  runStatus?: RunStatus | undefined;
  pageUnavailable?: boolean | undefined;
}

interface MergedCompactTrace {
  reasoning?: string | undefined;
  toolCalls: CanonicalToolCall[];
  toolResults: CanonicalMessage[];
  runOutcome?: CanonicalMessage["runOutcome"] | undefined;
  incompleteReason?: string | undefined;
  traceError?: string | undefined;
  traceDurationMs?: number | undefined;
  runDurationMs?: number | undefined;
  streaming: boolean;
  thinking: boolean;
}

interface DisplayMessageEntry {
  message: CanonicalMessage;
  toolResults: CanonicalMessage[];
  mergedTrace?: MergedCompactTrace | undefined;
}

function mergeCompactTraceEntries(
  entries: ReadonlyArray<{ message: CanonicalMessage; toolResults: CanonicalMessage[] }>,
  streamingAssistantId: string | undefined,
): MergedCompactTrace {
  const reasonings: string[] = [];
  const toolCalls: CanonicalToolCall[] = [];
  const toolResults: CanonicalMessage[] = [];
  let traceDurationMs: number | undefined;
  let runDurationMs: number | undefined;
  let runOutcome: CanonicalMessage["runOutcome"] | undefined;
  let incompleteReason: string | undefined;
  let traceError: string | undefined;
  let streaming = false;

  for (const { message, toolResults: results } of entries) {
    const r = message.reasoning?.trim();
    if (r && reasonings[reasonings.length - 1] !== r) reasonings.push(r);
    if (message.toolCalls?.length) toolCalls.push(...message.toolCalls);
    if (results.length) toolResults.push(...results);
    if (typeof message.traceDurationMs === "number") {
      traceDurationMs = (traceDurationMs ?? 0) + message.traceDurationMs;
    }
    if (typeof message.runDurationMs === "number") runDurationMs = message.runDurationMs;
    if (message.runOutcome !== undefined) runOutcome = message.runOutcome;
    if (message.incompleteReason !== undefined) incompleteReason = message.incompleteReason;
    if (message.traceError !== undefined) traceError = message.traceError;
    if (message.id === streamingAssistantId) streaming = true;
  }

  const last = entries[entries.length - 1]?.message;
  const lastStreaming = last?.id === streamingAssistantId;
  const thinking = Boolean(
    lastStreaming && last?.reasoning?.trim() && !last.content.trim() && !last.toolCalls?.length,
  );

  return {
    reasoning: reasonings.length ? reasonings.join("\n\n") : undefined,
    toolCalls,
    toolResults,
    runOutcome,
    incompleteReason,
    traceError,
    traceDurationMs,
    runDurationMs,
    streaming,
    thinking,
  };
}

function groupCompactDisplayMessages(
  entries: ReadonlyArray<{ message: CanonicalMessage; toolResults: CanonicalMessage[] }>,
  compact: boolean,
  streamingAssistantId: string | undefined,
  hasSkillDraftHandler: boolean,
): DisplayMessageEntry[] {
  if (!compact) return entries.map((entry) => ({ ...entry }));
  const result: DisplayMessageEntry[] = [];
  let pending: Array<{ message: CanonicalMessage; toolResults: CanonicalMessage[] }> = [];

  const isMergeableTraceOnly = (entry: {
    message: CanonicalMessage;
    toolResults: CanonicalMessage[];
  }): boolean => {
    const { message, toolResults } = entry;
    if (message.role !== "assistant") return false;
    if (message.contextSummary) return false;
    if (message.kind === "notice" || message.kind === "background-tab-outcome") return false;
    if (message.content.trim().length > 0) return false;
    if (message.artifactIds.length > 0 || toolResults.some((item) => item.artifactIds.length > 0)) {
      return false;
    }
    if (
      hasSkillDraftHandler &&
      toolResults.some((item) =>
        message.toolCalls?.some(
          (call) => call.id === item.toolResult?.toolCallId && call.name === "manage_skills",
        ),
      )
    ) {
      return false;
    }
    return shouldShowAssistantTrace(message, message.id === streamingAssistantId);
  };

  const flushPending = () => {
    if (pending.length === 0) return;
    if (pending.length === 1) {
      const only = pending[0];
      if (only) result.push({ ...only });
    } else {
      const anchor = pending[pending.length - 1];
      if (anchor) {
        result.push({
          message: anchor.message,
          toolResults: anchor.toolResults,
          mergedTrace: mergeCompactTraceEntries(pending, streamingAssistantId),
        });
      }
    }
    pending = [];
  };

  for (const entry of entries) {
    if (isMergeableTraceOnly(entry)) {
      pending.push(entry);
      continue;
    }
    const canAttachToAssistantReply =
      pending.length > 0 &&
      entry.message.role === "assistant" &&
      !entry.message.contextSummary &&
      entry.message.kind !== "notice" &&
      entry.message.kind !== "background-tab-outcome";
    if (canAttachToAssistantReply) {
      const combined = [...pending, entry];
      pending = [];
      result.push({
        message: entry.message,
        toolResults: entry.toolResults,
        mergedTrace: mergeCompactTraceEntries(combined, streamingAssistantId),
      });
      continue;
    }
    flushPending();
    result.push({ ...entry });
  }
  flushPending();
  return result;
}

export const MessageList = memo(function MessageList({
  compact = false,
  footer,
  runStartedAt,
  onUserInputChange,
  messages,
  conversationKey = "default",
  onRegenerate,
  onToggleMessageCollapsed,
  onEdit,
  onFork,
  speechPlayback,
  onPreviewArtifact,
  onLoadArtifact,
  onDownloadArtifact,
  onEmptyPrompt,
  starterTemplates = DEFAULT_STARTER_TEMPLATES,
  onSaveStarterTemplates,
  onOpenSettings,
  onConnectModel = onOpenSettings,
  onManageStarterTemplates,
  editStarterTemplatesInSettings = false,
  providerNotConfigured,
  followRequest,
  searchTarget,
  streaming = false,
  stopping = false,
  onStop,
  activity,
  onTestRunSkill,
  onPublishSkill,
  onRepairSkill,
  compactionFeedback,
  onRetryCompact,
  completedTaskOrigin,
  onQuoteReply,
  onLocateReference,
  runStatus,
  pageUnavailable = false,
}: MessageListProps) {
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const keyedStarterTemplates = useMemo(() => {
    const occurrences = new Map<string, number>();
    return starterTemplates.map((template) => {
      const identity = JSON.stringify([template.label, template.prompt]);
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      return { ...template, key: JSON.stringify([identity, occurrence]) };
    });
  }, [starterTemplates]);
  const [editingId, setEditingId] = useState<string>();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const [copiedId, setCopiedId] = useState<string>();
  const [copyFailedId, setCopyFailedId] = useState<string>();
  const [draft, setDraft] = useState("");
  const [editingPending, setEditingPending] = useState(false);
  const [editError, setEditError] = useState<string>();
  const latestErrorNoticeId = useMemo(() => {
    const last = messages.at(-1);
    return last?.kind === "notice" && last.noticeLevel === "error" ? last.id : undefined;
  }, [messages]);
  const lastUserMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === "user" && message.content),
    [messages],
  );
  const streamingAssistantId = streaming
    ? messages.findLast((message) => message.role === "assistant")?.id
    : undefined;
  const replyPresentation = useMemo(
    () => deriveReplyPresentation(messages, streamingAssistantId),
    [messages, streamingAssistantId],
  );
  const speakingId = speechPlayback?.state?.id;
  const stopSpeech = speechPlayback?.stop;
  useEffect(() => {
    if (speakingId && speakingId !== "selection" && !messages.some(({ id }) => id === speakingId))
      stopSpeech?.();
  }, [messages, speakingId, stopSpeech]);
  const [, setScrollRevision] = useState(0);
  const [highlightedMessageId, setHighlightedMessageId] = useState<CanonicalMessage["id"]>();
  const [localJumpTarget, setLocalJumpTarget] = useState<
    { messageId: CanonicalMessage["id"]; request: number } | undefined
  >();
  const [replySelection, setReplySelection] = useState<
    | {
        messageId: CanonicalMessage["id"];
        text: string;
        left: number;
        top: number;
      }
    | undefined
  >();
  const [animatedMessageIds, setAnimatedMessageIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [scrollButtonVisible, setScrollButtonVisible] = useState(false);
  const [scrollButtonRendered, setScrollButtonRendered] = useState(false);
  const [newMessageCount, setNewMessageCount] = useState(0);
  const [streamingHasNewContent, setStreamingHasNewContent] = useState(false);
  const scrollWrapRef = useRef<HTMLDivElement>(null);
  const scrollBoundaryRef = useRef<HTMLDivElement>(null);
  const localJumpCounterRef = useRef(0);
  const locateLocalMessage = useCallback((messageId: CanonicalMessage["id"]) => {
    localJumpCounterRef.current += 1;
    setLocalJumpTarget({ messageId, request: localJumpCounterRef.current });
  }, []);
  const scrollButtonExitTimer = useRef<number | undefined>(undefined);
  /** Bounded LRU: one entry per visited conversation, oldest evicted first. */
  const conversationScrollStates = useRef<Map<string, ConversationScrollState> | null>(null);
  if (conversationScrollStates.current === null) {
    conversationScrollStates.current = loadPersistedScrollStates();
  }
  const scrollStatesMap = conversationScrollStates.current;
  const scrollPersistTimer = useRef<number | undefined>(undefined);
  const schedulePersistScrollStates = useCallback(() => {
    window.clearTimeout(scrollPersistTimer.current);
    scrollPersistTimer.current = window.setTimeout(() => {
      scrollPersistTimer.current = undefined;
      persistScrollStates(scrollStatesMap);
    }, 150);
  }, [scrollStatesMap]);
  useEffect(
    () => () => {
      window.clearTimeout(scrollPersistTimer.current);
      persistScrollStates(scrollStatesMap);
    },
    [scrollStatesMap],
  );
  const pendingRestoreConversation = useRef<string | undefined>(conversationKey);
  const messageCountRef = useRef(messages.length);
  messageCountRef.current = messages.length;
  const pendingScrollAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const arrivalTracker = useRef({
    conversationKey,
    ids: new Set(messages.map(({ id }) => id)),
  });
  const arrivalTimer = useRef<number | undefined>(undefined);
  const detachedStreamingMessage = useRef(false);
  const latestMessage = messages.at(-1);
  const transcriptKey = `${messages[0]?.id ?? "empty"}:${latestMessage?.id ?? "empty"}:${messages.length}`;
  const [renderWindow, setRenderWindow] = useState({
    key: transcriptKey,
    count: MESSAGE_RENDER_BATCH,
  });
  useEffect(() => {
    const tracker = arrivalTracker.current;
    if (tracker.conversationKey !== conversationKey) {
      tracker.conversationKey = conversationKey;
      tracker.ids = new Set(messages.map(({ id }) => id));
      setAnimatedMessageIds(new Set());
      setNewMessageCount(0);
      setStreamingHasNewContent(false);
      detachedStreamingMessage.current = false;
      return;
    }

    const nextIds = new Set(messages.map(({ id }) => id));
    const lastKnownIndex = messages.reduce(
      (last, message, index) => (tracker.ids.has(message.id) ? index : last),
      -1,
    );
    const arrivedIds = messages
      .filter((message, index) => !tracker.ids.has(message.id) && index > lastKnownIndex)
      .map(({ id }) => id);
    tracker.ids = nextIds;
    const scrollState = scrollStatesMap.get(conversationKey);
    const detached = scrollState !== undefined && !scrollState.following;
    if (detached && arrivedIds.length > 0) {
      const countableArrivals = arrivedIds.filter((id) => id !== streamingAssistantId).length;
      if (countableArrivals > 0) {
        setNewMessageCount((count) => count + countableArrivals);
      }
      if (streamingAssistantId && arrivedIds.includes(streamingAssistantId)) {
        setStreamingHasNewContent(true);
      }
    }
    if (detached && streamingAssistantId) {
      setStreamingHasNewContent(true);
    }
    if (!streamingAssistantId && detachedStreamingMessage.current) {
      if (detached) setNewMessageCount((count) => count + 1);
      setStreamingHasNewContent(false);
    }
    detachedStreamingMessage.current = Boolean(detached && streamingAssistantId);
    if (arrivedIds.length === 0 || lastKnownIndex < 0) return;

    setAnimatedMessageIds((current) => new Set([...current, ...arrivedIds]));
    window.clearTimeout(arrivalTimer.current);
    arrivalTimer.current = window.setTimeout(() => {
      setAnimatedMessageIds(new Set());
      arrivalTimer.current = undefined;
    }, 280);
  }, [conversationKey, messages, scrollStatesMap, streamingAssistantId]);

  useEffect(() => () => window.clearTimeout(arrivalTimer.current), []);
  const configuredVisibleCount =
    renderWindow.key === transcriptKey ? renderWindow.count : MESSAGE_RENDER_BATCH;
  const leadingSummary = messages[0]?.contextSummary ? messages[0] : undefined;
  const transcript = leadingSummary ? messages.slice(1) : messages;
  const effectiveJumpTarget = useMemo(() => {
    if (!localJumpTarget) return searchTarget;
    if (!searchTarget) return localJumpTarget;
    return localJumpTarget;
  }, [localJumpTarget, searchTarget]);
  const lastSearchRequestRef = useRef(searchTarget?.request);
  useEffect(() => {
    if (searchTarget && searchTarget.request !== lastSearchRequestRef.current) {
      lastSearchRequestRef.current = searchTarget.request;
      setLocalJumpTarget(undefined);
    }
  }, [searchTarget]);
  const targetIndex = effectiveJumpTarget
    ? transcript.findIndex(({ id }) => id === effectiveJumpTarget.messageId)
    : -1;
  const visibleCount =
    targetIndex < 0
      ? configuredVisibleCount
      : Math.max(configuredVisibleCount, transcript.length - targetIndex);
  const visibleStart = Math.max(0, transcript.length - visibleCount);
  const visibleMessages = useMemo(
    () => [...(leadingSummary ? [leadingSummary] : []), ...transcript.slice(visibleStart)],
    [leadingSummary, transcript, visibleStart],
  );
  const renderedMessages = useMemo(
    () => projectMessagesForDisplay(visibleMessages),
    [visibleMessages],
  );
  const displayEntries = useMemo(
    () =>
      groupCompactDisplayMessages(
        renderedMessages,
        compact,
        streamingAssistantId,
        Boolean(onTestRunSkill && onPublishSkill),
      ),
    [renderedMessages, compact, streamingAssistantId, onTestRunSkill, onPublishSkill],
  );
  // In normal compaction mode, projectHistoryForDisplay hoists the summary card to index 0
  // above the retained recent tail. Render a lightweight boundary marker right after
  // sourceLastMessageId so users immediately see the compaction divider at the bottom.
  const trailingCompactionAfterId = useMemo(() => {
    if (
      !leadingSummary?.contextSummary ||
      leadingSummary.contextSummary.mode !== "normal" ||
      renderedMessages.length <= 1
    ) {
      return undefined;
    }
    const sourceLastId = leadingSummary.contextSummary.sourceLastMessageId;
    if (!sourceLastId) return undefined;
    const renderedIds = new Set(renderedMessages.map(({ message }) => message.id));
    if (renderedIds.has(sourceLastId)) return sourceLastId;
    const sourceIndex = visibleMessages.findIndex((item) => item.id === sourceLastId);
    if (sourceIndex < 0) return undefined;
    for (let index = sourceIndex - 1; index >= 0; index -= 1) {
      const candidate = visibleMessages[index];
      if (candidate && candidate.contextSummary === undefined && renderedIds.has(candidate.id)) {
        return candidate.id;
      }
    }
    return undefined;
  }, [leadingSummary, renderedMessages, visibleMessages]);

  let activeScrollState = scrollStatesMap.get(conversationKey);
  if (!activeScrollState) {
    activeScrollState = { scrollTop: 0, following: true };
    scrollStatesMap.set(conversationKey, activeScrollState);
  } else {
    // Re-insert on access so Map insertion order doubles as LRU order.
    scrollStatesMap.delete(conversationKey);
    scrollStatesMap.set(conversationKey, activeScrollState);
  }
  while (scrollStatesMap.size > MAX_CONVERSATION_SCROLL_STATES) {
    const oldest = scrollStatesMap.keys().next().value;
    if (oldest === undefined) break;
    scrollStatesMap.delete(oldest);
  }
  const isFollowing = activeScrollState.following;
  useLayoutEffect(() => {
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    const restoredTop = activeScrollState.following
      ? boundary.scrollHeight
      : activeScrollState.scrollTop;
    setScrollButtonVisible(boundary.scrollHeight - restoredTop - boundary.clientHeight > 120);
  }, [activeScrollState]);
  useLayoutEffect(() => {
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    if (
      compactionFeedback?.status !== "failed" &&
      !latestMessage?.contextSummary &&
      !trailingCompactionAfterId
    ) {
      boundary.style.removeProperty("--wa-compaction-toast-space");
      return;
    }
    const surface = boundary.closest(".wa-chat-shell, .wa-inline-agent");
    const toast = surface?.querySelector<HTMLElement>(".wa-page-toasts");
    const measure = () => {
      const height = toast?.isConnected ? toast.getBoundingClientRect().height : 0;
      boundary.style.setProperty("--wa-compaction-toast-space", `${height ? height + 20 : 0}px`);
      if (isFollowing) scrollMessageListToBottom(boundary, false);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    if (toast) observer?.observe(toast);
    return () => observer?.disconnect();
  }, [
    compactionFeedback?.status,
    latestMessage?.contextSummary,
    trailingCompactionAfterId,
    isFollowing,
  ]);
  const activityProjection = useMemo(
    () =>
      deriveConversationActivity({
        ...(activity === undefined ? {} : { activity }),
        streaming,
        stopping,
      }),
    [activity, streaming, stopping],
  );
  const showConversationProgress =
    compactionFeedback?.status !== "pending" &&
    activityProjection.active &&
    activityProjection.phase !== "completed" &&
    activityProjection.phase !== "failed";
  const { locale, t } = useI18n();
  const progressDetail = useMemo(
    () =>
      activityProjection.detail ||
      (activityProjection.phase === "streaming" ? t("activity.fallback.streaming") : ""),
    [activityProjection, t],
  );
  const progressKey = showConversationProgress
    ? `${activityProjection.phase}:${progressDetail}`
    : "";
  const progressElapsedLabel = ["requesting", "waiting", "retrying", "approval"].includes(
    activityProjection.phase,
  )
    ? "已等待"
    : "已用";

  useEffect(() => {
    window.clearTimeout(scrollButtonExitTimer.current);
    if (scrollButtonVisible) {
      setScrollButtonRendered(true);
      return;
    }
    if (scrollButtonRendered) {
      scrollButtonExitTimer.current = window.setTimeout(() => {
        setScrollButtonRendered(false);
        scrollButtonExitTimer.current = undefined;
      }, 120);
    }
    return () => window.clearTimeout(scrollButtonExitTimer.current);
  }, [scrollButtonRendered, scrollButtonVisible]);

  useLayoutEffect(() => {
    pendingRestoreConversation.current = conversationKey;
    const state = scrollStatesMap.get(conversationKey);
    return () => {
      const boundary = scrollBoundaryRef.current;
      if (
        boundary &&
        state &&
        messageCountRef.current > 0 &&
        pendingRestoreConversation.current !== conversationKey
      ) {
        state.scrollTop = boundary.scrollTop;
        const distanceFromBottom =
          boundary.scrollHeight - boundary.scrollTop - boundary.clientHeight;
        state.following = distanceFromBottom <= 40;
      }
      persistScrollStates(scrollStatesMap);
    };
  }, [conversationKey, scrollStatesMap]);

  useLayoutEffect(() => {
    if (pendingRestoreConversation.current !== conversationKey) return;
    if (messages.length === 0) return;
    const boundary = scrollBoundaryRef.current;
    const state = scrollStatesMap.get(conversationKey);
    if (!boundary || !state) return;
    const targetTop = state.following ? boundary.scrollHeight : state.scrollTop;
    boundary.scrollTop = targetTop;
    pendingRestoreConversation.current = undefined;
    setScrollButtonVisible(
      boundary.scrollHeight - boundary.scrollTop - boundary.clientHeight > 120,
    );
  }, [conversationKey, messages.length, scrollStatesMap]);

  useEffect(() => {
    if (!editingId) return;
    const editor = editorRef.current;
    if (!editor) return;
    const state = scrollStatesMap.get(conversationKey);
    if (state) state.following = false;
    if (typeof editor.scrollIntoView === "function") {
      editor.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    editor.focus({ preventScroll: true });
    const end = editor.value.length;
    try {
      editor.setSelectionRange(end, end);
    } catch {
      // Ignore selection errors on detached elements.
    }
  }, [conversationKey, editingId, scrollStatesMap]);

  const wasStreamingRef = useRef(streaming);
  const hasFooter = Boolean(footer);
  const wasFooterVisibleRef = useRef(hasFooter);

  useLayoutEffect(() => {
    const justFinishedStreaming = wasStreamingRef.current && !streaming;
    const footerJustAppeared = !wasFooterVisibleRef.current && hasFooter;
    wasStreamingRef.current = streaming;
    wasFooterVisibleRef.current = hasFooter;
    if ((!latestMessage && !hasFooter) || !activeScrollState.following) return;
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    const snapToBottom = () => {
      if (!activeScrollState.following) return;
      boundary.scrollTop = boundary.scrollHeight;
      activeScrollState.scrollTop = boundary.scrollTop;
    };
    snapToBottom();
    if (!justFinishedStreaming && !footerJustAppeared) return;
    const raf = window.requestAnimationFrame(snapToBottom);
    return () => window.cancelAnimationFrame(raf);
  }, [activeScrollState, hasFooter, latestMessage, streaming]);

  useEffect(() => {
    const boundary = scrollBoundaryRef.current;
    if (!boundary || typeof document === "undefined") return;
    const onSelectionChange = () => {
      if (!activeScrollState.following) return;
      const rootNode = boundary.getRootNode();
      const shadowSelection =
        rootNode instanceof ShadowRoot &&
        typeof (rootNode as ShadowRoot & { getSelection?: () => Selection | null }).getSelection ===
          "function"
          ? (rootNode as ShadowRoot & { getSelection: () => Selection | null }).getSelection()
          : null;
      const selection = shadowSelection ?? document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      const anchorNode = selection.anchorNode;
      if (anchorNode && boundary.contains(anchorNode)) {
        activeScrollState.following = false;
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [activeScrollState]);

  useEffect(() => {
    const boundary = scrollBoundaryRef.current;
    if (!boundary || typeof ResizeObserver === "undefined") return;
    let lastWidth = boundary.clientWidth;
    let lastHeight = boundary.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextWidth = boundary.clientWidth;
      const nextHeight = boundary.clientHeight;
      if (nextWidth === lastWidth && nextHeight === lastHeight) return;
      lastWidth = nextWidth;
      lastHeight = nextHeight;
      if (!activeScrollState.following) return;
      boundary.scrollTop = boundary.scrollHeight;
      activeScrollState.scrollTop = boundary.scrollTop;
    });
    observer.observe(boundary);
    return () => observer.disconnect();
  }, [activeScrollState]);

  useEffect(() => {
    if (!progressKey || !activeScrollState.following) return;
    const boundary = scrollBoundaryRef.current;
    if (boundary) {
      boundary.scrollTop = boundary.scrollHeight;
      activeScrollState.scrollTop = boundary.scrollTop;
    }
  }, [activeScrollState, progressKey]);

  const lastHandledFollowRequest = useRef<number | undefined>(followRequest);
  useEffect(() => {
    if (followRequest === undefined) return;
    if (followRequest === lastHandledFollowRequest.current) return;
    lastHandledFollowRequest.current = followRequest;
    activeScrollState.following = true;
    const boundary = scrollBoundaryRef.current;
    if (boundary) {
      scrollMessageListToBottom(boundary, !streaming);
      activeScrollState.scrollTop = boundary.scrollTop;
    }
    schedulePersistScrollStates();
    setScrollRevision((current) => current + 1);
  }, [activeScrollState, followRequest, schedulePersistScrollStates, streaming]);

  useLayoutEffect(() => {
    const anchor = pendingScrollAnchor.current;
    const boundary = scrollBoundaryRef.current;
    if (!anchor || !boundary) return;
    boundary.scrollTop = anchor.top + Math.max(0, boundary.scrollHeight - anchor.height);
    pendingScrollAnchor.current = undefined;
  });

  useLayoutEffect(() => {
    if (!effectiveJumpTarget || targetIndex < 0) return;
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    const target = [...boundary.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (element) => element.dataset.messageId === effectiveJumpTarget.messageId,
    );
    if (!target) return;
    activeScrollState.following = false;
    boundary.scrollTop = Math.max(
      0,
      target.offsetTop - Math.max(0, (boundary.clientHeight - target.offsetHeight) / 2),
    );
    activeScrollState.scrollTop = boundary.scrollTop;
    setScrollRevision((current) => current + 1);
    setHighlightedMessageId(effectiveJumpTarget.messageId);
    const timer = window.setTimeout(() => setHighlightedMessageId(undefined), 1_600);
    return () => window.clearTimeout(timer);
  }, [activeScrollState, effectiveJumpTarget, targetIndex]);

  useEffect(() => {
    if (!onQuoteReply) {
      setReplySelection(undefined);
      return;
    }
    const readSelection = (): Selection | null => {
      const root = scrollWrapRef.current?.getRootNode();
      if (
        root &&
        "getSelection" in root &&
        typeof (root as { getSelection?: () => Selection | null }).getSelection === "function"
      ) {
        const shadowSel = (root as { getSelection: () => Selection | null }).getSelection();
        if (shadowSel && shadowSel.rangeCount > 0) return shadowSel;
      }
      return document.getSelection();
    };
    const syncReplySelection = () => {
      const boundary = scrollBoundaryRef.current;
      const wrap = scrollWrapRef.current;
      if (!boundary || !wrap) {
        setReplySelection(undefined);
        return;
      }
      const selection = readSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setReplySelection(undefined);
        return;
      }
      const range = selection.getRangeAt(0);
      const toElement = (node: Node): Element | null =>
        node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
      const startEl = toElement(range.startContainer);
      const endEl = toElement(range.endContainer);
      if (!startEl || !endEl || !boundary.contains(startEl) || !boundary.contains(endEl)) {
        setReplySelection(undefined);
        return;
      }
      if (
        startEl.closest(
          "button, input, textarea, .wa-message-actions, .wa-reply-selection-popover",
        ) ||
        endEl.closest("button, input, textarea, .wa-message-actions, .wa-reply-selection-popover")
      ) {
        setReplySelection(undefined);
        return;
      }
      const startMessage = startEl.closest<HTMLElement>("li.wa-message-assistant[data-message-id]");
      const endMessage = endEl.closest<HTMLElement>("li.wa-message-assistant[data-message-id]");
      const messageId = startMessage?.dataset.messageId as CanonicalMessage["id"] | undefined;
      if (!startMessage || startMessage !== endMessage || !messageId) {
        setReplySelection(undefined);
        return;
      }
      const text = normalizeSelectionText(selection.toString());
      if (!text) {
        setReplySelection(undefined);
        return;
      }
      const rect =
        typeof range.getBoundingClientRect === "function"
          ? range.getBoundingClientRect()
          : startEl.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      const halfWidth = 76;
      const rawLeft =
        rect.width > 0 || rect.height > 0
          ? rect.left + rect.width / 2 - wrapRect.left
          : wrapRect.width / 2;
      const left = Math.min(
        Math.max(halfWidth, rawLeft),
        Math.max(halfWidth, wrapRect.width - halfWidth),
      );
      const rawTop = rect.width > 0 || rect.height > 0 ? rect.top - wrapRect.top - 36 : 12;
      const top =
        rawTop >= 6
          ? rawTop
          : Math.min(
              Math.max(6, rect.bottom - wrapRect.top + 6),
              Math.max(6, wrapRect.height - 38),
            );
      setReplySelection({ messageId, text, left, top });
    };
    const onSelectionChange = () => {
      const selection = readSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setReplySelection(undefined);
      }
    };
    const boundary = scrollBoundaryRef.current;
    boundary?.addEventListener("pointerup", syncReplySelection);
    boundary?.addEventListener("keyup", syncReplySelection);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      boundary?.removeEventListener("pointerup", syncReplySelection);
      boundary?.removeEventListener("keyup", syncReplySelection);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [onQuoteReply]);

  useEffect(() => {
    void conversationKey;
    setReplySelection(undefined);
  }, [conversationKey]);

  return (
    <div ref={scrollWrapRef} className="wa-message-scroll-wrap">
      <div
        ref={scrollBoundaryRef}
        className="wa-message-scroll"
        data-testid="message-scroll-boundary"
        onScroll={(event) => {
          setReplySelection(undefined);
          if (messages.length === 0 || pendingRestoreConversation.current === conversationKey) {
            return;
          }
          const boundary = event.currentTarget;
          const distanceFromBottom =
            boundary.scrollHeight - boundary.scrollTop - boundary.clientHeight;
          const following = distanceFromBottom <= 40;
          setScrollButtonVisible((visible) =>
            visible ? distanceFromBottom > 40 : distanceFromBottom > 120,
          );
          activeScrollState.scrollTop = boundary.scrollTop;
          if (activeScrollState.following !== following) {
            activeScrollState.following = following;
            setScrollRevision((current) => current + 1);
          }
          schedulePersistScrollStates();
        }}
      >
        {messages.length === 0 && !showConversationProgress ? (
          <div className="wa-conversation-empty-state">
            {providerNotConfigured ? (
              (() => {
                const onboardingLang = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
                return (
                  <div className="wa-provider-connect" role="status">
                    <strong>{providerOnboardingTitle(onboardingLang)}</strong>
                    <span>{providerOnboardingHint(onboardingLang)}</span>
                    {onConnectModel ? (
                      <button type="button" onClick={onConnectModel}>
                        {providerOnboardingAction(onboardingLang)}
                      </button>
                    ) : null}
                    <details className="wa-onboarding-permissions">
                      <summary>{t("chat.empty.permissionsSummary")}</summary>
                      <p>{providerOnboardingPermissions(onboardingLang)}</p>
                    </details>
                  </div>
                );
              })()
            ) : (
              <>
                <strong className="wa-welcome-title">
                  {editStarterTemplatesInSettings
                    ? t("chat.empty.title")
                    : t("chat.empty.titlePage")}
                </strong>
                <strong className="wa-welcome-title-compact">{t("chat.empty.titleCompact")}</strong>
                <span className="wa-r9-empty-hint">
                  {pageUnavailable
                    ? t("chat.empty.subtitlePureChat")
                    : editStarterTemplatesInSettings
                      ? t("chat.empty.subtitle")
                      : t("chat.empty.subtitlePage")}
                </span>
                <span className="wa-welcome-hint-compact">
                  {pageUnavailable
                    ? t("chat.empty.subtitlePureChatCompact")
                    : t("chat.empty.subtitleCompact")}
                </span>
                <div className="wa-r9-template-heading">
                  <span>{t("chat.empty.quickStart")}</span>
                  {onManageStarterTemplates || onSaveStarterTemplates ? (
                    <button
                      type="button"
                      aria-label={t("chat.empty.manageTemplatesAria")}
                      aria-haspopup={onManageStarterTemplates ? undefined : "dialog"}
                      onClick={onManageStarterTemplates ?? (() => setTemplatesOpen(true))}
                    >
                      {!editStarterTemplatesInSettings ? (
                        <Pencil aria-hidden="true" size={13} />
                      ) : null}
                      {t("chat.empty.edit")}
                    </button>
                  ) : null}
                </div>
                <div className="wa-r9-template-list">
                  {keyedStarterTemplates.map(({ key, label, prompt }, index) => {
                    const visual = starterTemplateVisual(label, prompt, index, t);
                    const TemplateIcon = visual.icon;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-label={visual.accessibleName}
                        onClick={() => onEmptyPrompt?.(visual.displayPrompt)}
                      >
                        <TemplateIcon aria-hidden="true" size={16} strokeWidth={1.6} />
                        <span>
                          <span className="wa-starter-title-row">
                            <b>{visual.displayLabel}</b>
                            {visual.badge ? (
                              <em className="wa-starter-badge">{visual.badge}</em>
                            ) : null}
                          </span>
                          <i>{visual.desc ?? visual.displayPrompt}</i>
                        </span>
                      </button>
                    );
                  })}
                  {templatesOpen && onSaveStarterTemplates ? (
                    <StarterTemplatesDialog
                      templates={starterTemplates}
                      onSave={onSaveStarterTemplates}
                      onClose={() => setTemplatesOpen(false)}
                    />
                  ) : null}
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            {visibleStart > 0 ? (
              <div className="wa-history-load-row">
                <button
                  type="button"
                  className="wa-history-load"
                  aria-label={`加载更早消息（${visibleStart}）`}
                  onClick={() => {
                    const boundary = scrollBoundaryRef.current;
                    if (boundary) {
                      pendingScrollAnchor.current = {
                        height: boundary.scrollHeight,
                        top: boundary.scrollTop,
                      };
                    }
                    setRenderWindow({
                      key: transcriptKey,
                      count: visibleCount + MESSAGE_RENDER_BATCH,
                    });
                  }}
                >
                  <ChevronUp aria-hidden="true" size={12} strokeWidth={2.25} />
                  <span>
                    加载更早消息<span className="wa-history-load-count">（{visibleStart}）</span>
                  </span>
                </button>
              </div>
            ) : null}
            <ol className="wa-message-list">
              {displayEntries.map(({ message, toolResults, mergedTrace }) => {
                const messageStreaming = mergedTrace
                  ? mergedTrace.streaming
                  : message.id === streamingAssistantId;
                const assistantTraceVisible = mergedTrace
                  ? true
                  : message.role === "assistant" &&
                    shouldShowAssistantTrace(message, messageStreaming);
                const artifactIds = [
                  ...message.artifactIds,
                  ...toolResults.flatMap((result) => result.artifactIds),
                ];
                const replySteps = replyPresentation.stepsByBarId.get(message.id);
                const replyBarText = replySteps ? replyCopyText(replySteps) : message.content;
                const speechId = replySteps?.[0]?.id ?? message.id;
                // R3-A/Q4: editing or regenerating truncates everything after the message, so both
                // need a finished run (userscript parity: "请先停止任务").
                const editLocked = streaming || stopping;
                const isEditingThis = editingId === message.id;
                const editorRemainingIndex = isEditingThis
                  ? messages.findIndex((item) => item.id === message.id)
                  : -1;
                const editorRemaining =
                  editorRemainingIndex < 0 ? 0 : messages.length - editorRemainingIndex - 1;
                const item = message.contextSummary ? (
                  <li className="wa-summary-entry">
                    <ContextSummaryCard message={message} />
                  </li>
                ) : message.kind === "notice" ? (
                  <li
                    className={`wa-message-notice is-${message.noticeLevel ?? "info"}`}
                    role={message.noticeLevel === "error" ? "alert" : "status"}
                  >
                    {message.userInput ? (
                      <UserInputCard message={message} onChange={onUserInputChange} />
                    ) : message.noticeLevel === "error" ? (
                      <ErrorNotice
                        message={message}
                        latest={message.id === latestErrorNoticeId && !streaming}
                        onRetry={
                          lastUserMessage && onEdit
                            ? () => onEdit(lastUserMessage, lastUserMessage.content)
                            : undefined
                        }
                        onEditResend={
                          lastUserMessage && onEdit
                            ? () => {
                                setEditingId(lastUserMessage.id);
                                setDraft(lastUserMessage.content);
                              }
                            : undefined
                        }
                        onOpenSettings={onOpenSettings}
                      />
                    ) : (
                      message.content
                    )}
                  </li>
                ) : (
                  <li
                    data-message-id={message.id}
                    className={`wa-message wa-message-${message.role}${
                      message.kind === "background-tab-outcome" ? " wa-message-background-task" : ""
                    }${message.id === highlightedMessageId ? " wa-search-hit" : ""}${
                      animatedMessageIds.has(message.id) ? " wa-message-new" : ""
                    }${
                      assistantTraceVisible &&
                      !messageStreaming &&
                      !message.content &&
                      artifactIds.length === 0
                        ? " wa-message-trace-only"
                        : ""
                    }`}
                    key={message.id}
                  >
                    {message.role === "user" &&
                    message.references &&
                    message.references.length > 0 ? (
                      <section
                        className="wa-user-quote-row"
                        aria-label={t("chat.quoteTag.listAria")}
                      >
                        {message.references.map((refItem) => {
                          const snippet =
                            refItem.text?.trim() || refItem.label?.trim() || refItem.url || "";
                          if (!snippet) return null;
                          const isReply = refItem.kind === "reply";
                          const sourceMessageId = refItem.sourceMessageId;
                          const targetUrl = refItem.sourceUrl || refItem.url;
                          const canLocateWeb =
                            !isReply && Boolean(targetUrl) && Boolean(onLocateReference);
                          const LeadIcon = isReply
                            ? CornerUpLeft
                            : refItem.kind === "image"
                              ? ImageIcon
                              : refItem.kind === "link"
                                ? Link2
                                : refItem.kind === "page"
                                  ? Globe
                                  : Quote;
                          const fullTitle =
                            refItem.text?.trim() ||
                            refItem.sourceTitle ||
                            refItem.url ||
                            refItem.label ||
                            "";
                          const refKey = `${message.id}:${refItem.kind}:${sourceMessageId ?? ""}:${targetUrl ?? ""}:${snippet}`;
                          return (
                            <div
                              key={refKey}
                              className={`wa-user-quote-tag${isReply ? " is-reply" : ""}`}
                              title={fullTitle}
                            >
                              <span className="wa-user-quote-lead" aria-hidden="true">
                                <LeadIcon size={11} />
                              </span>
                              <span className="wa-user-quote-snippet">{snippet}</span>
                              {isReply && sourceMessageId ? (
                                <button
                                  type="button"
                                  className="wa-user-quote-locate"
                                  aria-label={t("chat.quoteTag.locateReply")}
                                  title={t("chat.quoteTag.locateReply")}
                                  onClick={() => locateLocalMessage(sourceMessageId)}
                                >
                                  <ChevronUp aria-hidden="true" size={11} />
                                </button>
                              ) : canLocateWeb ? (
                                <button
                                  type="button"
                                  className="wa-user-quote-locate"
                                  aria-label={t("chat.quoteTag.locateWeb")}
                                  title={t("chat.quoteTag.locateWeb")}
                                  onClick={() => onLocateReference?.(refItem)}
                                >
                                  <ArrowUpRight aria-hidden="true" size={11} />
                                </button>
                              ) : null}
                            </div>
                          );
                        })}
                      </section>
                    ) : null}
                    <div className="wa-message-bubble">
                      {replyPresentation.speakerIds.has(message.id) ? (
                        <span className="wa-message-speaker">Agent</span>
                      ) : null}
                      {message.kind === "background-tab-outcome" ? (
                        <span className="wa-message-source-tag">后台任务</span>
                      ) : null}
                      {editingId === message.id ? (
                        <form
                          className="wa-message-editor"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const content = draft.trim();
                            if (!content || editingPending) return;
                            setEditingPending(true);
                            setEditError(undefined);
                            void Promise.resolve(onEdit?.(message, content))
                              .then((accepted) => {
                                if (accepted !== false) {
                                  setEditingId(undefined);
                                  setEditError(undefined);
                                } else {
                                  // Keep the editor open (userscript parity); the concrete failure
                                  // is surfaced by the run error bar next to the composer.
                                  setEditError("保存失败，请查看错误提示后重试");
                                }
                              })
                              .catch((cause: unknown) => {
                                setEditError(
                                  cause instanceof Error && cause.message.trim()
                                    ? cause.message
                                    : "保存失败，请查看错误提示后重试",
                                );
                              })
                              .finally(() => setEditingPending(false));
                          }}
                        >
                          <textarea
                            ref={editorRef}
                            aria-label="编辑消息"
                            value={draft}
                            rows={3}
                            onChange={(event) => setDraft(event.target.value)}
                          />
                          <p className="wa-message-editor-hint">
                            {editorRemaining > 0
                              ? `保存后将丢弃这条之后的 ${editorRemaining} 条消息并重新生成`
                              : "保存后将重新生成这条消息"}
                          </p>
                          {editError ? (
                            <p className="wa-message-editor-error" role="alert">
                              {editError}
                            </p>
                          ) : null}
                          <div className="wa-message-editor-actions">
                            <button
                              type="button"
                              disabled={editingPending}
                              onClick={() => {
                                setEditingId(undefined);
                                setEditError(undefined);
                              }}
                            >
                              取消
                            </button>
                            <button type="submit" disabled={editingPending}>
                              保存并重新生成
                            </button>
                          </div>
                        </form>
                      ) : message.role === "tool" ? (
                        <details className="wa-tool-result">
                          <summary>
                            工具结果
                            {message.toolResult?.outputTrust === "trusted-status" ||
                            message.toolResult === undefined ? null : (
                              <span className="wa-tool-source">
                                {toolOutputSourceLabel(message.toolResult.outputTrust)}
                              </span>
                            )}
                          </summary>
                          <pre>{message.content}</pre>
                        </details>
                      ) : (
                        <>
                          {assistantTraceVisible ? (
                            <Trace
                              compact={compact}
                              reasoning={mergedTrace ? mergedTrace.reasoning : message.reasoning}
                              toolCalls={mergedTrace ? mergedTrace.toolCalls : message.toolCalls}
                              toolResults={mergedTrace ? mergedTrace.toolResults : toolResults}
                              runOutcome={mergedTrace ? mergedTrace.runOutcome : message.runOutcome}
                              incompleteReason={
                                mergedTrace
                                  ? mergedTrace.incompleteReason
                                  : message.incompleteReason
                              }
                              traceError={mergedTrace ? mergedTrace.traceError : message.traceError}
                              traceDurationMs={
                                mergedTrace ? mergedTrace.traceDurationMs : message.traceDurationMs
                              }
                              runDurationMs={
                                mergedTrace ? mergedTrace.runDurationMs : message.runDurationMs
                              }
                              streaming={messageStreaming}
                              thinking={
                                mergedTrace
                                  ? mergedTrace.thinking
                                  : messageStreaming &&
                                    Boolean(message.reasoning?.trim()) &&
                                    !message.content.trim() &&
                                    !message.toolCalls?.length
                              }
                              activity={messageStreaming ? activity : undefined}
                            />
                          ) : null}
                          {onTestRunSkill && onPublishSkill && toolResults?.length
                            ? (() => {
                                const latestBySkill = new Map<
                                  string,
                                  { id: string; draft: SkillDraftCardData }
                                >();
                                for (const result of toolResults) {
                                  const matchedCall = message.toolCalls?.find(
                                    (call) =>
                                      call.id === result.toolResult?.toolCallId &&
                                      call.name === "manage_skills",
                                  );
                                  if (!matchedCall) continue;
                                  const draft = extractSkillDraftFromToolResult(
                                    result.content,
                                    matchedCall.arguments,
                                  );
                                  if (!draft) continue;
                                  const key = `${draft.scope}:${draft.site ?? ""}:${draft.name}`;
                                  latestBySkill.set(key, { id: result.id, draft });
                                }
                                return [...latestBySkill.values()].map(({ id, draft }) => (
                                  <SkillDraftCard
                                    key={id}
                                    skill={draft}
                                    onTestRun={onTestRunSkill}
                                    onPublish={onPublishSkill}
                                    onRepair={onRepairSkill}
                                  />
                                ));
                              })()
                            : null}
                          {message.content ? (
                            message.contextSummary ? (
                              <ContextSummaryCard message={message} />
                            ) : message.role === "user" &&
                              formatSkillRecordingUserSummary(message.content) ? (
                              <div className="wa-message-content wa-user-input-receipt">
                                {formatSkillRecordingUserSummary(message.content)}
                              </div>
                            ) : message.role === "user" &&
                              formatUserInputAnswerSummary(message.content, t) ? (
                              <div className="wa-message-content wa-user-input-receipt">
                                {formatUserInputAnswerSummary(message.content, t)}
                              </div>
                            ) : (
                              <CollapsibleAssistantContent
                                message={message}
                                streaming={messageStreaming}
                                onToggle={
                                  message.role === "assistant"
                                    ? onToggleMessageCollapsed
                                    : undefined
                                }
                              />
                            )
                          ) : null}
                        </>
                      )}
                      {message.role === "assistant" || artifactIds.length > 0 ? (
                        <div className="wa-message-shot-box">
                          {artifactIds.length > 0 ? (
                            <ul className="wa-message-artifacts" aria-label="消息附件">
                              {artifactIds.map((artifactId, index) => (
                                <li key={artifactId}>
                                  <MessageArtifactPreview
                                    artifactId={artifactId}
                                    index={index}
                                    onLoad={onLoadArtifact}
                                    onPreview={onPreviewArtifact}
                                  />
                                  <button
                                    type="button"
                                    aria-label={`下载附件 ${index + 1}`}
                                    onClick={() => onDownloadArtifact?.(artifactId)}
                                  >
                                    <Download aria-hidden="true" size={13} />
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    {message.role === "tool" ||
                    (message.role === "assistant" && !replySteps) ? null : (
                      <fieldset className="wa-message-actions" aria-label="消息操作">
                        {message.role === "user" &&
                        message.kind !== "background-tab-outcome" &&
                        onEdit ? (
                          <button
                            type="button"
                            aria-label="编辑这条消息"
                            data-tip={editLocked ? "请先停止任务再编辑" : "编辑"}
                            disabled={editLocked}
                            onClick={() => {
                              setDraft(message.content);
                              setEditError(undefined);
                              setEditingId(message.id);
                            }}
                          >
                            <Pencil aria-hidden="true" size={14} />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          aria-label={
                            copiedId === message.id
                              ? "已复制"
                              : copyFailedId === message.id
                                ? "复制失败，请手动选中文本复制"
                                : "复制这条消息"
                          }
                          data-tip={
                            copiedId === message.id
                              ? "已复制"
                              : copyFailedId === message.id
                                ? "复制失败，请手动选中文本复制"
                                : "复制"
                          }
                          className={
                            copiedId === message.id
                              ? "is-copied"
                              : copyFailedId === message.id
                                ? "is-copy-failed"
                                : undefined
                          }
                          onClick={() =>
                            void copyText(replyBarText).then((ok) => {
                              if (ok) {
                                setCopiedId(message.id);
                                setCopyFailedId(undefined);
                                window.setTimeout(() => setCopiedId(undefined), 1_500);
                              } else {
                                setCopiedId(undefined);
                                setCopyFailedId(message.id);
                                window.setTimeout(() => setCopyFailedId(undefined), 3_000);
                              }
                            })
                          }
                        >
                          {copiedId === message.id ? (
                            <Check aria-hidden="true" size={14} />
                          ) : (
                            <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
                          )}
                        </button>
                        {copyFailedId === message.id ? (
                          <span className="wa-copy-failed-hint" role="status">
                            复制失败，请手动选中文本复制
                          </span>
                        ) : null}
                        {message.role === "assistant" && speechPlayback ? (
                          <SpeechPlaybackButtons
                            phase={
                              speechPlayback.state?.id === speechId
                                ? speechPlayback.state.phase
                                : undefined
                            }
                            onToggle={() => speechPlayback.toggle(speechId, replyBarText)}
                            onStop={speechPlayback.stop}
                          />
                        ) : null}
                        {onRegenerate && message.kind !== "background-tab-outcome" ? (
                          <button
                            type="button"
                            aria-label="重新生成这条回复"
                            data-tip={editLocked ? "请先停止任务再重新生成" : "重新生成"}
                            disabled={editLocked}
                            onClick={() =>
                              void Promise.resolve(onRegenerate(message)).catch(() => undefined)
                            }
                          >
                            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        ) : null}
                        {message.role === "assistant" ? (
                          <button
                            type="button"
                            aria-label="从这条消息分叉"
                            data-tip="分叉"
                            onClick={() => onFork?.(message)}
                          >
                            <GitFork size={14} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        ) : null}
                        {completedTaskOrigin &&
                        message.role === "assistant" &&
                        renderedMessages.findLast((entry) => entry.message.role === "assistant")
                          ?.message.id === message.id ? (
                          <button
                            type="button"
                            className="wa-message-origin-link"
                            data-testid="message-task-origin-link"
                            title={completedTaskOrigin.url}
                            aria-label={`查看任务来源页面：${completedTaskOrigin.label}`}
                            onClick={completedTaskOrigin.onOpen}
                          >
                            <ArrowUpRight aria-hidden="true" size={12} />
                            <span>{completedTaskOrigin.label}</span>
                          </button>
                        ) : null}
                        <time
                          className="wa-message-time"
                          title={formatMessageTime(message.createdAt)}
                        >
                          <span className="wa-message-time-full">
                            {formatMessageTime(message.createdAt)}
                          </span>
                          <span className="wa-message-time-short">
                            {message.createdAt
                              ? SHORT_TIME_FORMATTER.format(new Date(message.createdAt))
                              : ""}
                          </span>
                        </time>
                      </fieldset>
                    )}
                  </li>
                );
                return (
                  <Fragment key={message.id}>
                    {item}
                    {leadingSummary && trailingCompactionAfterId === message.id ? (
                      <li className="wa-compaction-marker-entry">
                        <CompactionBoundaryMarker
                          message={leadingSummary}
                          onJumpToSummary={() => {
                            const card = scrollBoundaryRef.current?.querySelector<HTMLElement>(
                              `[data-summary-id="${leadingSummary.id}"]`,
                            );
                            card?.scrollIntoView({ behavior: "smooth", block: "start" });
                          }}
                        />
                      </li>
                    ) : null}
                  </Fragment>
                );
              })}
              {compactionFeedback ? (
                <li>
                  <CompactionFeedback state={compactionFeedback} onRetry={onRetryCompact} />
                </li>
              ) : null}
              {runStatus === "aborted" &&
              !streaming &&
              lastUserMessage &&
              displayEntries.at(-1)?.message.role === "user" ? (
                <li className="wa-aborted-turn-row" role="status">
                  <span>{t("chat.abortedTurnLabel")}</span>
                  {onRegenerate ? (
                    <button
                      type="button"
                      className="wa-aborted-turn-retry"
                      onClick={() => void onRegenerate(lastUserMessage)}
                    >
                      <RotateCcw aria-hidden="true" size={12} />
                      <span>{t("chat.abortedTurnRetry")}</span>
                    </button>
                  ) : null}
                </li>
              ) : null}
              {footer ? <li className="wa-message-approval">{footer}</li> : null}
              {showConversationProgress ? (
                <li
                  className="wa-conversation-progress"
                  data-phase={activityProjection.phase}
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  aria-label="Agent 活动"
                >
                  <span className="wa-conversation-progress-status">
                    <span className="wa-conversation-progress-label">
                      {/* Review: a real node so the pulse is directly sampleable via getComputedStyle. */}
                      <span className="wa-conversation-progress-dot" aria-hidden="true" />
                      {compact
                        ? activityProjection.phase === "approval"
                          ? "等待你的确认"
                          : progressDetail || activityProjection.label
                        : activityProjection.label}
                    </span>
                    {!compact && progressDetail ? (
                      <span className="wa-conversation-progress-detail">{progressDetail}</span>
                    ) : null}
                  </span>
                  {activityProjection.startedAt > 0 ? (
                    <ConversationProgressElapsed
                      startedAt={activityProjection.startedAt}
                      runStartedAt={runStartedAt}
                      compact={compact}
                      label={compact ? "· 已运行" : progressElapsedLabel}
                    />
                  ) : null}
                  {onStop ? (
                    <button
                      type="button"
                      className="wa-conversation-progress-stop"
                      aria-label="停止当前任务"
                      data-tip="停止当前任务"
                      disabled={stopping}
                      onClick={onStop}
                    >
                      <Square aria-hidden="true" size={11} fill="currentColor" />
                    </button>
                  ) : null}
                </li>
              ) : null}
            </ol>
          </>
        )}
      </div>
      {replySelection && onQuoteReply ? (
        <div
          className="wa-reply-selection-popover"
          role="toolbar"
          aria-label={t("chat.quoteReply.toolbarAria")}
          style={{ left: `${replySelection.left}px`, top: `${replySelection.top}px` }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className="wa-reply-selection-btn is-primary"
            onClick={() => {
              onQuoteReply({
                messageId: replySelection.messageId,
                text: replySelection.text,
              });
              document.getSelection()?.removeAllRanges();
              setReplySelection(undefined);
            }}
          >
            <CornerUpLeft aria-hidden="true" size={12} />
            <span>{t("chat.quoteReply.action")}</span>
          </button>
          <span className="wa-reply-selection-divider" aria-hidden="true" />
          <button
            type="button"
            className="wa-reply-selection-btn"
            onClick={() => {
              void copyText(replySelection.text);
              document.getSelection()?.removeAllRanges();
              setReplySelection(undefined);
            }}
          >
            <Copy aria-hidden="true" size={12} />
            <span>{t("chat.quoteReply.copy")}</span>
          </button>
        </div>
      ) : null}
      {scrollButtonRendered ? (
        <button
          type="button"
          className={`wa-scroll-to-bottom${newMessageCount > 0 ? " has-new-messages" : ""}${scrollButtonVisible ? "" : " is-exiting"}`}
          aria-hidden={!scrollButtonVisible}
          tabIndex={scrollButtonVisible ? 0 : -1}
          aria-label={
            newMessageCount > 0
              ? t("chat.newMessagesScrollToBottom", { count: newMessageCount })
              : t("chat.scrollToBottom")
          }
          title={
            newMessageCount > 0
              ? t("chat.newMessagesScrollToBottom", { count: newMessageCount })
              : t("chat.scrollToBottom")
          }
          onClick={(event) => {
            event.currentTarget.blur();
            activeScrollState.following = true;
            setNewMessageCount(0);
            setStreamingHasNewContent(false);
            setScrollButtonVisible(false);
            const boundary = scrollBoundaryRef.current;
            if (boundary) {
              scrollMessageListToBottom(boundary, !streaming);
              activeScrollState.scrollTop = boundary.scrollTop;
            }
            setScrollRevision((current) => current + 1);
          }}
        >
          {streamingHasNewContent && newMessageCount === 0 ? (
            <span className="wa-scroll-to-bottom-dot" aria-hidden="true" />
          ) : null}
          <ArrowDown aria-hidden="true" size={16} />
          {newMessageCount > 0 ? (
            <span className="wa-scroll-to-bottom-count">
              {t("chat.newMessagesCount", { count: newMessageCount })}
            </span>
          ) : null}
        </button>
      ) : null}
    </div>
  );
});

function MessageArtifactPreview({
  artifactId,
  index,
  onLoad,
  onPreview,
}: {
  artifactId: string;
  index: number;
  onLoad?: ((artifactId: string) => Promise<ResolvedArtifact>) | undefined;
  onPreview?: ((artifactId: string) => void) | undefined;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [artifact, setArtifact] = useState<ResolvedArtifact>();
  const [imageUrl, setImageUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!onLoad) return;
    let active = true;
    let objectUrl: string | undefined;
    const load = () => {
      void onLoad(artifactId)
        .then((value) => {
          if (!active) return;
          setArtifact(value);
          if (value.mimeType.startsWith("image/")) {
            objectUrl = URL.createObjectURL(value.blob);
            setImageUrl(objectUrl);
          }
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    };
    if (typeof IntersectionObserver === "undefined") {
      load();
    } else {
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer.disconnect();
          load();
        },
        { rootMargin: "240px" },
      );
      if (ref.current) observer.observe(ref.current);
      return () => {
        active = false;
        observer.disconnect();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifactId, onLoad]);

  const label = artifact?.name || `附件 ${index + 1}`;
  return (
    <button
      ref={ref}
      type="button"
      className={`wa-message-attachment-preview${imageUrl ? " is-image" : ""}`}
      aria-label={`预览附件 ${index + 1}${artifact?.name ? `：${artifact.name}` : ""}`}
      onClick={() => onPreview?.(artifactId)}
    >
      {imageUrl ? (
        <img src={imageUrl} alt={label} loading="lazy" />
      ) : (
        <Paperclip aria-hidden="true" size={13} />
      )}
      <span>{failed ? `附件 ${index + 1}` : label}</span>
      {!imageUrl ? <Eye aria-hidden="true" size={13} /> : null}
    </button>
  );
}

function ErrorNotice({
  message,
  latest,
  onRetry,
  onEditResend,
  onOpenSettings,
}: {
  message: CanonicalMessage;
  latest: boolean;
  onRetry?: (() => MessageActionResult) | undefined;
  onEditResend?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
}) {
  const presented = presentError(message.content);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  return (
    <div className="wa-error-card">
      <strong>{presented.summary}</strong>
      {presented.hint ? <span className="wa-error-hint">{presented.hint}</span> : null}
      {latest ? (
        <div className="wa-error-actions">
          {onRetry ? (
            <button
              type="button"
              className="wa-error-action-primary"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                void Promise.resolve(onRetry()).finally(() => setRetrying(false));
              }}
            >
              {retrying ? "重试中…" : "重试"}
            </button>
          ) : null}
          {onEditResend ? (
            <button type="button" className="wa-error-action-secondary" onClick={onEditResend}>
              编辑后重发
            </button>
          ) : null}
          {onOpenSettings && presented.settingsRelated ? (
            <button type="button" className="wa-error-action-secondary" onClick={onOpenSettings}>
              打开设置
            </button>
          ) : null}
          {presented.detail && presented.detail !== presented.summary ? (
            <button
              type="button"
              className="wa-error-action-quiet"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? "收起详情" : "详情"}
            </button>
          ) : null}
        </div>
      ) : null}
      {detailsOpen ? <pre className="wa-error-detail">{presented.detail}</pre> : null}
    </div>
  );
}
