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

export function createChromeBrowserController(options?: {
  onTabCreated?: (tabId: number) => void;
}): BrowserController {
  return new BrowserController({
    async focusWindow(windowId) {
      await chrome.windows.update(windowId, { focused: true });
    },
    query: async (query) => (await chrome.tabs.query(query)).map(normalizeChromeTab),
    get: async (tabId) => normalizeChromeTab(await chrome.tabs.get(tabId)),
    create: async (input) => {
      const normalized = normalizeChromeTab(await chrome.tabs.create(input));
      options?.onTabCreated?.(normalized.id);
      return normalized;
    },
    update: async (tabId, input) => normalizeChromeTab(await chrome.tabs.update(tabId, input)),
    reload: (tabId, input) => chrome.tabs.reload(tabId, input),
    duplicate: async (tabId) => normalizeChromeTab(await chrome.tabs.duplicate(tabId)),
    move: async (tabIds, input) =>
      (await chrome.tabs.move(nonEmptyTabIds(tabIds), input)).map(normalizeChromeTab),
    group: async (input) => {
      const tabIds = nonEmptyTabIds(input.tabIds);
      if (input.title) {
        try {
          const firstTab = await chrome.tabs.get(tabIds[0]);
          if (firstTab.windowId !== undefined) {
            const existing = await chrome.tabGroups.query({
              windowId: firstTab.windowId,
              title: input.title,
            });
            const primary = existing[0];
            if (primary) {
              return chrome.tabs.group({ tabIds, groupId: primary.id });
            }
          }
        } catch {
          // Fall through to standard group creation.
        }
      }
      return chrome.tabs.group({ tabIds });
    },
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
