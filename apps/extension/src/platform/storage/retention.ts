import type { RunEvent } from "@web-assist/contracts";
import type { WebAssistDatabase } from "./database";

export interface DatabaseRetentionOptions {
  /** Maximum number of `runtimeEvents` rows retained (newest kept). */
  maxRuntimeEvents?: number;
  /** Maximum number of rows pruned per pass to keep startup work bounded. */
  batchLimit?: number;
}

export interface DatabaseRetentionResult {
  removedRuntimeEvents: number;
  removedOrphanRunEvents: number;
}

const DEFAULT_MAX_RUNTIME_EVENTS = 2_000;
const DEFAULT_BATCH_LIMIT = 5_000;

/**
 * Best-effort bounded cleanup for high-churn append-only event tables:
 * - Caps `runtimeEvents` to the newest `maxRuntimeEvents` rows.
 * - Removes orphaned `runEvents` whose `runId` no longer exists in `runs`.
 */
export async function pruneDatabaseEventLogs(
  database: WebAssistDatabase,
  options: DatabaseRetentionOptions = {},
): Promise<DatabaseRetentionResult> {
  const maxRuntimeEvents = Math.max(0, options.maxRuntimeEvents ?? DEFAULT_MAX_RUNTIME_EVENTS);
  const batchLimit = Math.max(1, options.batchLimit ?? DEFAULT_BATCH_LIMIT);

  let removedRuntimeEvents = 0;
  const totalRuntimeEvents = await database.runtimeEvents.count();
  if (totalRuntimeEvents > maxRuntimeEvents) {
    const excess = Math.min(totalRuntimeEvents - maxRuntimeEvents, batchLimit);
    const oldestIds = await database.runtimeEvents.orderBy("createdAt").limit(excess).primaryKeys();
    if (oldestIds.length > 0) {
      await database.runtimeEvents.bulkDelete(oldestIds);
      removedRuntimeEvents = oldestIds.length;
    }
  }

  let removedOrphanRunEvents = 0;
  const liveRunIds = new Set(await database.runs.toCollection().primaryKeys());
  const orphanEventIds: RunEvent["id"][] = [];
  await database.runEvents.each((event) => {
    if (orphanEventIds.length >= batchLimit) return;
    if (!liveRunIds.has(event.runId)) {
      orphanEventIds.push(event.id);
    }
  });
  if (orphanEventIds.length > 0) {
    await database.runEvents.bulkDelete(orphanEventIds);
    removedOrphanRunEvents = orphanEventIds.length;
  }

  return { removedRuntimeEvents, removedOrphanRunEvents };
}
