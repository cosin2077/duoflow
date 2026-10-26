const key = (tabId: number) => `wa-active-run:${tabId}`;

export async function getActiveRun(tabId: number): Promise<string | undefined> {
  const value = chrome.storage?.session
    ? (await chrome.storage.session.get(key(tabId)))[key(tabId)]
    : await chrome.runtime.sendMessage({ type: "wa.active-run.get", tabId });
  return typeof value === "string" && value ? value : undefined;
}

export async function setActiveRun(tabId: number, runId: string | undefined): Promise<void> {
  if (!chrome.storage?.session) {
    await chrome.runtime.sendMessage({ type: "wa.active-run.set", tabId, runId });
    return;
  }
  if (runId) await chrome.storage.session.set({ [key(tabId)]: runId });
  else await chrome.storage.session.remove(key(tabId));
  await chrome.runtime.sendMessage({ type: "wa.active-run.changed", tabId, runId });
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
