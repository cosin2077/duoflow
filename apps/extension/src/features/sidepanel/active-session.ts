import type { AgentRun, ConversationId } from "@web-assist/contracts";

export interface SidePanelActiveSession {
  runId?: AgentRun["id"] | undefined;
  conversationId?: ConversationId | undefined;
}

const STORAGE_PREFIX = "wa-sidepanel-active-session:";

async function currentWindowKey(): Promise<string | undefined> {
  if (typeof chrome === "undefined" || !chrome.storage?.session) return undefined;
  try {
    if (chrome.windows?.getCurrent) {
      const current = await chrome.windows.getCurrent();
      if (typeof current.id === "number" && current.id >= 0) {
        return `${STORAGE_PREFIX}${current.id}`;
      }
    }
  } catch {
    // Fall back to a window-agnostic key when window lookup is unavailable.
  }
  return `${STORAGE_PREFIX}default`;
}

export async function getSidePanelActiveSession(): Promise<SidePanelActiveSession | undefined> {
  const storageKey = await currentWindowKey();
  if (!storageKey) return undefined;
  try {
    const stored = await chrome.storage.session.get(storageKey);
    const raw = stored[storageKey];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const candidate = raw as { runId?: unknown; conversationId?: unknown };
    const runId =
      typeof candidate.runId === "string" && candidate.runId
        ? (candidate.runId as AgentRun["id"])
        : undefined;
    const conversationId =
      typeof candidate.conversationId === "string" && candidate.conversationId
        ? (candidate.conversationId as ConversationId)
        : undefined;
    if (!runId && !conversationId) return undefined;
    return {
      ...(runId === undefined ? {} : { runId }),
      ...(conversationId === undefined ? {} : { conversationId }),
    };
  } catch {
    return undefined;
  }
}

export async function setSidePanelActiveSession(
  value: SidePanelActiveSession | undefined,
): Promise<void> {
  const storageKey = await currentWindowKey();
  if (!storageKey) return;
  try {
    if (!value || (!value.runId && !value.conversationId)) {
      await chrome.storage.session.remove(storageKey);
      return;
    }
    await chrome.storage.session.set({
      [storageKey]: {
        ...(value.runId === undefined ? {} : { runId: value.runId }),
        ...(value.conversationId === undefined ? {} : { conversationId: value.conversationId }),
      },
    });
  } catch {
    // Best-effort persistence across Side Panel close/reopen.
  }
}
