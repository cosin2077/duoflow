import { PRODUCT_NAME, openProduct } from "@web-assist/brand";
import type { AgentRun, RunId } from "@web-assist/contracts";

import { runIdFromNotification } from "../notifications/run-notifications";

interface ListenerEvent<T> {
  addListener(listener: T): void;
  removeListener(listener: T): void;
}

interface BrowserEntrypointDependencies {
  runtime: { onInstalled: ListenerEvent<() => void> };
  commands: { onCommand: ListenerEvent<(command: string) => void> };
  contextMenus: {
    removeAll(): Promise<void>;
    create(item: {
      id: string;
      title: string;
      contexts: ["page" | "selection", ...Array<"page" | "selection">];
    }): void;
    onClicked: ListenerEvent<
      (
        info: { menuItemId: string | number; selectionText?: string },
        tab?: { id: number | undefined },
      ) => void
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
  setSidePanelIntent(intent: { view: "settings" | "runs"; runId?: RunId }): Promise<void>;
  resolveRun(runId: RunId): Promise<AgentRun | undefined>;
}

export const BROWSER_MENU_IDS = {
  open: "web-assist.open",
  askSelection: "web-assist.ask-selection",
  translateSelection: "web-assist.translate-selection",
  highlightSelection: "web-assist.highlight-selection",
} as const;

const menus = [
  { id: BROWSER_MENU_IDS.open, title: openProduct(), contexts: ["page"] },
  {
    id: BROWSER_MENU_IDS.askSelection,
    title: `询问 ${PRODUCT_NAME}`,
    contexts: ["selection"],
  },
  {
    id: BROWSER_MENU_IDS.translateSelection,
    title: "翻译选中文本",
    contexts: ["selection"],
  },
  {
    id: BROWSER_MENU_IDS.highlightSelection,
    title: "高亮选中文本",
    contexts: ["selection"],
  },
] satisfies Array<{
  id: (typeof BROWSER_MENU_IDS)[keyof typeof BROWSER_MENU_IDS];
  title: string;
  contexts: ["page" | "selection", ...Array<"page" | "selection">];
}>;

async function activeTabId(
  dependencies: BrowserEntrypointDependencies,
): Promise<number | undefined> {
  return (await dependencies.tabs.query({ active: true, currentWindow: true }))[0]?.id;
}

export function registerBrowserEntrypoints(
  dependencies: BrowserEntrypointDependencies,
): () => void {
  const registerMenus = async () => {
    await dependencies.contextMenus.removeAll();
    for (const menu of menus) dependencies.contextMenus.create(menu);
  };
  const installedListener = () => {
    void registerMenus().catch(() => undefined);
  };
  dependencies.runtime.onInstalled.addListener(installedListener);

  const commandListener = (command: string) => {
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

  const menuClickListener = (
    info: { menuItemId: string | number; selectionText?: string },
    tab?: { id: number | undefined },
  ) => {
    if (tab?.id === undefined) return;
    const menuItemId = String(info.menuItemId);
    if (menuItemId === BROWSER_MENU_IDS.open) {
      void Promise.resolve(dependencies.sidePanel.open({ tabId: tab.id })).catch(() => undefined);
      return;
    }
    const messageType =
      menuItemId === BROWSER_MENU_IDS.askSelection
        ? "web-assist.shell.ask-selection"
        : menuItemId === BROWSER_MENU_IDS.translateSelection
          ? "web-assist.shell.translate-selection"
          : menuItemId === BROWSER_MENU_IDS.highlightSelection
            ? "web-assist.shell.highlight-selection"
            : undefined;
    if (!messageType) return;
    void dependencies.tabs
      .sendMessage(tab.id, {
        type: messageType,
        selectionText: info.selectionText ?? "",
      })
      .catch(() => undefined);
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
