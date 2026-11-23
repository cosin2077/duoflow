import type { AgentRun } from "@web-assist/contracts";

const UNREAD_COMPLETED_STORAGE_KEY = "wa.unreadCompletedConversations.v1";

export function isActiveBackgroundStatus(status: AgentRun["status"]): boolean {
  return (
    status === "created" ||
    status === "running" ||
    status === "waiting_model" ||
    status === "waiting_tool" ||
    status === "waiting_document" ||
    status === "paused"
  );
}

export function readStoredUnreadCompleted(): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(UNREAD_COMPLETED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const entries = Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    return Object.fromEntries(entries.slice(-100));
  } catch {
    return {};
  }
}

export function writeStoredUnreadCompleted(next: Record<string, string>): void {
  try {
    const entries = Object.entries(next).slice(-100);
    if (entries.length === 0) {
      globalThis.localStorage?.removeItem(UNREAD_COMPLETED_STORAGE_KEY);
      return;
    }
    globalThis.localStorage?.setItem(
      UNREAD_COMPLETED_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries)),
    );
  } catch {
    // Storage may be unavailable in tests or restricted contexts.
  }
}
