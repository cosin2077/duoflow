import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import type { ClientRuntimePort } from "../../platform/messaging/streams";
import type {
  EditorHandoffService,
  EditorOwner,
  EditorOwnerStore,
  EditorPeer,
} from "./editor-handoff";
import { EditorClientMessageSchema, EditorOwnerSchema } from "./editor-handoff-protocol";

export interface EditorRuntimePort extends ClientRuntimePort {
  sender?:
    | {
        id?: string | undefined;
        url?: string | undefined;
        documentId?: string | undefined;
        frameId?: number | undefined;
        tab?: { id?: number | undefined; windowId: number } | undefined;
      }
    | undefined;
}

export function createEditorOwnerStore(
  storage: Pick<chrome.storage.SessionStorageArea, "get" | "set" | "remove">,
): EditorOwnerStore {
  const key = (id: EditorOwner["conversationId"]) => `web-assist.editor-owner.${id}`;
  return {
    async get(id) {
      const value = (await storage.get(key(id)))[key(id)];
      if (value === undefined) return undefined;
      return EditorOwnerSchema.parse(value);
    },
    async set(owner) {
      await storage.set({ [key(owner.conversationId)]: owner });
    },
    async delete(id) {
      await storage.remove(key(id));
    },
  };
}

/** Only the extension's top-frame page and genuine tab-less Side Panel may join. */
export function registerEditorHandoffPort(
  port: EditorRuntimePort,
  service: EditorHandoffService,
  extensionId: string,
): void {
  const sender = port.sender;
  const page =
    sender?.id === extensionId &&
    sender.tab?.id !== undefined &&
    (sender.frameId ?? 0) === 0 &&
    !!sender.documentId &&
    /^(https?:|file:)/.test(sender.url ?? "");
  const panel =
    sender?.id === extensionId &&
    sender.tab === undefined &&
    sender.url?.split("?")[0] === `chrome-extension://${extensionId}/sidepanel.html`;
  if (!page && !panel) {
    port.disconnect();
    return;
  }
  let peer: EditorPeer | undefined;
  let connected = true;
  let disconnectPeer: () => void = () => undefined;
  const preparations = new Map<
    string,
    { resolve(value: number): void; reject(error: Error): void }
  >();
  const post = (value: unknown) => {
    if (connected) port.postMessage(value);
  };
  const handle = (input: unknown) => {
    const parsed = EditorClientMessageSchema.safeParse(input);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === "hello") {
      if (peer || message.surface !== (page ? "page" : "sidepanel")) return;
      const windowId = page ? sender?.tab?.windowId : message.windowId;
      if (windowId === undefined || windowId < 0) {
        port.disconnect();
        return;
      }
      const tabId = sender?.tab?.id;
      const registeredPeer: EditorPeer = {
        id: crypto.randomUUID(),
        surface: page ? "page" : "sidepanel",
        windowId,
        ...(page && tabId !== undefined ? { tabId } : {}),
        prepare(transferId, phase, conversation, expectedRevision) {
          return new Promise<number>((resolve, reject) => {
            preparations.set(`${transferId}:${phase}`, { resolve, reject });
            post({
              type: "prepare",
              transferId,
              phase,
              conversation,
              ...(expectedRevision === undefined ? {} : { expectedRevision }),
            });
          });
        },
        ownerChanged(owner) {
          post({ type: "owner", owner });
        },
        presence(conversationId, surfaces) {
          post({ type: "presence", conversationId, surfaces });
        },
        released(conversationId) {
          post({ type: "released", conversationId });
        },
        cancel(transferId) {
          for (const [key, pending] of preparations)
            if (key.startsWith(`${transferId}:`)) {
              preparations.delete(key);
              pending.reject(new Error("交接已取消"));
            }
          post({ type: "cancel", transferId });
        },
      };
      peer = registeredPeer;
      disconnectPeer = service.connect(registeredPeer);
      post({
        type: "welcome",
        windowId,
        ...(registeredPeer.tabId === undefined ? {} : { tabId: registeredPeer.tabId }),
      });
      return;
    }
    if (!peer) return;
    if (message.type === "prepared") {
      const key = `${message.transferId}:${message.phase}`;
      const pending = preparations.get(key);
      if (!pending) return;
      preparations.delete(key);
      if (message.ok && message.revision !== undefined) pending.resolve(message.revision);
      else pending.reject(new Error(message.error || "目标界面未能读取草稿"));
      return;
    }
    if (message.type === "clear") {
      service.deselect(peer.id);
      return;
    }
    if (message.type === "release") {
      void service.release(peer.id, message.conversationId).catch(() => undefined);
      return;
    }
    const operation =
      message.type === "select"
        ? service.select(peer.id, message.runId, message.editing)
        : service.transfer(peer.id, message.runId, message.target);
    void operation.then(
      (owner) =>
        post({
          type: "result",
          requestId: message.requestId,
          ok: true,
          ...(owner ? { owner } : {}),
        }),
      (error: unknown) =>
        post({
          type: "result",
          requestId: message.requestId,
          ok: false,
          error: error instanceof Error ? error.message.slice(0, 2048) : "交接未完成，请重试",
        }),
    );
  };
  const close = onPortDisconnect(port, () => {
    if (!connected) return;
    connected = false;
    disconnectPeer();
    for (const pending of preparations.values()) pending.reject(new Error("界面连接已断开"));
    preparations.clear();
    port.onMessage.removeListener(handle);
    port.onDisconnect.removeListener(close);
  });
  port.onMessage.addListener(handle);
}
