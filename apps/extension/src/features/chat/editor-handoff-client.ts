import { PRODUCT_NAME } from "@web-assist/brand";
import type { AgentRun } from "@web-assist/contracts";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import type { ClientRuntimePort } from "../../platform/messaging/streams";
import type { EditorOwner, EditorSurface, HandoffConversation } from "./editor-handoff";
import {
  EDITOR_HANDOFF_PORT,
  EditorServerMessageSchema,
  OPEN_HANDOFF_PANEL,
} from "./editor-handoff-protocol";

export interface EditorClientCallbacks {
  connected(location: { windowId: number; tabId?: number }): void;
  disconnected(): void;
  /**
   * The port stayed down through the reconnect delay. Clients can stop treating the loss as
   * transient and offer the user an explicit recovery action.
   */
  reconnecting?(): void;
  ownerChanged(owner: EditorOwner): void;
  /** Surfaces still showing this conversation (R7/P3 sync-viewer chip on the owner). */
  presence?(conversationId: string, surfaces: EditorSurface[]): void;
  /** The owner's surface closed, so this surface may type without a manual handoff. */
  released?(conversationId: string): void;
  prepare(
    id: string,
    phase: "outgoing" | "incoming",
    conversation: HandoffConversation,
    revision: number | undefined,
    signal: AbortSignal,
  ): Promise<number>;
  cancel(id: string): void | Promise<void>;
}

export interface EditorHandoffClient {
  select(runId: AgentRun["id"], editing: boolean): Promise<EditorOwner | undefined>;
  clear(): void;
  /** R7/P3: this surface stopped showing the conversation, so its editor lock must go. */
  release?(conversationId: string): void;
  transfer(runId: AgentRun["id"], target: EditorSurface): Promise<EditorOwner | undefined>;
  /** Retry the background port immediately instead of waiting out the reconnect delay. */
  reconnect(): void;
  close(): void;
}

/** How long a dropped port may stay down before the loss is reported as non-transient. */
export const CONNECTION_LOSS_GRACE_MS = 1_500;

