import type { RunStatus } from "@duoflow/contracts";
import type { ConversationListItem } from "./ConversationMenu";

export const ACTIVE_CONVERSATION_STATUSES: RunStatus[] = [
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
];

/** A never-used 新对话 (no user message, nothing queued, not running) is noise in history. */
export function isEmptyDraftConversation(
  conversation: ConversationListItem,
  activeRunId?: string,
): boolean {
  if (conversation.runId === activeRunId) return false;
  if (ACTIVE_CONVERSATION_STATUSES.includes(conversation.status)) return false;
  if ((conversation.queueCount ?? 0) > 0 || (conversation.fileCount ?? 0) > 0) return false;
  if (conversation.messages !== undefined && conversation.messages.length > 0) {
    return !conversation.messages.some((message) => message.role === "user");
  }
  if (conversation.hasMessages !== undefined) return !conversation.hasMessages;
  if (conversation.messages === undefined) return false;
  return true;
}

export function formatConversationClock(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatWorkbenchDate(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** History headers always carry the calendar date; 今天/昨天 stay as a prefix for scanning. */
export function formatConversationDay(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  const day = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  if (date.toDateString() === new Date(now).toDateString()) return `今天 · ${day}`;
  if (date.toDateString() === new Date(now - 86_400_000).toDateString()) return `昨天 · ${day}`;
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  if (date.getTime() >= weekStart.getTime()) return `${WEEKDAYS[date.getDay()] ?? ""} · ${day}`;
  return day;
}
