import { PRODUCT_NAME } from "@web-assist/brand";
import type { AgentRun, RunId } from "@web-assist/contracts";

import type { SidePanelComposeContext, SidePanelIntent } from "../../platform/side-panel-intent";
import { runIdFromNotification } from "../notifications/run-notifications";

interface ListenerEvent<T> {
  addListener(listener: T): void;
  removeListener(listener: T): void;
}

export interface BrowserContextMenuClickInfo {
  menuItemId: string | number;
  selectionText?: string;
  linkUrl?: string;
  srcUrl?: string;
  mediaType?: string;
  pageUrl?: string;
}

export interface BrowserEntrypointTab {
  id?: number | undefined;
  url?: string | undefined;
  title?: string | undefined;
}

interface BrowserEntrypointDependencies {
  runtime: { onInstalled: ListenerEvent<() => void> };
  commands: { onCommand: ListenerEvent<(command: string, tab?: BrowserEntrypointTab) => void> };
  contextMenus: {
    removeAll(): Promise<void>;
    create(item: {
      id: string;
      title: string;
      contexts: [
        "page" | "selection" | "link" | "image",
        ...Array<"page" | "selection" | "link" | "image">,
      ];
    }): void;
    onClicked: ListenerEvent<
      (info: BrowserContextMenuClickInfo, tab?: BrowserEntrypointTab) => void
    >;
  };
  notifications: { onClicked: ListenerEvent<(notificationId: string) => void> };
  tabs: {
    query(query: {
      active: boolean;
      currentWindow: boolean;
    }): Promise<Array<{ id: number | undefined }>>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
    update(tabId: number, properties: { active: boolean }): Promise<unknown>;
  };
  windows: {
    update(windowId: number, properties: { focused: boolean }): Promise<unknown>;
  };
  sidePanel: { open(options: { tabId: number }): Promise<void> };
  setSidePanelIntent(intent: SidePanelIntent): Promise<void>;
  resolveRun(runId: RunId): Promise<AgentRun | undefined>;
  now?: () => number;
  createIntentId?: () => string;
}

export const BROWSER_MENU_IDS = {
  ask: "web-assist.ask",
} as const;

const menus = [
  {
    id: BROWSER_MENU_IDS.ask,
    title: `Ask ${PRODUCT_NAME}`,
    contexts: ["page", "selection", "link", "image"],
  },
] satisfies Array<{
  id: (typeof BROWSER_MENU_IDS)[keyof typeof BROWSER_MENU_IDS];
  title: string;
  contexts: [
    "page" | "selection" | "link" | "image",
    ...Array<"page" | "selection" | "link" | "image">,
  ];
}>;

function contextFromMenuClick(info: BrowserContextMenuClickInfo): SidePanelComposeContext {
  const selection = info.selectionText?.trim();
  if (selection) return { kind: "selection", text: selection.slice(0, 20_000) };
  if (info.mediaType === "image" && info.srcUrl?.trim()) {
    return { kind: "image", srcUrl: info.srcUrl.trim().slice(0, 4_096) };
  }
  if (info.linkUrl?.trim()) {
    return { kind: "link", url: info.linkUrl.trim().slice(0, 4_096) };
  }
  return { kind: "page" };
}

async function activeTabId(
  dependencies: BrowserEntrypointDependencies,
): Promise<number | undefined> {
  return (await dependencies.tabs.query({ active: true, currentWindow: true }))[0]?.id;
}

export function registerBrowserEntrypoints(
  dependencies: BrowserEntrypointDependencies,
): () => void {
  const now = dependencies.now ?? Date.now;
  const createIntentId = dependencies.createIntentId ?? (() => crypto.randomUUID());

  const registerMenus = async () => {
    await dependencies.contextMenus.removeAll();
    for (const menu of menus) dependencies.contextMenus.create(menu);
  };
  const installedListener = () => {
    void registerMenus().catch(() => undefined);
  };
  dependencies.runtime.onInstalled.addListener(installedListener);

  const commandListener = (command: string, tab?: BrowserEntrypointTab) => {
    // Open the side panel before the first await whenever Chrome provides the active tab
    // directly on `commands.onCommand`, preserving transient user activation.
    if (command === "open-side-panel" && tab?.id !== undefined) {
      void Promise.resolve(dependencies.sidePanel.open({ tabId: tab.id })).catch(() => undefined);
      return;
    }
    void activeTabId(dependencies)
      .then(async (tabId) => {
        if (tabId === undefined) return;
        if (command === "open-side-panel") {
          await dependencies.sidePanel.open({ tabId });
        } else if (command === "toggle-agent") {
          await dependencies.tabs
            .sendMessage(tabId, { type: "web-assist.shell.toggle" })
            .catch(() => undefined);
        }
      })
      .catch(() => undefined); // Round 3: unhandled rejections surface as SW "Errors".
  };
  dependencies.commands.onCommand.addListener(commandListener);

  const menuClickListener = (info: BrowserContextMenuClickInfo, tab?: BrowserEntrypointTab) => {
    if (tab?.id === undefined) return;
    if (String(info.menuItemId) !== BROWSER_MENU_IDS.ask) return;
    // Call `sidePanel.open()` synchronously before writing the intent so the context-menu
    // click's user activation is never lost across an awaited storage round-trip.
    void Promise.resolve(dependencies.sidePanel.open({ tabId: tab.id })).catch(() => undefined);
    const sourceUrl = (tab.url ?? info.pageUrl)?.trim().slice(0, 4_096);
    const sourceTitle = tab.title?.trim().slice(0, 240);
    void Promise.resolve(
      dependencies.setSidePanelIntent({
        view: "chat",
        action: "compose_context",
        intentId: createIntentId(),
        createdAt: now(),
        sourceTabId: tab.id,
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(sourceTitle ? { sourceTitle } : {}),
        context: contextFromMenuClick(info),
      }),
    ).catch(() => undefined);
  };
  dependencies.contextMenus.onClicked.addListener(menuClickListener);

  const notificationClickListener = (notificationId: string) => {
    const runId = runIdFromNotification(notificationId);
    if (!runId) return;
    void dependencies
      .resolveRun(runId)
      .then(async (run) => {
        if (run?.target?.tabId === undefined) return;
        if (run.target.windowId !== undefined) {
          await dependencies.windows.update(run.target.windowId, { focused: true });
        }
        await dependencies.tabs.update(run.target.tabId, { active: true });
        await dependencies.setSidePanelIntent({ view: "runs", runId: run.id });
        await dependencies.sidePanel.open({ tabId: run.target.tabId });
      })
      .catch(() => undefined);
  };
  dependencies.notifications.onClicked.addListener(notificationClickListener);

  // Real teardown, not a no-op: callers that re-register (tests, a re-initialised worker) must not
  // leave duplicate listeners behind, each firing the side panel open twice.
  return () => {
    dependencies.runtime.onInstalled.removeListener(installedListener);
    dependencies.commands.onCommand.removeListener(commandListener);
    dependencies.contextMenus.onClicked.removeListener(menuClickListener);
    dependencies.notifications.onClicked.removeListener(notificationClickListener);
  };
}
