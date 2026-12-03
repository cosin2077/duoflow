import {
  BrowserTabGroupPropertiesSchema,
  type BrowserTabSummary,
  BrowserTabSummarySchema,
  type BrowserTabUpdate,
  BrowserTabUpdateSchema,
  type BrowserTargetClass,
  domainError,
} from "@duoflow/contracts";

interface BrowserTabLike {
  id?: number;
  windowId: number;
  index: number;
  active: boolean;
  pinned: boolean;
  mutedInfo?: { muted: boolean };
  discarded: boolean;
  groupId: number;
  url?: string;
  pendingUrl?: string;
  title?: string;
  favIconUrl?: string;
}

interface BrowserTabsApi {
  focusWindow(windowId: number): Promise<void>;
  query(query: { windowId?: number }): Promise<BrowserTabLike[]>;
  get(tabId: number): Promise<BrowserTabLike>;
  create(input: { url?: string; active?: boolean; windowId?: number }): Promise<BrowserTabLike>;
  update(
    tabId: number,
    input: { active?: boolean; pinned?: boolean; muted?: boolean },
  ): Promise<BrowserTabLike>;
  reload(tabId: number, input: { bypassCache: boolean }): Promise<void>;
  duplicate(tabId: number): Promise<BrowserTabLike>;
  move(
    tabIds: number[],
    input: { windowId?: number; index: number },
  ): Promise<BrowserTabLike | BrowserTabLike[]>;
  group(input: { tabIds: number[]; title?: string }): Promise<number>;
  updateGroup(groupId: number, input: { title?: string; color?: string }): Promise<void>;
  ungroup(tabIds: number[]): Promise<void>;
  discard(tabId: number): Promise<BrowserTabLike>;
  remove(tabIds: number[]): Promise<void>;
  captureVisibleTab(windowId: number, input: { format: "png" }): Promise<string>;
}

const protectedProtocols = new Set(["chrome:", "chrome-search:", "chrome-untrusted:", "devtools:"]);

export function classifyChromeTarget(url: string | undefined): BrowserTargetClass {
  if (!url) return "protected";
  try {
    const parsed = new URL(url);
    if (protectedProtocols.has(parsed.protocol)) return "protected";
    if (parsed.protocol === "chrome-extension:") return "extension";
    if (parsed.protocol === "file:") return "file";
    if (
      parsed.hostname === "chromewebstore.google.com" ||
      (parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore"))
    ) {
      return "protected";
    }
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? "injectable" : "protected";
  } catch {
    return "protected";
  }
}

/** Allow ordinary HTTP(S) web pages and local file:// documents; block data:, javascript:, and browser internal pages. */
export function assertOpenableUrl(url: string): void {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw domainError(
      "INVALID_MESSAGE",
      "url 必须是合法的绝对地址，例如 https://example.com 或 file:///path/to/report.html",
      false,
    );
  }
  if (protocol !== "http:" && protocol !== "https:" && protocol !== "file:") {
    throw domainError(
      "PROTECTED_TARGET",
      `browser_tab_open 只允许 http(s) 与 file: 目标，已拒绝 ${protocol} 地址；浏览器内部页需由用户手动打开`,
      false,
    );
  }
}

function publicUrl(value: string | undefined): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().slice(0, 2_048);
  } catch {
    return value.slice(0, 2_048);
  }
}

