import type { AgentRun, ConversationId } from "@duoflow/contracts";

export interface SidePanelActiveSession {
  runId?: AgentRun["id"] | undefined;
  conversationId?: ConversationId | undefined;
}

const STORAGE_PREFIX = "wa-sidepanel-active-session:";
const LOCAL_FALLBACK_KEY = "wa-sidepanel-active-session:local-v1";
const MAX_STORED_WINDOWS = 8;

interface PersistedLocalSessions {
  windows: Record<string, SidePanelActiveSession>;
  last?: SidePanelActiveSession | undefined;
}

function normalizeSession(raw: unknown): SidePanelActiveSession | undefined {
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
}

function parseLocalSessions(raw: unknown): PersistedLocalSessions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { windows: {} };
  }
  const obj = raw as { windows?: unknown; last?: unknown };
  const windows: Record<string, SidePanelActiveSession> = {};
  if (obj.windows && typeof obj.windows === "object" && !Array.isArray(obj.windows)) {
    for (const [key, entry] of Object.entries(obj.windows as Record<string, unknown>)) {
      const normalized = normalizeSession(entry);
      if (normalized) windows[key] = normalized;
    }
  }
  const last = normalizeSession(obj.last);
  return {
    windows,
    ...(last === undefined ? {} : { last }),
  };
}

export function hasSidePanelActiveSessionStorage(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.storage?.session || chrome.storage?.local);
}

async function currentWindowKey(): Promise<string | undefined> {
  if (!hasSidePanelActiveSessionStorage()) return undefined;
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
  if (chrome.storage?.session) {
    try {
      const stored = await chrome.storage.session.get(storageKey);
      const fromSession = normalizeSession(stored[storageKey]);
      if (fromSession) return fromSession;
    } catch {
      // Fall through to local storage fallback.
    }
  }
  if (chrome.storage?.local) {
    try {
      const stored = await chrome.storage.local.get(LOCAL_FALLBACK_KEY);
      const local = parseLocalSessions(stored[LOCAL_FALLBACK_KEY]);
      return local.windows[storageKey] ?? local.last;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function setSidePanelActiveSession(
  value: SidePanelActiveSession | undefined,
): Promise<void> {
  const storageKey = await currentWindowKey();
  if (!storageKey) return;
  const normalized = normalizeSession(value);

  if (chrome.storage?.session) {
    try {
      if (!normalized) {
        await chrome.storage.session.remove(storageKey);
      } else {
        await chrome.storage.session.set({ [storageKey]: normalized });
      }
    } catch {
      // Best-effort session storage persistence.
    }
  }

  if (chrome.storage?.local) {
    try {
      const stored = await chrome.storage.local.get(LOCAL_FALLBACK_KEY);
      const local = parseLocalSessions(stored[LOCAL_FALLBACK_KEY]);
      if (!normalized) {
        delete local.windows[storageKey];
        delete local.last;
        if (Object.keys(local.windows).length === 0) {
          await chrome.storage.local.remove(LOCAL_FALLBACK_KEY);
        } else {
          await chrome.storage.local.set({ [LOCAL_FALLBACK_KEY]: local });
        }
        return;
      }
      // Re-insert so the active window stays newest for bounded eviction.
      delete local.windows[storageKey];
      local.windows[storageKey] = normalized;
      const keys = Object.keys(local.windows);
      if (keys.length > MAX_STORED_WINDOWS) {
        for (const staleKey of keys.slice(0, keys.length - MAX_STORED_WINDOWS)) {
          delete local.windows[staleKey];
        }
      }
      local.last = normalized;
      await chrome.storage.local.set({ [LOCAL_FALLBACK_KEY]: local });
    } catch {
      // Best-effort durable persistence across extension disable/enable and reload.
    }
  }
}
