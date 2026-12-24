import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  type ConversationId,
  createId,
  MessageIdSchema,
} from "@duoflow/contracts";
import { parsePromptEnvelopeXml, stringifyPromptEnvelope } from "./prompt-envelope";

export interface LocalDateStamp {
  isoDate: string;
  weekday: string;
  utcOffset: string;
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export function formatLocalDateStamp(now: Date | number = Date.now()): LocalDateStamp {
  const date = now instanceof Date ? now : new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const weekday = WEEKDAYS[date.getDay()] ?? "";
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(offsetMin);
  const hh = String(Math.floor(absMin / 60)).padStart(2, "0");
  const mm = String(absMin % 60).padStart(2, "0");
  return {
    isoDate: `${year}-${month}-${day}`,
    weekday,
    utcOffset: `UTC${sign}${hh}:${mm}`,
  };
}

export function formatCurrentLocalDateAnnouncement(
  now: Date | number = Date.now(),
  changed = false,
): string {
  const { isoDate, weekday, utcOffset } = formatLocalDateStamp(now);
  if (changed) {
    return `日期已跨天，当前本地日期已更新为 ${isoDate}（${weekday}，${utcOffset}）；后续涉及“今天/明天/后天/下周”等相对日期以此为准，无需主动向用户报时。`;
  }
  return `当前日期：${isoDate}（${weekday}，${utcOffset}）；处理“今天/明天/后天/下周”等相对日期时直接以此为准，无需调用外部时间 API。`;
}

export function buildCurrentDateContextContent(
  now: Date | number = Date.now(),
  changed = false,
): string {
  const stamp = formatLocalDateStamp(now);
  return stringifyPromptEnvelope(
    "context",
    "current-date",
    "runtime",
    formatCurrentLocalDateAnnouncement(now, changed),
    { date: stamp.isoDate },
  );
}

export function createCurrentDateContextMessage(
  conversationId: ConversationId,
  now: number,
  changed = false,
): CanonicalMessage {
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId,
    role: "user",
    content: buildCurrentDateContextContent(now, changed),
    createdAt: now,
    updatedAt: now,
  });
}

export function extractCurrentDateFromMessage(
  message: Pick<CanonicalMessage, "content">,
): string | undefined {
  const parsed = parsePromptEnvelopeXml(message.content);
  if (!parsed || parsed.kind !== "context" || parsed.attrs.source !== "current-date") {
    return undefined;
  }
  return parsed.attrs.date || undefined;
}

function isRealTimelineMessage(message: CanonicalMessage): boolean {
  return (
    message.role !== "system" &&
    message.kind !== "notice" &&
    message.contextSummary === undefined &&
    extractCurrentDateFromMessage(message) === undefined
  );
}

/**
 * Deterministically injects append-only `<duoflow_context source="current-date">` messages into
 * the active conversation window (after the latest compaction boundary, if any) based on each
 * message's persisted `createdAt` timestamp and current clock `now`.
 *
 * Why this preserves KV Prompt Cache across midnight rollovers:
 * - Static system prompt stays byte-identical across calendar days.
 * - The initial date stays anchored to the first message in the active window (never rewritten).
 * - Crossing midnight only appends a date-change notice at a safe non-tool boundary right before
 *   the first message on the new calendar day (or at the tail if `now` crossed midnight first).
 */
export function injectAppendOnlyCurrentDateMessages(
  conversationId: ConversationId,
  history: readonly CanonicalMessage[],
  now: number = Date.now(),
): CanonicalMessage[] {
  const latestSummaryIndex = history.findLastIndex(
    (message) => message.contextSummary !== undefined,
  );
  const latestSummary = latestSummaryIndex < 0 ? undefined : history[latestSummaryIndex];
  const throughIndex = latestSummary?.contextSummary
    ? history.findIndex(({ id }) => id === latestSummary.contextSummary?.throughMessageId)
    : -1;
  const activeStart =
    latestSummaryIndex < 0 ? 0 : throughIndex < 0 ? latestSummaryIndex + 1 : throughIndex + 1;

  const prefix = history.slice(0, activeStart);
  const active = history.slice(activeStart);
  const output: CanonicalMessage[] = [...prefix];

  let activeIndex = 0;
  while (activeIndex < active.length && active[activeIndex]?.contextSummary !== undefined) {
    output.push(active[activeIndex]!);
    activeIndex += 1;
  }
  const remainingActive = active.slice(activeIndex);

  const firstReal = remainingActive.find(isRealTimelineMessage);
  const initialTimestamp = firstReal?.createdAt ?? now;
  let lastAnnouncedDate = formatLocalDateStamp(initialTimestamp).isoDate;
  output.push(createCurrentDateContextMessage(conversationId, initialTimestamp, false));

  for (const message of remainingActive) {
    if (extractCurrentDateFromMessage(message) !== undefined) {
      output.push(message);
      const parsedDate = extractCurrentDateFromMessage(message);
      if (parsedDate) lastAnnouncedDate = parsedDate;
      continue;
    }
    // Never insert a user-role context message immediately before a `tool` receipt,
    // which must remain strictly contiguous after its `assistant(toolCalls)` message.
    if (
      (message.role === "user" || message.role === "assistant") &&
      message.kind !== "notice" &&
      message.contextSummary === undefined
    ) {
      const msgDate = formatLocalDateStamp(message.createdAt).isoDate;
      if (msgDate !== lastAnnouncedDate) {
        output.push(createCurrentDateContextMessage(conversationId, message.createdAt, true));
        lastAnnouncedDate = msgDate;
      }
    }
    output.push(message);
  }

  const nowDate = formatLocalDateStamp(now).isoDate;
  const lastActive = active.at(-1);
  const hasPendingToolCalls =
    lastActive?.role === "assistant" && (lastActive.toolCalls?.length ?? 0) > 0;
  if (nowDate !== lastAnnouncedDate && !hasPendingToolCalls) {
    output.push(createCurrentDateContextMessage(conversationId, now, true));
  }

  return output;
}

/**
 * For long-running in-memory `runAgent` loops that cross local midnight without rebuilding the
 * outer context, append a single cross-day date notice once the active transcript already opted
 * into append-only `current-date` tracking.
 */
export function ensureTranscriptCurrentDateRollover(
  transcript: CanonicalMessage[],
  conversationId: ConversationId,
  now: number = Date.now(),
): boolean {
  let latestDate: string | undefined;
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    const candidate = transcript[i];
    if (!candidate) continue;
    if (candidate.contextSummary !== undefined) break;
    const found = extractCurrentDateFromMessage(candidate);
    if (found) {
      latestDate = found;
      break;
    }
  }
  if (!latestDate) return false;
  const currentDate = formatLocalDateStamp(now).isoDate;
  if (currentDate === latestDate) return false;
  const lastMessage = transcript.at(-1);
  if (lastMessage?.role === "assistant" && (lastMessage.toolCalls?.length ?? 0) > 0) {
    return false;
  }
  transcript.push(createCurrentDateContextMessage(conversationId, now, true));
  return true;
}
