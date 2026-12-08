import { afterEach, describe, expect, it, vi } from "vitest";
import { chromeActiveTabSource, type FollowedTab } from "./active-tab";

function tab(id: number, url = `https://example.test/${id}`) {
  return { id, windowId: 7, url, title: `Tab ${id}` };
}

function harness() {
  const queries: Array<(tabs: ReturnType<typeof tab>[]) => void> = [];
  let activate: (info: { tabId: number; windowId: number }) => void = () => undefined;
  let update: (
    tabId: number,
    change: { status?: string; title?: string; url?: string; favIconUrl?: string },
    current: ReturnType<typeof tab> & { favIconUrl?: string },
  ) => void = () => undefined;
  let remove: (tabId: number, removeInfo: { windowId?: number }) => void = () => undefined;
  const query = vi.fn(
    () =>
      new Promise<ReturnType<typeof tab>[]>((resolve) => {
        queries.push(resolve);
      }),
  );
  vi.stubGlobal("chrome", {
    windows: { getCurrent: async () => ({ id: 7 }) },
    tabs: {
      query,
      get: vi.fn(async (id: number) => tab(id)),
      onActivated: {
        addListener: (listener: typeof activate) => {
          activate = listener;
        },
        removeListener: vi.fn(),
      },
      onUpdated: {
        addListener: (listener: typeof update) => {
          update = listener;
        },
        removeListener: vi.fn(),
      },
      onRemoved: {
        addListener: (listener: typeof remove) => {
          remove = listener;
        },
        removeListener: vi.fn(),
      },
    },
  });
  return {
    queries,
    query,
    activate: (id: number) => activate({ tabId: id, windowId: 7 }),
    update: (...args: Parameters<typeof update>) => update(...args),
    remove: (id: number, windowId = 7) => remove(id, { windowId }),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("chromeActiveTabSource", () => {
  it("publishes a late favicon update only for the currently bound tab", async () => {
    const browser = harness();
    const seen: Array<FollowedTab | undefined> = [];
    const stop = chromeActiveTabSource.follow((current) => seen.push(current));
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(1));
    browser.queries[0]?.([tab(1)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(1));
    const favicon = "https://example.test/favicon.ico";
    browser.update(1, { favIconUrl: favicon }, { ...tab(1), favIconUrl: favicon });
    expect(seen.at(-1)?.favIconUrl).toBe(favicon);
    const count = seen.length;
    browser.update(2, { favIconUrl: favicon }, { ...tab(2), favIconUrl: favicon });
    expect(seen).toHaveLength(count);
    stop();
  });
  it("does not follow an older query after a later tab activation", async () => {
    const browser = harness();
    const seen: Array<FollowedTab | undefined> = [];
    const stop = chromeActiveTabSource.follow((current) => seen.push(current));
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(1));
    browser.activate(2);
    expect(browser.query).toHaveBeenCalledTimes(2);
    browser.queries[1]?.([tab(2)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(2));
    browser.queries[0]?.([tab(1)]);
    await Promise.resolve();
    expect(seen.map((current) => current?.id)).toEqual([undefined, 2]);
    stop();
  });

  it("ignores updates from the old tab once another tab is activated", async () => {
    const browser = harness();
    const seen: Array<FollowedTab | undefined> = [];
    const stop = chromeActiveTabSource.follow((current) => seen.push(current));
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(1));
    browser.queries[0]?.([tab(1)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(1));
    browser.activate(2);
    browser.update(1, { title: "Late update" }, tab(1, "https://old.test/"));
    expect(seen.map((current) => current?.id)).toEqual([1, undefined]);
    browser.queries[1]?.([]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(2));
    expect(seen.at(-1)?.url).toBe("https://example.test/2");
    stop();
  });

  it("marks the browsed tab unknown while the newly activated tab is being read", async () => {
    const browser = harness();
    const seen: Array<FollowedTab | undefined> = [];
    const stop = chromeActiveTabSource.follow((current) => seen.push(current));
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(1));
    browser.queries[0]?.([tab(1)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(1));
    browser.activate(2);
    expect(seen.at(-1)).toBeUndefined();
    stop();
  });

  it("does not publish the previous tab when the activation query still returns it", async () => {
    const browser = harness();
    const seen: Array<FollowedTab | undefined> = [];
    const stop = chromeActiveTabSource.follow((current) => seen.push(current));
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(1));
    browser.queries[0]?.([tab(1)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(1));
    browser.activate(2);
    browser.queries[1]?.([tab(1)]);
    await vi.waitFor(() => expect(seen.map((current) => current?.id)).toEqual([1, undefined, 2]));
    stop();
  });

  it("keeps a newer update when a pending query returns an older version of the tab", async () => {
    const browser = harness();
    const seen: Array<FollowedTab | undefined> = [];
    const stop = chromeActiveTabSource.follow((current) => seen.push(current));
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(1));
    browser.queries[0]?.([tab(1)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(1));
    browser.activate(2);
    const latest = tab(2, "https://example.test/new");
    browser.update(2, { url: latest.url }, latest);
    expect(seen.at(-1)?.url).toBe(latest.url);
    browser.queries[1]?.([tab(2)]);
    await Promise.resolve();
    expect(seen.at(-1)?.url).toBe(latest.url);
    stop();
  });

  it("clears the followed tab and re-queries when the currently tracked tab is removed", async () => {
    const browser = harness();
    const seen: Array<FollowedTab | undefined> = [];
    const stop = chromeActiveTabSource.follow((current) => seen.push(current));
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(1));
    browser.queries[0]?.([tab(1)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(1));

    // Removing an unrelated tab does not disrupt the followed tab.
    browser.remove(99, 7);
    expect(browser.query).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)?.id).toBe(1);

    // Removing the currently followed tab clears it immediately and queries the next active tab.
    browser.remove(1, 7);
    expect(seen.at(-1)).toBeUndefined();
    await vi.waitFor(() => expect(browser.query).toHaveBeenCalledTimes(2));
    browser.queries[1]?.([tab(2)]);
    await vi.waitFor(() => expect(seen.at(-1)?.id).toBe(2));
    stop();
  });
});