/** Port reconnects only restore ownership state; they never replay transfer commands. */
export function connectEditorHandoff(options: {
  surface: EditorSurface;
  connect(): ClientRuntimePort;
  windowId?(): Promise<number>;
  callbacks: EditorClientCallbacks;
  /** How long a dropped port may stay down before it is reported as a real loss. */
  connectionLossGraceMs?: number;
}): EditorHandoffClient {
  const connectionLossGraceMs = options.connectionLossGraceMs ?? CONNECTION_LOSS_GRACE_MS;
  let active = true;
  let port: ClientRuntimePort | undefined;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let detach: (() => void) | undefined;
  let ready = false;
  const waiting = new Set<{ resolve(): void; reject(error: Error): void }>();
  const requests = new Map<
    string,
    {
      resolve(owner: EditorOwner | undefined): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const preparations = new Map<string, AbortController>();

  const rejectRequests = () => {
    const error = new Error("界面连接已断开，正在确认交接状态");
    for (const request of requests.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    requests.clear();
    for (const wait of waiting) wait.reject(error);
    waiting.clear();
  };
  const open = () => {
    if (!active) return;
    reconnect = undefined;
    ready = false;
    let connected = true;
    let current: ClientRuntimePort;
    let disconnectListener: (() => void) | undefined;
    const disconnect = () => {
      if (!connected) return;
      connected = false;
      current?.onMessage.removeListener(message);
      if (disconnectListener) current?.onDisconnect.removeListener(disconnectListener);
      if (port === current) port = undefined;
      ready = false;
      for (const controller of preparations.values()) controller.abort();
      preparations.clear();
      rejectRequests();
      options.callbacks.disconnected();
      if (active) {
        reconnect = setTimeout(open, 250);
        // Reconnecting is quick in the normal case (service worker restart). Only a loss that
        // outlives the grace period is reported as such, so callers can offer a recovery path.
        if (grace === undefined) {
          grace = setTimeout(() => {
            grace = undefined;
            if (active && !ready) options.callbacks.reconnecting?.();
          }, connectionLossGraceMs);
        }
      }
    };
    const message = (input: unknown) => {
      const parsed = EditorServerMessageSchema.safeParse(input);
      if (!parsed.success || !connected) return;
      const value = parsed.data;
      if (value.type === "welcome") {
        ready = true;
        if (grace !== undefined) {
          clearTimeout(grace);
          grace = undefined;
        }
        for (const wait of waiting) wait.resolve();
        waiting.clear();
        options.callbacks.connected({
          windowId: value.windowId,
          ...(value.tabId === undefined ? {} : { tabId: value.tabId }),
        });
      } else if (value.type === "owner") {
        preparations.delete(value.owner.transferId);
        options.callbacks.ownerChanged(value.owner);
      } else if (value.type === "presence") {
        options.callbacks.presence?.(value.conversationId, value.surfaces);
      } else if (value.type === "released") {
        options.callbacks.released?.(value.conversationId);
      } else if (value.type === "result") {
        const request = requests.get(value.requestId);
        if (!request) return;
        requests.delete(value.requestId);
        clearTimeout(request.timer);
        if (value.ok) request.resolve(value.owner);
        else request.reject(new Error(value.error || "交接未完成，请重试"));
      } else if (value.type === "cancel") {
        preparations.get(value.transferId)?.abort();
        preparations.delete(value.transferId);
        void Promise.resolve(options.callbacks.cancel(value.transferId)).catch(() => undefined);
      } else {
        const controller = new AbortController();
        preparations.get(value.transferId)?.abort();
        preparations.set(value.transferId, controller);
        void options.callbacks
          .prepare(
            value.transferId,
            value.phase,
            value.conversation,
            value.expectedRevision,
            controller.signal,
          )
          .then(
            (revision) => {
              if (!connected || controller.signal.aborted) return;
              current.postMessage({
                type: "prepared",
                transferId: value.transferId,
                phase: value.phase,
                ok: true,
                revision,
              });
            },
            (error: unknown) => {
              if (!connected || controller.signal.aborted) return;
              current.postMessage({
                type: "prepared",
                transferId: value.transferId,
                phase: value.phase,
                ok: false,
                error: error instanceof Error ? error.message.slice(0, 2048) : "无法读取草稿",
              });
            },
          );
      }
    };
    try {
      current = options.connect();
      port = current;
      current.onMessage.addListener(message);
      disconnectListener = onPortDisconnect(current, disconnect);
      detach = () => {
        if (!connected) return;
        connected = false;
        current.onMessage.removeListener(message);
        if (disconnectListener) current.onDisconnect.removeListener(disconnectListener);
        current.disconnect();
      };
      void (options.windowId?.() ?? Promise.resolve(undefined)).then((windowId) => {
        if (connected)
          current.postMessage({
            type: "hello",
            surface: options.surface,
            ...(windowId === undefined ? {} : { windowId }),
          });
      }, disconnect);
    } catch {
      disconnect();
    }
  };
  const request = async (
    input:
      | { type: "select"; runId: AgentRun["id"]; editing: boolean }
      | { type: "transfer"; runId: AgentRun["id"]; target: EditorSurface },
  ) => {
    if (!active) throw new Error("界面已关闭");
    if (!ready)
      await new Promise<void>((resolve, reject) => {
        const wait = {
          resolve() {
            clearTimeout(timer);
            resolve();
          },
          reject(error: Error) {
            clearTimeout(timer);
            reject(error);
          },
        };
        const timer = setTimeout(() => {
          waiting.delete(wait);
          reject(new Error("界面连接超时，原草稿仍然保留"));
        }, 10_000);
        waiting.add(wait);
      });
    const current = port;
    if (!current || !active) throw new Error("界面连接已断开");
    const requestId = crypto.randomUUID();
    return new Promise<EditorOwner | undefined>((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(requestId);
        reject(new Error("交接响应超时，正在确认草稿归属"));
      }, 35_000);
      requests.set(requestId, { resolve, reject, timer });
      try {
        current.postMessage({ ...input, requestId });
      } catch {
        requests.delete(requestId);
        clearTimeout(timer);
        reject(new Error("界面连接已断开"));
      }
    });
  };
  open();
  return {
    select: (runId, editing) => request({ type: "select", runId, editing }),
    clear() {
      if (ready && port) port.postMessage({ type: "clear" });
    },
    release(conversationId) {
      if (ready && port) port.postMessage({ type: "release", conversationId });
    },
    transfer: (runId, target) => request({ type: "transfer", runId, target }),
    reconnect() {
      if (!active || port !== undefined) return;
      if (reconnect) clearTimeout(reconnect);
      open();
    },
    close() {
      active = false;
      if (reconnect) clearTimeout(reconnect);
      if (grace) clearTimeout(grace);
      for (const controller of preparations.values()) controller.abort();
      preparations.clear();
      rejectRequests();
      detach?.();
      port = undefined;
    },
  };
}

export function connectChromeEditorHandoff(
  surface: EditorSurface,
  callbacks: EditorClientCallbacks,
): EditorHandoffClient {
  return connectEditorHandoff({
    surface,
    callbacks,
    connect: () => chrome.runtime.connect({ name: EDITOR_HANDOFF_PORT }),
    ...(surface === "sidepanel"
      ? {
          windowId: async () => {
            const id = (await chrome.windows.getCurrent()).id;
            if (id === undefined) throw new Error("找不到侧栏所属窗口");
            return id;
          },
        }
      : {}),
  });
}

/** Invoke directly from the page click, before awaiting draft/database work. */
export async function openSidePanelForHandoff(): Promise<void> {
  const result: unknown = await chrome.runtime.sendMessage({ type: OPEN_HANDOFF_PANEL });
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true)
    throw new Error(`无法打开原生侧栏，请点击浏览器工具栏中的 ${PRODUCT_NAME} 后重试`);
}
