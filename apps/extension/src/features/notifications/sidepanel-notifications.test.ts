import { describe, expect, it, vi } from "vitest";
import { createSidePanelNotificationRouter } from "./sidepanel-notifications";

const extensionId = "abcdef";
const panelSender = { id: extensionId, url: `chrome-extension://${extensionId}/sidepanel.html` };
const pageSender = (windowId: number, id = 10): chrome.runtime.MessageSender => ({
  id: extensionId,
  url: "https://example.com/",
  frameId: 0,
  tab: {
    id,
    windowId,
    index: 0,
    pinned: false,
    selected: true,
    highlighted: true,
    active: true,
    incognito: false,
    groupId: -1,
    frozen: false,
    discarded: false,
    autoDiscardable: true,
  },
});
const toast = { id: "steer:1", kind: "info", title: "已插话，下一步生效" };

function panel(sender: chrome.runtime.MessageSender = panelSender) {
  const incoming = new EventTarget();
  return {
    port: {
      sender,
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: {
        addListener(listener: (value: unknown) => void) {
          incoming.addEventListener("message", (event) => listener((event as MessageEvent).data));
        },
      } as chrome.runtime.Port["onMessage"],
      onDisconnect: {
        addListener(listener: () => void) {
          incoming.addEventListener("disconnect", listener);
        },
      } as chrome.runtime.Port["onDisconnect"],
    },
    announce(windowId: number) {
      incoming.dispatchEvent(new MessageEvent("message", { data: windowId }));
    },
    close() {
      incoming.dispatchEvent(new Event("disconnect"));
    },
  };
}

describe("Side Panel notification routing", () => {
  it("routes either tab in the same window to one panel and falls back when it closes", () => {
    const router = createSidePanelNotificationRouter(extensionId);
    const first = panel();
    const other = panel();
    expect(router.forward(pageSender(1), toast)).toBe(false);
    router.connect(first.port);
    first.announce(1);
    router.connect(other.port);
    other.announce(2);

    expect(router.forward(pageSender(1), toast)).toBe(true);
    expect(router.forward(pageSender(1, 11), { ...toast, id: "steer:2" })).toBe(true);
    expect(first.port.postMessage).toHaveBeenCalledTimes(2);
    expect(other.port.postMessage).not.toHaveBeenCalled();
    first.close();
    expect(router.forward(pageSender(1), toast)).toBe(false);
    expect(router.forward(pageSender(2), toast)).toBe(true);
  });

  it("only accepts native Side Panel receivers and top-frame extension messages", () => {
    const router = createSidePanelNotificationRouter(extensionId);
    const tab = panel({ ...pageSender(1), ...panelSender });
    router.connect(tab.port);
    expect(tab.port.disconnect).toHaveBeenCalledOnce();
    const native = panel();
    router.connect(native.port);
    native.announce(1);
    expect(router.forward({ ...pageSender(1), frameId: 1 }, toast)).toBe(false);
    expect(router.forward({ ...pageSender(1), id: "different" }, toast)).toBe(false);
    expect(router.forward(pageSender(1), { ...toast, kind: "invalid" })).toBe(false);
    expect(native.port.postMessage).not.toHaveBeenCalled();
  });

  it("keeps a replacement receiver when the old connection closes", () => {
    const router = createSidePanelNotificationRouter(extensionId);
    const old = panel();
    const replacement = panel();
    router.connect(old.port);
    old.announce(1);
    router.connect(replacement.port);
    replacement.announce(1);
    old.close();
    expect(router.forward(pageSender(1), toast)).toBe(true);
    expect(replacement.port.postMessage).toHaveBeenCalledWith(toast);

    replacement.port.postMessage.mockImplementationOnce(() => {
      throw new Error("disconnected");
    });
    expect(router.forward(pageSender(1), toast)).toBe(false);
  });
});
