import { z } from "zod";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import type { Toast } from "./page-toasts";

export const SIDE_PANEL_NOTIFICATION_PORT = "web-assist.sidepanel-notifications";
export const FORWARD_PAGE_NOTIFICATION = "web-assist.forward-page-notification";

const notificationSchema = z.object({
  id: z.string().min(1).max(240),
  key: z.string().max(240).optional(),
  kind: z.enum(["success", "info", "warning", "error", "loading"]),
  title: z.string().min(1).max(2000),
  description: z.string().max(4000).optional(),
  persistent: z.boolean().optional(),
  durationMs: z.number().min(0).max(60_000).optional(),
});

type NotificationPort = Pick<
  chrome.runtime.Port,
  "sender" | "onMessage" | "onDisconnect" | "postMessage" | "disconnect"
>;

export function createSidePanelNotificationRouter(extensionId: string) {
  const panels = new Map<number, NotificationPort>();
  return {
    connect(port: NotificationPort) {
      const sender = port.sender;
      if (
        sender?.id !== extensionId ||
        (sender.frameId ?? 0) !== 0 ||
        sender.tab ||
        sender.url?.split(/[?#]/, 1)[0] !== `chrome-extension://${extensionId}/sidepanel.html`
      ) {
        port.disconnect();
        return;
      }
      let windowId: number | undefined;
      port.onMessage.addListener((value: unknown) => {
        if (
          windowId !== undefined ||
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 0
        )
          return;
        windowId = value;
        panels.set(windowId, port);
      });
      onPortDisconnect(port, () => {
        if (windowId !== undefined && panels.get(windowId) === port) panels.delete(windowId);
      });
    },
    forward(sender: chrome.runtime.MessageSender, value: unknown): boolean {
      if (
        sender.id !== extensionId ||
        (sender.frameId ?? 0) !== 0 ||
        !sender.tab ||
        !/^(https?:|file:)/.test(sender.url ?? "")
      )
        return false;
      const windowId = sender.tab.windowId;
      const port = panels.get(windowId);
      const toast = notificationSchema.safeParse(value);
      if (!port || !toast.success) return false;
      try {
        port.postMessage(toast.data);
        return true;
      } catch {
        if (panels.get(windowId) === port) panels.delete(windowId);
        return false;
      }
    },
  };
}

/** Actions close over the initiating document, so their buttons stay with that document. */
export async function forwardPageNotification(toast: Toast): Promise<boolean> {
  if (toast.action || typeof chrome === "undefined" || !chrome.runtime?.id) return false;
  try {
    return (await chrome.runtime.sendMessage({ type: FORWARD_PAGE_NOTIFICATION, toast })) === true;
  } catch {
    return false;
  }
}

export function subscribeSidePanelNotifications(receive: (toast: Toast) => void): () => void {
  if (typeof chrome === "undefined" || !chrome.runtime?.connect || !chrome.windows?.getCurrent)
    return () => undefined;

  let active = true;
  let port: chrome.runtime.Port | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const connect = async () => {
    if (await chrome.tabs?.getCurrent?.()) return;
    const { id } = await chrome.windows.getCurrent();
    if (!active || id === undefined || id < 0) return;
    const connection = chrome.runtime.connect({ name: SIDE_PANEL_NOTIFICATION_PORT });
    port = connection;
    connection.onMessage.addListener((value: unknown) => {
      const parsed = notificationSchema.safeParse(value);
      if (!parsed.success) return;
      const { id, kind, title, key, description, persistent, durationMs } = parsed.data;
      receive({
        id,
        kind,
        title,
        ...(key === undefined ? {} : { key }),
        ...(description === undefined ? {} : { description }),
        ...(persistent === undefined ? {} : { persistent }),
        ...(durationMs === undefined ? {} : { durationMs }),
      });
    });
    onPortDisconnect(connection, () => {
      if (port === connection) port = undefined;
      if (active) retry = setTimeout(start, 1000);
    });
    connection.postMessage(id);
  };
  const start = () => void connect().catch(() => undefined);
  start();
  return () => {
    active = false;
    clearTimeout(retry);
    port?.disconnect();
  };
}
