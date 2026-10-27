const key = (tabId: number) => `wa-active-run:${tabId}`;

export async function getActiveRun(tabId: number): Promise<string | undefined> {
  try {
    if (chrome.storage?.session) {
      const stored = await chrome.storage.session.get(key(tabId));
      const value = stored[key(tabId)];
      return typeof value === "string" && value ? value : undefined;
    }
  } catch {
    // Session storage may be restricted in untrusted contexts; fall through to background message
  }
  try {
    const value = await chrome.runtime.sendMessage({ type: "wa.active-run.get", tabId });
    return typeof value === "string" && value ? value : undefined;
  } catch {
    return undefined;
  }
}

export async function setActiveRun(tabId: number, runId: string | undefined): Promise<void> {
  try {
    if (chrome.storage?.session) {
      if (runId) await chrome.storage.session.set({ [key(tabId)]: runId });
      else await chrome.storage.session.remove(key(tabId));
      await chrome.runtime.sendMessage({ type: "wa.active-run.changed", tabId, runId });
      return;
    }
  } catch {
    // Fallback to background routing if content script cannot write chrome.storage.session directly
  }
  try {
    await chrome.runtime.sendMessage({ type: "wa.active-run.set", tabId, runId });
  } catch {
    // Ignore background communication errors when unmounted/unloaded
  }
}

export function subscribeActiveRun(
  tabId: number,
  listener: (runId: string | undefined) => void,
): () => void {
  const receive = (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const value = message as { type?: string; tabId?: number; runId?: unknown };
    if (value.type === "wa.active-run.changed" && value.tabId === tabId)
      listener(typeof value.runId === "string" ? value.runId : undefined);
  };
  chrome.runtime.onMessage.addListener(receive);
  return () => chrome.runtime.onMessage.removeListener(receive);
}
