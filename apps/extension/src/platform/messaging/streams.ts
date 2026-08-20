import { type AgentRun, RunSnapshotEnvelopeSchema } from "@web-assist/contracts";

import { RUN_SNAPSHOT_PORT, type RuntimePort } from "./ports";

export interface ClientRuntimePort extends RuntimePort {
  disconnect(): void;
}

export type RuntimePortConnector = () => ClientRuntimePort;

export function subscribeRunSnapshots(
  connect: RuntimePortConnector,
  listener: (run: AgentRun) => void,
): () => void {
  const port = connect();
  let connected = true;
  const handleMessage = (message: unknown) => {
    const parsed = RunSnapshotEnvelopeSchema.safeParse(message);
    if (parsed.success) listener(parsed.data.run);
  };
  const cleanupListeners = () => {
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

export function subscribeChromeRunSnapshots(listener: (run: AgentRun) => void): () => void {
  return subscribeRunSnapshots(() => chrome.runtime.connect({ name: RUN_SNAPSHOT_PORT }), listener);
}
