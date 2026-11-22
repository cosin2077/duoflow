import { type AgentRun, type RunEventType, RunSnapshotEnvelopeSchema } from "@web-assist/contracts";
import {
  selectCanonicalRunsByConversation,
  shouldPreferConversationRun,
} from "../../features/agent/canonical-run";
import { isTrustedExtensionPage } from "../../features/settings/access";
import { onPortDisconnect } from "./port-disconnect";
import type { RpcRouter } from "./router";

export const RUN_SNAPSHOT_PORT = "web-assist.run-snapshots";

interface MessageEvent {
  addListener(listener: (message: unknown) => void): void;
  removeListener(listener: (message: unknown) => void): void;
}

interface DisconnectEvent {
  addListener(listener: () => void): void;
  removeListener(listener: () => void): void;
}

export interface RuntimePort {
  name: string;
  postMessage(message: unknown): void;
  disconnect?(): void;
  onMessage: MessageEvent;
  onDisconnect: DisconnectEvent;
}

export interface RunSnapshotSource {
  listRuns(): Promise<AgentRun[]>;
  subscribeSnapshots(listener: (run: AgentRun, eventType: RunEventType) => void): () => void;
}

/**
 * Bridges a long-lived port to an RPC router.
 *
 * Unlike onMessage, a port carries no per-route sender check, so whoever can
 * connect would reach every route the router exposes. Callers must use
 * {@link registerTrustedPort} unless the port name is itself the credential.
 */
export function registerPort(port: RuntimePort, router: RpcRouter): () => void {
  let connected = true;
  const handleMessage = (message: unknown) => {
    void router.dispatch(message).then((response) => {
      if (connected) port.postMessage(response);
    });
  };
  const cleanup = onPortDisconnect(port, () => {
    if (!connected) return;
    connected = false;
    port.onMessage.removeListener(handleMessage);
    port.onDisconnect.removeListener(cleanup);
  });

  port.onMessage.addListener(handleMessage);
  return cleanup;
}

/**
 * Registers a router bridge only for extension pages; anything else is dropped.
 * Returns the cleanup when the port was accepted, undefined when it was refused.
 */
export function registerTrustedPort(
  port: RuntimePort & { sender?: { id?: string | undefined; url?: string | undefined } },
  router: RpcRouter,
  extensionId: string,
): (() => void) | undefined {
  const sender = port.sender;
  if (sender === undefined || !isTrustedExtensionPage(sender, extensionId)) return undefined;
  return registerPort(port, router);
}

export function registerRunSnapshotPort(port: RuntimePort, source: RunSnapshotSource): () => void {
  let connected = true;
  let listing = true;
  const pending = new Map<string, { run: AgentRun; eventType: RunEventType }>();
  const latestByConversation = new Map<string, AgentRun>();
  const post = (run: AgentRun, eventType?: RunEventType) => {
    if (!connected) return;
    const current = latestByConversation.get(run.conversationId);
    if (current && !shouldPreferConversationRun(run, current)) return;
    latestByConversation.set(run.conversationId, run);
    try {
      port.postMessage(
        RunSnapshotEnvelopeSchema.parse({
          version: 1,
          type: "run.snapshot",
          run,
          ...(eventType === undefined ? {} : { eventType }),
        }),
      );
    } catch {
      cleanup();
    }
  };
  const unsubscribe = source.subscribeSnapshots((run, eventType) => {
    if (listing) pending.set(run.id, { run, eventType });
    else post(run, eventType);
  });
  const cleanup = onPortDisconnect(port, () => {
    if (!connected) return;
    connected = false;
    unsubscribe();
    port.onDisconnect.removeListener(cleanup);
  });

  void source
    .listRuns()
    .then((runs) => {
      if (!connected) return;
      const revisions = new Map(runs.map((run) => [run.id, run.revision]));
      // Replay only the canonical run per conversation so older historical runs from previous
      // interrupt/continue cycles (or timestamp ties) cannot overwrite an active or paused run.
      for (const run of selectCanonicalRunsByConversation(runs).values()) {
        post(run);
      }
      listing = false;
      for (const { run, eventType } of pending.values()) {
        if ((revisions.get(run.id) ?? -1) < run.revision) post(run, eventType);
      }
      pending.clear();
    })
    .catch(() => {
      if (!connected) return;
      listing = false;
      pending.clear();
      cleanup();
      try {
        port.disconnect?.();
      } catch {
        /* ignore disconnect race */
      }
    });
  return cleanup;
}
