import { type AgentRun, type RunEventType, RunSnapshotEnvelopeSchema } from "@web-assist/contracts";

import { RUN_SNAPSHOT_PORT, type RuntimePort } from "./ports";

export interface ClientRuntimePort extends RuntimePort {
  disconnect(): void;
}

export type RuntimePortConnector = () => ClientRuntimePort;
export type ReconnectScheduler = (callback: () => void) => () => void;

export function subscribeRunSnapshots(
  connect: RuntimePortConnector,
  listener: (run: AgentRun, eventType?: RunEventType) => void,
): () => void {
  const port = connect();
  let connected = true;
  const handleMessage = (message: unknown) => {
    const parsed = RunSnapshotEnvelopeSchema.safeParse(message);
    if (parsed.success) listener(parsed.data.run, parsed.data.eventType);
  };
  const cleanupListeners = () => {
    consumeLastError();
    if (!connected) return;
    connected = false;
    port.onMessage.removeListener(handleMessage);
    port.onDisconnect.removeListener(cleanupListeners);
  };
  const disconnect = () => {
    if (!connected) return;
    cleanupListeners();
    port.disconnect();
  };

  port.onMessage.addListener(handleMessage);
  port.onDisconnect.addListener(cleanupListeners);
  return disconnect;
}

function scheduleReconnect(callback: () => void): () => void {
  const timeout = setTimeout(callback, 250);
  return () => clearTimeout(timeout);
}

export function subscribeReconnectingRunSnapshots(
  connect: RuntimePortConnector,
  listener: (run: AgentRun, eventType?: RunEventType) => void,
  schedule: ReconnectScheduler = scheduleReconnect,
): () => void {
  let active = true;
  let cancelReconnect: (() => void) | undefined;
  let disconnectCurrent: (() => void) | undefined;

  const open = () => {
    if (!active) return;
    cancelReconnect = undefined;
    let port: ClientRuntimePort;
    try {
      port = connect();
    } catch {
      cancelReconnect = schedule(open);
      return;
    }
    let connected = true;
    const handleMessage = (message: unknown) => {
      const parsed = RunSnapshotEnvelopeSchema.safeParse(message);
      if (parsed.success) listener(parsed.data.run, parsed.data.eventType);
    };
    const detach = () => {
      if (!connected) return;
      connected = false;
      port.onMessage.removeListener(handleMessage);
      port.onDisconnect.removeListener(handleDisconnect);
    };
    const handleDisconnect = () => {
      consumeLastError();
      if (!connected) return;
      detach();
      if (active) cancelReconnect = schedule(open);
    };
    disconnectCurrent = () => {
      if (!connected) return;
      detach();
      port.disconnect();
    };
    port.onMessage.addListener(handleMessage);
    port.onDisconnect.addListener(handleDisconnect);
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
): () => void {
  return subscribeReconnectingRunSnapshots(
    () => chrome.runtime.connect({ name: RUN_SNAPSHOT_PORT }),
    listener,
  );
}

/** Reading lastError marks bfcache/closed-port disconnects as handled (no "Unchecked runtime.lastError"). */
function consumeLastError(): void {
  try {
    void (globalThis as { chrome?: { runtime?: { lastError?: unknown } } }).chrome?.runtime
      ?.lastError;
  } catch {
    // Not in an extension context.
  }
}
