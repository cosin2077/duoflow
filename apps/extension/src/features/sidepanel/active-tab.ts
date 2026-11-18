export interface FollowedTab {
  id: number;
  windowId?: number | undefined;
  url?: string | undefined;
  title?: string | undefined;
  /** R11: tabs.Tab.favIconUrl 透传，供侧栏目标 chip 显示真实 favicon。 */
  favIconUrl?: string | undefined;
}

export interface ActiveTabSource {
  /** Calls `listener` with the active tab of the panel's window now and on every change. */
  follow(listener: (tab: FollowedTab | undefined) => void): () => void;
}

function toFollowed(tab: chrome.tabs.Tab | undefined): FollowedTab | undefined {
  if (!tab || tab.id === undefined || tab.id < 0) return undefined;
  return {
    id: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    title: tab.title,
    favIconUrl: tab.favIconUrl,
  };
}

export const chromeActiveTabSource: ActiveTabSource = {
  follow(listener) {
    let active = true;
    let windowId: number | undefined;
    let currentId: number | undefined;
    let requestVersion = 0;
    const publish = (tab: chrome.tabs.Tab | undefined) => {
      if (!active) return;
      const followed = toFollowed(tab);
      currentId = followed?.id;
      listener(followed);
    };
    const refresh = () => {
      const version = ++requestVersion;
      const query: chrome.tabs.QueryInfo =
        windowId === undefined ? { active: true, currentWindow: true } : { active: true, windowId };
      void chrome.tabs.query(query).then((found) => {
        if (version === requestVersion) publish(found[0]);
      });
    };
    void chrome.windows
      .getCurrent()
      .then((window) => {
        windowId = window.id;
      })
      .catch(() => undefined)
      .finally(refresh);
    const onActivated = (info: { tabId: number; windowId: number }) => {
      if (windowId === undefined || info.windowId === windowId) {
        currentId = info.tabId;
        // Until the new tab's URL is known, the old browsing context is unsafe to use.
        listener(undefined);
        const version = ++requestVersion;
        const query: chrome.tabs.QueryInfo =
          windowId === undefined
            ? { active: true, currentWindow: true }
            : { active: true, windowId };
        // A panel query can come back empty when the activated tab is in another window.
        // Wait for both reads and keep the direct tab when the query has nothing.
        void Promise.all([
          chrome.tabs.query(query).then(
            (found) => found[0],
            () => undefined,
          ),
          chrome.tabs.get(info.tabId).then(
            (tab) => tab,
            () => undefined,
          ),
        ]).then(([queried, direct]) => {
          if (version !== requestVersion) return;
          const next =
            queried?.id === info.tabId ? queried : direct?.active === false ? undefined : direct;
          publish(next);
        });
      }
    };
    const onUpdated = (
      tabId: number,
      change: { status?: string; title?: string; url?: string; favIconUrl?: string },
      tab: chrome.tabs.Tab,
    ) => {
      if (tabId !== currentId) return;
      if (
        change.status === "complete" ||
        change.title !== undefined ||
        change.url !== undefined ||
        change.favIconUrl !== undefined
      ) {
        requestVersion += 1;
        publish(tab);
      }
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      active = false;
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  },
};
