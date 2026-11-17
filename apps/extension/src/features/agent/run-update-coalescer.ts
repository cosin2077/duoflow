import type { AgentRun, RunEventType } from "@web-assist/contracts";

export interface PendingRunUpdate {
  run: AgentRun;
  eventType: RunEventType | undefined;
}

/**
 * Coalesces rapid run-update events (one per streaming checkpoint) into bounded flushes.
 * The streaming layer can emit many events per second; each one used to trigger a full
 * snapshot refetch plus a full React re-render, so the panel saturates the renderer main
 * thread during generation. Keeping only the newest event per run id is safe: consumers
 * reload the whole snapshot for that run anyway.
 */
export function createRunUpdateCoalescer(
  delayMs: number,
  flush: (updates: PendingRunUpdate[]) => void,
): {
  push: (run: AgentRun, eventType?: RunEventType) => void;
  dispose: () => void;
} {
  const pending = new Map<string, PendingRunUpdate>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const drain = () => {
    timer = undefined;
    const updates = [...pending.values()];
    pending.clear();
    if (updates.length > 0) flush(updates);
  };
  return {
    push(run, eventType) {
      if (disposed) return;
      pending.set(run.id, { run, eventType });
      timer ??= setTimeout(drain, delayMs);
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending.clear();
    },
  };
}
