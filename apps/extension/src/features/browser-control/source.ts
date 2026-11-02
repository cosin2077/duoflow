import { BrowserController } from "./controller";

function normalizeChromeTab(tab: chrome.tabs.Tab | undefined) {
  if (!tab) throw new Error("Chrome did not return a Tab");
  if (tab.id === undefined) throw new Error("Chrome Tab has no identifier");
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    active: tab.active,
    pinned: tab.pinned,
    ...(tab.mutedInfo === undefined ? {} : { mutedInfo: { muted: tab.mutedInfo.muted } }),
    discarded: tab.discarded,
    groupId: tab.groupId,
    ...(tab.url === undefined ? {} : { url: tab.url }),
    ...(tab.title === undefined ? {} : { title: tab.title }),
    ...(tab.favIconUrl === undefined ? {} : { favIconUrl: tab.favIconUrl }),
  };
}

function nonEmptyTabIds(tabIds: number[]): [number, ...number[]] {
  const [first, ...rest] = tabIds;
  if (first === undefined) throw new Error("At least one Tab ID is required");
  return [first, ...rest];
}

export function createChromeBrowserController(): BrowserController {
  return new BrowserController({
    async focusWindow(windowId) {
      await chrome.windows.update(windowId, { focused: true });
    },
    query: async (query) => (await chrome.tabs.query(query)).map(normalizeChromeTab),
    get: async (tabId) => normalizeChromeTab(await chrome.tabs.get(tabId)),
    create: async (input) => normalizeChromeTab(await chrome.tabs.create(input)),
    update: async (tabId, input) => normalizeChromeTab(await chrome.tabs.update(tabId, input)),
    reload: (tabId, input) => chrome.tabs.reload(tabId, input),
    duplicate: async (tabId) => normalizeChromeTab(await chrome.tabs.duplicate(tabId)),
    move: async (tabIds, input) =>
      (await chrome.tabs.move(nonEmptyTabIds(tabIds), input)).map(normalizeChromeTab),
    group: (input) => chrome.tabs.group({ tabIds: nonEmptyTabIds(input.tabIds) }),
    async updateGroup(groupId, input) {
      await chrome.tabGroups.update(groupId, {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.color === undefined
          ? {}
          : { color: input.color as NonNullable<chrome.tabGroups.UpdateProperties["color"]> }),
      });
    },
    async ungroup(tabIds) {
      await chrome.tabs.ungroup(nonEmptyTabIds(tabIds));
    },
    discard: async (tabId) => normalizeChromeTab(await chrome.tabs.discard(tabId)),
    remove: (tabIds) => chrome.tabs.remove(tabIds),
    captureVisibleTab: (windowId, input) => chrome.tabs.captureVisibleTab(windowId, input),
  });
}
