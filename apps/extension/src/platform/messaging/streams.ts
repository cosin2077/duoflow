import { type AgentRun, type RunEventType, RunSnapshotEnvelopeSchema } from "@duoflow/contracts";
import { onPortDisconnect } from "./port-disconnect";

import { RUN_SNAPSHOT_PORT, type RuntimePort } from "./ports";

export interface ClientRuntimePort extends RuntimePort {
  disconnect(): void;
}

export type RuntimePortConnector = () => ClientRuntimePort;
export type ReconnectScheduler = (
  callback: () => void,
  attempt: number,
) => (() => void) | { cancel: () => void; abandoned?: boolean };

export type RunSnapshotPreFilter = (
  rawRun: { id?: unknown; conversationId?: unknown; status?: unknown },
  eventType?: unknown,
) => boolean;

function passesPreFilter(message: unknown, preFilter: RunSnapshotPreFilter | undefined): boolean {
  if (!preFilter) return true;
  if (!message || typeof message !== "object" || !("run" in message)) return true;
  const rawRun = (message as { run?: unknown }).run;
  if (!rawRun || typeof rawRun !== "object") return true;
  return preFilter(
    rawRun as { id?: unknown; conversationId?: unknown; status?: unknown },
    (message as { eventType?: unknown }).eventType,
  );
}

export function subscribeRunSnapshots(
  connect: RuntimePortConnector,
  listener: (run: AgentRun, eventType?: RunEventType) => void,
  preFilter?: RunSnapshotPreFilter,
): () => void {
  const port = connect();
  let connected = true;
  const handleMessage = (message: unknown) => {
    if (!passesPreFilter(message, preFilter)) return;
    const parsed = RunSnapshotEnvelopeSchema.safeParse(message);
    if (parsed.success) listener(parsed.data.run, parsed.data.eventType);
  };
  const cleanupListeners = onPortDisconnect(port, () => {
    if (!connected) return;
    connected = false;
    port.onMessage.removeListener(handleMessage);
    port.onDisconnect.removeListener(cleanupListeners);
  });
  const disconnect = () => {
    if (!connected) return;
    cleanupListeners();
    port.disconnect();
  };

  port.onMessage.addListener(handleMessage);
  return disconnect;
}

const RECONNECT_BASE_DELAY_MS = 250;
const RECONNECT_MAX_DELAY_MS = 8_000;
const RECONNECT_MAX_ATTEMPTS = 30;

/** Exponential backoff capped at 8s; gives up after 30 attempts so a dead extension context stops retrying. */
function scheduleReconnect(callback: () => void, attempt: number) {
  if (attempt >= RECONNECT_MAX_ATTEMPTS) return { cancel: () => undefined, abandoned: true };
  const delay = Math.min(RECONNECT_BASE_DELAY_MS * 2 ** attempt, RECONNECT_MAX_DELAY_MS);
  const timeout = setTimeout(callback, delay);
  return { cancel: () => clearTimeout(timeout) };
}

export function subscribeReconnectingRunSnapshots(
  connect: RuntimePortConnector,
  listener: (run: AgentRun, eventType?: RunEventType) => void,
  schedule: ReconnectScheduler = scheduleReconnect,
  preFilter?: RunSnapshotPreFilter,
): () => void {
  let active = true;
  let attempts = 0;
  let cancelReconnect: (() => void) | undefined;
  let disconnectCurrent: (() => void) | undefined;

  const reconnect = () => {
    const scheduled = schedule(() => {
      cancelReconnect = undefined;
      attempts += 1;
      open();
    }, attempts);
    if (typeof scheduled === "function") {
      cancelReconnect = scheduled;
      return;
    }
    if (scheduled.abandoned) {
      cancelReconnect = undefined;
      console.warn("[duoflow] 运行快照通道重连已放弃：扩展可能已更新，请刷新页面");
      return;
    }
    cancelReconnect = scheduled.cancel;
  };

  const open = () => {
    if (!active) return;
    cancelReconnect = undefined;
    let port: ClientRuntimePort;
    try {
      port = connect();
    } catch {
      reconnect();
      return;
    }
    let connected = true;
    const handleMessage = (message: unknown) => {
      // A message from the Service Worker proves the port is truly alive.
      attempts = 0;
      if (!passesPreFilter(message, preFilter)) return;
      const parsed = RunSnapshotEnvelopeSchema.safeParse(message);
      if (parsed.success) listener(parsed.data.run, parsed.data.eventType);
    };
    const detach = () => {
      if (!connected) return;
      connected = false;
      port.onMessage.removeListener(handleMessage);
      port.onDisconnect.removeListener(handleDisconnect);
    };
    const handleDisconnect = onPortDisconnect(port, () => {
      if (!connected) return;
      detach();
      if (active) reconnect();
    });
    disconnectCurrent = () => {
      if (!connected) return;
      detach();
      port.disconnect();
    };
    port.onMessage.addListener(handleMessage);
  };

  open();
  // Close the port ourselves before the page enters the back/forward cache
  // (otherwise Chrome closes it and logs an unchecked lastError), and
  // reconnect when the page is restored.
  const view = typeof window === "undefined" ? undefined : window;
  const onPageHide = (event: Event) => {
    if (!(event as PageTransitionEvent).persisted) return;
    cancelReconnect?.();
    cancelReconnect = undefined;
    disconnectCurrent?.();
    disconnectCurrent = undefined;
  };
  const onPageShow = (event: Event) => {
    if (!(event as PageTransitionEvent).persisted || !active || disconnectCurrent) return;
    open();
  };
  view?.addEventListener?.("pagehide", onPageHide);
  view?.addEventListener?.("pageshow", onPageShow);
  return () => {
    active = false;
    view?.removeEventListener?.("pagehide", onPageHide);
    view?.removeEventListener?.("pageshow", onPageShow);
    cancelReconnect?.();
    disconnectCurrent?.();
  };
}

export function subscribeChromeRunSnapshots(
  listener: (run: AgentRun, eventType?: RunEventType) => void,
  preFilter?: RunSnapshotPreFilter,
): () => void {
  return subscribeReconnectingRunSnapshots(
    () => chrome.runtime.connect({ name: RUN_SNAPSHOT_PORT }),
    listener,
    scheduleReconnect,
    preFilter,
  );
}
