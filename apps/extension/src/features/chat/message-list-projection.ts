import type { CanonicalMessage, CanonicalToolCall } from "@duoflow/contracts";
import type { Translator } from "@duoflow/i18n";

export const MESSAGE_RENDER_BATCH = 100;
/** Upper bound for the per-conversation scroll memory; visited conversations are otherwise unbounded. */
export const MAX_CONVERSATION_SCROLL_STATES = 64;
export const CONVERSATION_SCROLL_STORAGE_KEY = "duoflow:conversation-scroll-positions:v1";

export interface ConversationScrollState {
  scrollTop: number;
  following: boolean;
}

export function loadPersistedScrollStates(): Map<string, ConversationScrollState> {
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

export function persistScrollStates(states: Map<string, ConversationScrollState>): void {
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

export const SHORT_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function scrollMessageListToBottom(boundary: HTMLElement, smooth: boolean): void {
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (smooth && !reducedMotion && typeof boundary.scrollTo === "function") {
    boundary.scrollTo({ top: boundary.scrollHeight, behavior: "smooth" });
  } else {
    boundary.scrollTop = boundary.scrollHeight;
  }
}

export function formatSkillRecordingUserSummary(content: string): string | null {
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

export function formatUserInputAnswerSummary(content: string, t: Translator): string | null {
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

export function formatMessageTime(timestamp: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatConversationProgressElapsed(elapsedMs: number, locale = "zh-CN"): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1_000));
  const isZh = locale.toLowerCase().startsWith("zh");
  if (seconds >= 3_600) {
    const hours = Math.floor(seconds / 3_600);
    const mins = Math.floor((seconds % 3_600) / 60);
    return isZh ? `${hours}小时${mins}分` : `${hours}h ${mins}m`;
  }
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return isZh ? `${mins}分${secs}秒` : `${mins}m ${secs}s`;
  }
  return isZh ? `${seconds}秒` : `${seconds}s`;
}

export function shouldShowAssistantTrace(message: CanonicalMessage, streaming: boolean): boolean {
  return (
    (streaming && !message.content.trim()) ||
    Boolean(message.reasoning?.trim()) ||
    Boolean(message.toolCalls?.length) ||
    Boolean(message.traceError) ||
    Boolean(message.incompleteReason) ||
    message.runOutcome === "aborted" ||
    message.runOutcome === "error" ||
    message.runOutcome === "limit"
  );
}

export interface RenderMessage {
  message: CanonicalMessage;
  toolResults: CanonicalMessage[];
}

export function projectMessagesForDisplay(messages: CanonicalMessage[]): RenderMessage[] {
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
 * the whole reply.
 */
export interface ReplyPresentation {
  speakerIds: ReadonlySet<string>;
  stepsByBarId: ReadonlyMap<string, CanonicalMessage[]>;
}

export function deriveReplyPresentation(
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
  }
  settle();
  return { speakerIds, stepsByBarId };
}

export function replyCopyText(steps: readonly CanonicalMessage[]): string {
  return steps
    .map((step) => step.content.trim())
    .filter(Boolean)
    .join("\n\n");
}

export interface TraceRoundSegment {
  id: string;
  reasoning?: string | undefined;
  toolCalls: CanonicalToolCall[];
  toolResults: CanonicalMessage[];
  traceDurationMs?: number | undefined;
  streaming: boolean;
  thinking: boolean;
}

export interface MergedCompactTrace {
  reasoning?: string | undefined;
  toolCalls: CanonicalToolCall[];
  toolResults: CanonicalMessage[];
  segments: TraceRoundSegment[];
  runOutcome?: CanonicalMessage["runOutcome"] | undefined;
  incompleteReason?: string | undefined;
  traceError?: string | undefined;
  traceDurationMs?: number | undefined;
  runDurationMs?: number | undefined;
  streaming: boolean;
  thinking: boolean;
}

export interface DisplayMessageEntry {
  message: CanonicalMessage;
  toolResults: CanonicalMessage[];
  mergedTrace?: MergedCompactTrace | undefined;
}

export function mergeCompactTraceEntries(
  entries: ReadonlyArray<{ message: CanonicalMessage; toolResults: CanonicalMessage[] }>,
  streamingAssistantId: string | undefined,
): MergedCompactTrace {
  const reasonings: string[] = [];
  const toolCalls: CanonicalToolCall[] = [];
  const toolResults: CanonicalMessage[] = [];
  const segments: TraceRoundSegment[] = [];
  let traceDurationMs: number | undefined;
  let runDurationMs: number | undefined;
  let runOutcome: CanonicalMessage["runOutcome"] | undefined;
  let incompleteReason: string | undefined;
  let traceError: string | undefined;
  let streaming = false;

  for (const { message, toolResults: results } of entries) {
    const r = message.reasoning?.trim();
    const calls = message.toolCalls ?? [];
    const isMessageStreaming = message.id === streamingAssistantId;
    const isMessageThinking = Boolean(
      isMessageStreaming && r && !message.content.trim() && !calls.length,
    );
    if (r && reasonings[reasonings.length - 1] !== r) reasonings.push(r);
    if (calls.length) toolCalls.push(...calls);
    if (results.length) toolResults.push(...results);
    if (r || calls.length || isMessageThinking) {
      const prevSegment = segments[segments.length - 1];
      const duplicateReasoningOnly =
        Boolean(r) &&
        calls.length === 0 &&
        prevSegment !== undefined &&
        prevSegment.toolCalls.length === 0 &&
        prevSegment.reasoning === r;
      if (duplicateReasoningOnly && prevSegment) {
        if (typeof message.traceDurationMs === "number") {
          prevSegment.traceDurationMs =
            (prevSegment.traceDurationMs ?? 0) + message.traceDurationMs;
        }
        prevSegment.streaming = prevSegment.streaming || isMessageStreaming;
        prevSegment.thinking = prevSegment.thinking || isMessageThinking;
      } else {
        segments.push({
          id: message.id,
          reasoning: r || undefined,
          toolCalls: calls,
          toolResults: results,
          traceDurationMs: message.traceDurationMs,
          streaming: isMessageStreaming,
          thinking: isMessageThinking,
        });
      }
    }
    if (typeof message.traceDurationMs === "number") {
      traceDurationMs = (traceDurationMs ?? 0) + message.traceDurationMs;
    }
    if (typeof message.runDurationMs === "number") runDurationMs = message.runDurationMs;
    if (message.runOutcome !== undefined) runOutcome = message.runOutcome;
    if (message.incompleteReason !== undefined) incompleteReason = message.incompleteReason;
    if (message.traceError !== undefined) traceError = message.traceError;
    if (isMessageStreaming) streaming = true;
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
    segments,
    runOutcome,
    incompleteReason,
    traceError,
    traceDurationMs,
    runDurationMs,
    streaming,
    thinking,
  };
}

export function groupCompactDisplayMessages(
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
