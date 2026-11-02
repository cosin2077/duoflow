import { AgentRunSchema, createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { RunNotificationService } from "../notifications/run-notifications";
import { BROWSER_MENU_IDS, registerBrowserEntrypoints } from "./browser-entrypoints";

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
  const onCommand = new ListenerEvent<(command: string) => void>();
  const onMenuClicked = new ListenerEvent<
    (
      info: { menuItemId: string | number; selectionText?: string },
      tab?: { id: number | undefined },
    ) => void
  >();
  const onNotificationClicked = new ListenerEvent<(notificationId: string) => void>();
  const removeAll = vi.fn(async () => undefined);
  const create = vi.fn();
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
  const dispose = registerBrowserEntrypoints({
    runtime: { onInstalled },
    commands: { onCommand },
    contextMenus: { removeAll, create, onClicked: onMenuClicked },
    notifications: { onClicked: onNotificationClicked },
    tabs: {
      query: async () => [{ id: 5, windowId: 2 }],
      sendMessage,
      update: updateTab,
    },
    windows: { update: updateWindow },
    sidePanel: { open: sidePanelOpen },
    setSidePanelIntent,
    resolveRun: async (runId) => (runId === currentRun.id ? currentRun : undefined),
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
    sendMessage,
    sidePanelOpen,
    updateTab,
    updateWindow,
    setSidePanelIntent,
  };
}

describe("registerBrowserEntrypoints", () => {
  it("rebuilds the extension context menus idempotently", async () => {
    const { onInstalled, removeAll, create } = harness();
    onInstalled.emit();
    await vi.waitFor(() => expect(removeAll).toHaveBeenCalled());

    expect(create.mock.calls.map(([item]) => item.id)).toEqual(Object.values(BROWSER_MENU_IDS));
  });

  it("routes commands to the active page and Side Panel", async () => {
    const { onCommand, sendMessage, sidePanelOpen } = harness();
    onCommand.emit("toggle-agent");
    onCommand.emit("open-side-panel");

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
    expect(sendMessage).toHaveBeenCalledWith(5, { type: "web-assist.shell.toggle" });
    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 5 });
  });

  it("routes selection menu actions without losing the selected text", async () => {
    const { onMenuClicked, sendMessage } = harness();
    onMenuClicked.emit(
      { menuItemId: BROWSER_MENU_IDS.askSelection, selectionText: "selected text" },
      { id: 8 },
    );

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
    expect(sendMessage).toHaveBeenCalledWith(8, {
      type: "web-assist.shell.ask-selection",
      selectionText: "selected text",
    });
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
