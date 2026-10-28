import { type AgentRun, type RunEventType, RunSnapshotEnvelopeSchema } from "@web-assist/contracts";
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
  onMessage: MessageEvent;
  onDisconnect: DisconnectEvent;
}

export interface RunSnapshotSource {
  listRuns(): Promise<AgentRun[]>;
  subscribeSnapshots(listener: (run: AgentRun, eventType: RunEventType) => void): () => void;
}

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

export function registerRunSnapshotPort(port: RuntimePort, source: RunSnapshotSource): () => void {
  let connected = true;
  let listing = true;
  const pending = new Map<string, { run: AgentRun; eventType: RunEventType }>();
  const post = (run: AgentRun, eventType?: RunEventType) => {
    if (!connected) return;
    port.postMessage(
      RunSnapshotEnvelopeSchema.parse({
        version: 1,
        type: "run.snapshot",
        run,
        ...(eventType === undefined ? {} : { eventType }),
      }),
    );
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

  void source.listRuns().then((runs) => {
    if (!connected) return;
    const revisions = new Map(runs.map((run) => [run.id, run.revision]));
    for (const run of runs) post(run);
    listing = false;
    for (const { run, eventType } of pending.values()) {
      if ((revisions.get(run.id) ?? -1) < run.revision) post(run, eventType);
    }
    pending.clear();
  });
  return cleanup;
}
