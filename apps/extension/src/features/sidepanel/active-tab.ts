import { setRpcTargetTab } from "../../platform/messaging/client";

export interface FollowedTab {
  id: number;
  windowId?: number | undefined;
  url?: string | undefined;
  title?: string | undefined;
}

export interface ActiveTabSource {
  /** Calls `listener` with the active tab of the panel's window now and on every change. */
  follow(listener: (tab: FollowedTab | undefined) => void): () => void;
}

function toFollowed(tab: chrome.tabs.Tab | undefined): FollowedTab | undefined {
  if (!tab || tab.id === undefined || tab.id < 0) return undefined;
  return { id: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title };
}

export const chromeActiveTabSource: ActiveTabSource = {
  follow(listener) {
    let active = true;
    let windowId: number | undefined;
    let currentId: number | undefined;
    const publish = (tab: chrome.tabs.Tab | undefined) => {
      if (!active) return;
      const followed = toFollowed(tab);
      currentId = followed?.id;
      setRpcTargetTab(currentId);
      listener(followed);
    };
    const refresh = () => {
      const query: chrome.tabs.QueryInfo =
        windowId === undefined ? { active: true, currentWindow: true } : { active: true, windowId };
      void chrome.tabs.query(query).then((found) => publish(found[0]));
    };
    void chrome.windows
      .getCurrent()
      .then((window) => {
        windowId = window.id;
      })
      .catch(() => undefined)
      .finally(refresh);
    const onActivated = (info: { tabId: number; windowId: number }) => {
      if (windowId === undefined || info.windowId === windowId) refresh();
    };
    const onUpdated = (
      tabId: number,
      change: { status?: string; title?: string; url?: string },
      tab: chrome.tabs.Tab,
    ) => {
      if (tabId !== currentId) return;
      if (change.status === "complete" || change.title !== undefined || change.url !== undefined)
        publish(tab);
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      active = false;
      setRpcTargetTab(undefined);
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  },
};
