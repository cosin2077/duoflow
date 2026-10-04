import type { SettingsContext } from "./contracts";

interface TabsQuery {
  query(queryInfo: chrome.tabs.QueryInfo): Promise<Array<Pick<chrome.tabs.Tab, "url">>>;
}

export async function loadActiveSettingsContext(tabs: TabsQuery): Promise<SettingsContext> {
  const [tab] = await tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.url) return {};
  try {
    const url = new URL(tab.url);
    if (!["http:", "https:"].includes(url.protocol) || !url.host) return {};
    return { siteKey: url.host, siteOrigin: url.origin };
  } catch {
    return {};
  }
}
