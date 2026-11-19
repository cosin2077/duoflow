import { PRODUCT_NAME } from "@web-assist/brand";
import { AgentRunSchema, createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { RunNotificationService } from "../notifications/run-notifications";
import {
  BROWSER_MENU_IDS,
  type BrowserContextMenuClickInfo,
  type BrowserEntrypointTab,
  registerBrowserEntrypoints,
} from "./browser-entrypoints";

class ListenerEvent<T extends (...args: never[]) => void> {
  readonly listeners: T[] = [];

  addListener(listener: T) {
    this.listeners.push(listener);
  }

  removeListener(listener: T) {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) this.listeners.splice(index, 1);
  }

  emit(...args: Parameters<T>) {
    for (const listener of this.listeners) listener(...args);
  }
}

function harness() {
  const onInstalled = new ListenerEvent<() => void>();
  const onCommand = new ListenerEvent<(command: string, tab?: BrowserEntrypointTab) => void>();
  const onMenuClicked = new ListenerEvent<
    (info: BrowserContextMenuClickInfo, tab?: BrowserEntrypointTab) => void
  >();
  const onNotificationClicked = new ListenerEvent<(notificationId: string) => void>();
  const removeAll = vi.fn(async () => undefined);
  const create = vi.fn();
  const queryTabs = vi.fn(async () => [{ id: 5, windowId: 2 }]);
  const sendMessage = vi.fn(async () => undefined);
  const sidePanelOpen = vi.fn(async () => undefined);
  const updateTab = vi.fn(async () => undefined);
  const updateWindow = vi.fn(async () => undefined);
  const setSidePanelIntent = vi.fn(async () => undefined);
  const currentRun = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: "failed",
    target: { tabId: 9, windowId: 4, frameId: 0 },
    revision: 1,
    eventSequence: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  let intentSeq = 0;
  const dispose = registerBrowserEntrypoints({
    runtime: { onInstalled },
    commands: { onCommand },
    contextMenus: { removeAll, create, onClicked: onMenuClicked },
    notifications: { onClicked: onNotificationClicked },
    tabs: {
      query: queryTabs,
      sendMessage,
      update: updateTab,
    },
    windows: { update: updateWindow },
    sidePanel: { open: sidePanelOpen },
    setSidePanelIntent,
    resolveRun: async (runId) => (runId === currentRun.id ? currentRun : undefined),
    now: () => 123_456,
    createIntentId: () => `intent-${++intentSeq}`,
  });
  return {
    dispose,
    currentRun,
    onInstalled,
    onCommand,
    onMenuClicked,
    onNotificationClicked,
    removeAll,
    create,
    queryTabs,
    sendMessage,
    sidePanelOpen,
    updateTab,
    updateWindow,
    setSidePanelIntent,
  };
}

describe("registerBrowserEntrypoints", () => {
  it("registers a single restrained Ask menu item across page, selection, link, and image contexts", async () => {
    const { onInstalled, removeAll, create } = harness();
    onInstalled.emit();
    await vi.waitFor(() => expect(removeAll).toHaveBeenCalled());

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      id: BROWSER_MENU_IDS.ask,
      title: `Ask ${PRODUCT_NAME}`,
      contexts: ["page", "selection", "link", "image"],
    });
  });

  it("opens Side Panel synchronously from open-side-panel command when tab is provided and falls back to tabs.query", async () => {
    const { onCommand, queryTabs, sendMessage, sidePanelOpen } = harness();
    onCommand.emit("open-side-panel", { id: 12 });
    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 12 });
    expect(queryTabs).not.toHaveBeenCalled();

    onCommand.emit("toggle-agent");
    onCommand.emit("open-side-panel");

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
    expect(sendMessage).toHaveBeenCalledWith(5, { type: "web-assist.shell.toggle" });
    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 5 });
  });

  it("opens Side Panel synchronously on Ask menu click and records prioritized compose_context intents", async () => {
    const { onMenuClicked, sidePanelOpen, setSidePanelIntent } = harness();
    onMenuClicked.emit(
      {
        menuItemId: BROWSER_MENU_IDS.ask,
        selectionText: "selected text",
        linkUrl: "https://example.test/ignored-link",
        pageUrl: "https://example.test/article",
      },
      { id: 8, url: "https://example.test/article", title: "示例文章" },
    );

    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 8 });
    expect(sidePanelOpen.mock.invocationCallOrder[0]).toBeLessThan(
      setSidePanelIntent.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(setSidePanelIntent).toHaveBeenCalledWith({
      view: "chat",
      action: "compose_context",
      intentId: "intent-1",
      createdAt: 123_456,
      sourceTabId: 8,
      sourceUrl: "https://example.test/article",
      sourceTitle: "示例文章",
      context: { kind: "selection", text: "selected text" },
    });

    onMenuClicked.emit(
      {
        menuItemId: BROWSER_MENU_IDS.ask,
        mediaType: "image",
        srcUrl: "https://cdn.example.test/chart.png",
        linkUrl: "https://example.test/link",
      },
      { id: 8, url: "https://example.test/article", title: "示例文章" },
    );
    expect(setSidePanelIntent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        intentId: "intent-2",
        context: { kind: "image", srcUrl: "https://cdn.example.test/chart.png" },
      }),
    );

    onMenuClicked.emit(
      {
        menuItemId: BROWSER_MENU_IDS.ask,
        linkUrl: "https://example.test/docs",
      },
      { id: 8, url: "https://example.test/article", title: "示例文章" },
    );
    expect(setSidePanelIntent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        intentId: "intent-3",
        context: { kind: "link", url: "https://example.test/docs" },
      }),
    );

    onMenuClicked.emit(
      {
        menuItemId: BROWSER_MENU_IDS.ask,
        pageUrl: "https://example.test/article",
      },
      { id: 8, url: "https://example.test/article", title: "示例文章" },
    );
    expect(setSidePanelIntent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        intentId: "intent-4",
        context: { kind: "page" },
      }),
    );
  });

  it("focuses a run target and opens the Side Panel from a notification", async () => {
    const {
      currentRun,
      onNotificationClicked,
      updateTab,
      updateWindow,
      sidePanelOpen,
      setSidePanelIntent,
    } = harness();
    onNotificationClicked.emit(RunNotificationService.notificationId(currentRun));

    await vi.waitFor(() => expect(updateTab).toHaveBeenCalled());
    expect(updateWindow).toHaveBeenCalledWith(4, { focused: true });
    expect(updateTab).toHaveBeenCalledWith(9, { active: true });
    expect(setSidePanelIntent).toHaveBeenCalledWith({ view: "runs", runId: currentRun.id });
    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 9 });
    expect(setSidePanelIntent.mock.invocationCallOrder[0]).toBeLessThan(
      sidePanelOpen.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("actually detaches every listener it registered", async () => {
    const { dispose, currentRun, onInstalled, onCommand, onMenuClicked, onNotificationClicked } =
      harness();
    expect(onInstalled.listeners).toHaveLength(1);
    expect(onCommand.listeners).toHaveLength(1);
    expect(onMenuClicked.listeners).toHaveLength(1);
    expect(onNotificationClicked.listeners).toHaveLength(1);

    dispose();

    // A no-op disposer let a re-registration stack duplicates that fire the panel open twice.
    expect(onInstalled.listeners).toHaveLength(0);
    expect(onCommand.listeners).toHaveLength(0);
    expect(onMenuClicked.listeners).toHaveLength(0);
    expect(onNotificationClicked.listeners).toHaveLength(0);
    expect(() =>
      onNotificationClicked.emit(RunNotificationService.notificationId(currentRun)),
    ).not.toThrow();
  });
});