function publicFavicon(value: string | undefined): string | undefined {
  if (!value || value.length > 2_048 || !/^https?:\/\//iu.test(value)) return undefined;
  return publicUrl(value);
}

function normalizeTab(tab: BrowserTabLike, fallbackUrl?: string): BrowserTabSummary {
  if (tab.id === undefined) throw new Error("Chrome Tab has no identifier");
  const effectiveUrl = tab.url || tab.pendingUrl || fallbackUrl;
  return BrowserTabSummarySchema.parse({
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    active: tab.active,
    pinned: tab.pinned,
    muted: tab.mutedInfo?.muted ?? false,
    discarded: tab.discarded,
    groupId: tab.groupId,
    url: publicUrl(effectiveUrl),
    title: (tab.title ?? "").slice(0, 512),
    ...(publicFavicon(tab.favIconUrl) === undefined
      ? {}
      : { favIconUrl: publicFavicon(tab.favIconUrl) }),
    targetClass: classifyChromeTarget(effectiveUrl),
  });
}

function isMissingTab(error: unknown): boolean {
  return error instanceof Error && /no tab with id|tab not found/iu.test(error.message);
}

export class BrowserController {
  constructor(private readonly api: BrowserTabsApi) {}

  async list(query: { windowId?: number } = {}): Promise<BrowserTabSummary[]> {
    return (await this.api.query(query))
      .filter((tab): tab is BrowserTabLike & { id: number } => tab.id !== undefined)
      .filter((tab) => query.windowId === undefined || tab.windowId === query.windowId)
      .map((tab) => normalizeTab(tab));
  }

  async get(tabId: number): Promise<BrowserTabSummary> {
    return normalizeTab(await this.api.get(tabId));
  }

  async open(input: {
    url?: string;
    active?: boolean;
    windowId?: number;
  }): Promise<BrowserTabSummary> {
    if (input.url !== undefined) assertOpenableUrl(input.url);
    return normalizeTab(await this.api.create(input), input.url);
  }

  async activate(tabId: number): Promise<BrowserTabSummary> {
    const tab = normalizeTab(await this.api.update(tabId, { active: true }));
    await this.api.focusWindow(tab.windowId);
    return tab;
  }

  async update(tabId: number, input: BrowserTabUpdate): Promise<BrowserTabSummary> {
    const parsed = BrowserTabUpdateSchema.parse(input);
    return normalizeTab(
      await this.api.update(tabId, {
        ...(parsed.pinned === undefined ? {} : { pinned: parsed.pinned }),
        ...(parsed.muted === undefined ? {} : { muted: parsed.muted }),
      }),
    );
  }

  async reload(tabId: number, bypassCache = false): Promise<void> {
    await this.api.reload(tabId, { bypassCache });
  }

  async duplicate(tabId: number): Promise<BrowserTabSummary> {
    return normalizeTab(await this.api.duplicate(tabId));
  }

  async move(
    tabIds: number[],
    input: { windowId?: number; index: number },
  ): Promise<BrowserTabSummary[]> {
    const moved = await this.api.move(tabIds, input);
    return (Array.isArray(moved) ? moved : [moved]).map((tab) => normalizeTab(tab));
  }

  async group(tabIds: number[], input: { title?: string; color?: string } = {}): Promise<number> {
    // Validate here rather than trusting the tool layer: chrome.tabGroups.update rejects an unknown
    // color with an opaque runtime error, and direct controller callers bypass the tool schema.
    const parsed = BrowserTabGroupPropertiesSchema.parse(input);
    const groupId = await this.api.group({
      tabIds,
      ...(parsed.title === undefined ? {} : { title: parsed.title }),
    });
    if (parsed.title !== undefined || parsed.color !== undefined) {
      await this.api.updateGroup(groupId, {
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
        ...(parsed.color === undefined ? {} : { color: parsed.color }),
      });
    }
    return groupId;
  }

  async ungroup(tabIds: number[]): Promise<void> {
    await this.api.ungroup(tabIds);
  }

  async discard(tabId: number): Promise<BrowserTabSummary> {
    return normalizeTab(await this.api.discard(tabId));
  }

  async close(tabIds: number[]): Promise<{ closed: number[]; vanished: number[] }> {
    const unique = [...new Set(tabIds)];
    const resolved = await Promise.allSettled(unique.map((id) => this.api.get(id)));
    const closed: number[] = [];
    const vanished: number[] = [];
    for (const [index, result] of resolved.entries()) {
      const id = unique[index];
      if (id === undefined) continue;
      if (result.status === "fulfilled") closed.push(id);
      else if (isMissingTab(result.reason)) vanished.push(id);
      else throw result.reason;
    }
    if (closed.length > 0) await this.api.remove(closed);
    return { closed, vanished };
  }

  async captureVisible(windowId: number): Promise<{ dataUrl: string }> {
    const dataUrl = await this.api.captureVisibleTab(windowId, { format: "png" });
    if (!dataUrl.startsWith("data:image/png;base64,")) {
      throw new Error("Chrome returned an invalid visible-tab capture");
    }
    return { dataUrl };
  }
}
