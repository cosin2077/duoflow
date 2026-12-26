import { PRODUCT_NAME } from "@duoflow/brand";
import { domainError, type SettingsSnapshot, SettingsSnapshotSchema } from "@duoflow/contracts";
import type { z } from "zod";

import { type DuoFlowDatabase, RestoreSnapshotRecordSchema } from "../../platform/storage/database";
import { clearTextBlobCache } from "../../platform/storage/text-blobs";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import type { ConfigSyncStorageArea } from "../server/config-sync";
import { createPortableBackup } from "./export";
import {
  base64ToBytes,
  deriveBackupKey,
  EncryptedBackupEnvelopeSchema,
  type PortableBackup,
  PortableBackupSchema,
} from "./types";

const restoreQueues = new WeakMap<DuoFlowDatabase, Promise<void>>();

const TERMINAL_RUN_STATUSES = ["completed", "failed", "aborted"];
/**
 * The workflow is mid-execution in these states, and startup recovery resumes them. A lease that
 * merely looks expired must not be read as permission to overwrite the database.
 */
const IN_FLIGHT_RUN_STATUSES = new Set(["running", "waiting_tool", "waiting_document"]);

/**
 * Non-terminal runs that still own live work.
 *
 * A real profile accumulates `created` / `waiting_model` / `paused` rows from tabs that were
 * closed or paused long ago: nothing holds them and nothing will ever finish them. Counting every
 * non-terminal row made a backup permanently unimportable in those profiles, so a run only blocks
 * the restore while an unexpired conversation lease covers it.
 */
export async function blockingRunCount(
  database: DuoFlowDatabase,
  now = Date.now(),
): Promise<number> {
  const nonTerminal = await database.runs.where("status").noneOf(TERMINAL_RUN_STATUSES).toArray();
  if (nonTerminal.length === 0) return 0;
  const conversationIds = [...new Set(nonTerminal.map((run) => run.conversationId))];
  const leases = await database.conversationLeases.bulkGet(conversationIds);
  const leased = new Set<string>();
  for (const lease of leases) {
    if (lease !== undefined && lease.expiresAt > now) leased.add(lease.conversationId);
  }
  return nonTerminal.filter(
    (run) => IN_FLIGHT_RUN_STATUSES.has(run.status) || leased.has(run.conversationId),
  ).length;
}

async function runRollbackContinuation(error: unknown): Promise<void> {
  if (typeof error !== "object" || error === null || !("rollback" in error)) return;
  const rollback = (error as { rollback?: unknown }).rollback;
  if (typeof rollback === "function") await Promise.resolve(rollback());
}

export function withRestoreLock<T>(
  database: DuoFlowDatabase,
  action: () => Promise<T>,
): Promise<T> {
  const previous = restoreQueues.get(database) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(action);
  restoreQueues.set(
    database,
    current.then(
      () => undefined,
      () => undefined,
    ),
  );
  return current;
}

export async function claimRestoreSnapshot(
  database: DuoFlowDatabase,
  payload: unknown,
): Promise<void> {
  const record = RestoreSnapshotRecordSchema.parse({
    id: "pending",
    createdAt: Date.now(),
    owner: `restore_${crypto.randomUUID()}`,
    phase: "preparing",
    payload,
  });
  await database.transaction("rw", database.restoreSnapshots, async () => {
    if ((await database.restoreSnapshots.get("pending")) !== undefined) {
      throw domainError("UNCERTAIN_SIDE_EFFECT", "已有恢复任务处于未确认状态，请先恢复或解锁");
    }
    await database.restoreSnapshots.add(record);
  });
}

export async function importEncryptedBackup(
  input: Uint8Array,
  passphrase: string,
): Promise<PortableBackup> {
  // The three failure classes below need different user action: a wrong file, a
  // wrong passphrase, or a backup this build cannot read. Reporting all of them
  // as "口令错误" sent users with a newer/older archive hunting the wrong cause.
  let envelope: z.infer<typeof EncryptedBackupEnvelopeSchema>;
  try {
    envelope = EncryptedBackupEnvelopeSchema.parse(
      JSON.parse(new TextDecoder().decode(input)) as unknown,
    );
  } catch {
    throw domainError(
      "INVALID_CONFIGURATION",
      `无法读取备份文件：这不是 ${PRODUCT_NAME} 备份，或文件已损坏。`,
    );
  }
  let salt: Uint8Array<ArrayBuffer>;
  let iv: Uint8Array<ArrayBuffer>;
  try {
    salt = base64ToBytes(envelope.crypto.salt);
    iv = base64ToBytes(envelope.crypto.iv);
  } catch {
    throw domainError(
      "INVALID_CONFIGURATION",
      `无法读取备份文件：这不是 ${PRODUCT_NAME} 备份，或文件已损坏。`,
    );
  }
  if (salt.byteLength !== 16 || iv.byteLength !== 12) {
    throw domainError(
      "INVALID_CONFIGURATION",
      `无法读取备份文件：这不是 ${PRODUCT_NAME} 备份，或文件已损坏。`,
    );
  }
  const key = await deriveBackupKey(
    passphrase,
    salt as Uint8Array<ArrayBuffer>,
    envelope.crypto.iterations,
    "decrypt",
  );
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      base64ToBytes(envelope.ciphertext),
    );
  } catch {
    throw domainError(
      "INVALID_CONFIGURATION",
      `无法解密备份：请核对备份密码，并确认文件完整且由 ${PRODUCT_NAME} 导出。`,
    );
  }
  try {
    return PortableBackupSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)) as unknown);
  } catch {
    throw domainError(
      "INVALID_CONFIGURATION",
      `备份已解密，但版本或结构不受当前扩展支持：请升级 ${PRODUCT_NAME} 后重试。`,
    );
  }
}

export async function restorePortableBackupUnlocked(
  database: DuoFlowDatabase,
  input: PortableBackup,
  options: { allowActiveRuns?: boolean } = {},
): Promise<PortableBackup["settings"]> {
  const backup = PortableBackupSchema.parse(input);
  if (!options.allowActiveRuns) {
    const activeRuns = await blockingRunCount(database);
    if (activeRuns > 0) {
      throw domainError(
        "INVALID_CONFIGURATION",
        `还有 ${activeRuns} 个任务正在运行，请先停止后再导入备份`,
      );
    }
  }
  const tables = [
    database.runs,
    database.runEvents,
    database.conversations,
    database.conversationAutomationStates,
    database.conversationDrafts,
    database.messages,
    database.toolCalls,
    database.subAgentRuns,
    database.approvalGrants,
    database.artifacts,
    database.artifactBlobs,
    database.textBlobs,
    database.pageAnnotations,
    database.annotationOperations,
    database.researchAnchors,
    database.memories,
    database.toolVariables,
    database.globalState,
    database.crossPageMailbox,
    database.queuedInstructions,
    database.queueClaims,
    database.runtimeTasks,
    database.runtimePlugins,
    database.runtimeEvents,
    database.modelCapabilities,
    database.backgroundTabTasks,
    database.remoteTasks,
    database.remoteOutbox,
    database.pageSourceResources,
    database.pageSourceIndexes,
    database.pageSourceOverlays,
    database.reflectionLogs,
    database.conversationLeases,
  ] as const;
  await database.transaction("rw", tables, async () => {
    await Promise.all(tables.map((table) => table.clear()));
    await database.runs.bulkPut(backup.records.runs);
    await database.runEvents.bulkPut(backup.records.runEvents);
    await database.conversations.bulkPut(backup.records.conversations);
    await database.conversationAutomationStates.bulkPut(
      backup.records.conversationAutomationStates,
    );
    await database.conversationDrafts.bulkPut(backup.records.conversationDrafts);
    await database.messages.bulkPut(
      backup.records.messages.map((message) =>
        message.userInput
          ? {
              ...message,
              userInput: {
                ...message.userInput,
                status: "expired" as const,
                revision: message.userInput.revision + 1,
              },
            }
          : message,
      ),
    );
    await database.toolCalls.bulkPut(backup.records.toolCalls);
    await database.subAgentRuns.bulkPut(
      backup.records.subAgentRuns.map((run) => ({
        ...run,
        status: run.status === "running" ? "interrupted" : run.status,
      })),
    );
    await database.approvalGrants.bulkPut(backup.records.approvalGrants);
    await database.artifacts.bulkPut(backup.records.artifacts);
    await database.artifactBlobs.bulkPut(
      backup.records.artifactBlobs.map((record) => ({
        sha256: record.sha256,
        size: record.size,
        blob: new Blob([base64ToBytes(record.data)], { type: record.mimeType }),
      })),
    );
    await database.pageAnnotations.bulkPut(backup.records.pageAnnotations);
    await database.annotationOperations.bulkPut(backup.records.annotationOperations);
    await database.researchAnchors.bulkPut(backup.records.researchAnchors);
    await database.memories.bulkPut(backup.records.memories);
    await database.toolVariables.bulkPut(backup.records.toolVariables);
    await database.globalState.bulkPut(
      backup.records.globalState.filter((row) => !row.key.startsWith("model-result-cache:v1:")),
    );
    await database.crossPageMailbox.bulkPut(backup.records.crossPageMailbox);
    await database.queuedInstructions.bulkPut(backup.records.queuedInstructions);
    await database.runtimeTasks.bulkPut(
      backup.records.runtimeTasks.map((task) =>
        task.monitor
          ? {
              ...task,
              enabled: false,
              claim: undefined,
              nextRunAt: null,
              monitor: {
                ...task.monitor,
                state: ["matched", "expired", "cancelled"].includes(task.monitor.state)
                  ? task.monitor.state
                  : ("paused" as const),
              },
            }
          : task,
      ),
    );
    await database.runtimePlugins.bulkPut(backup.records.runtimePlugins);
    await database.runtimeEvents.bulkPut(backup.records.runtimeEvents);
    await database.modelCapabilities.bulkPut(backup.records.modelCapabilities);
    await database.backgroundTabTasks.bulkPut(backup.records.backgroundTabTasks);
    await database.remoteTasks.bulkPut(backup.records.remoteTasks);
    await database.remoteOutbox.bulkPut(backup.records.remoteOutbox);
    await database.pageSourceResources.bulkPut(backup.records.pageSourceResources);
    await database.pageSourceIndexes.bulkPut(backup.records.pageSourceIndexes);
    await database.queueClaims.bulkPut(backup.records.queueClaims);
    await database.pageSourceOverlays.bulkPut(backup.records.pageSourceOverlays);
    await database.reflectionLogs.bulkPut(backup.records.reflectionLogs);
    await database.conversationLeases.clear();
  });
  clearTextBlobCache();
  return backup.settings;
}

export function restorePortableBackup(
  database: DuoFlowDatabase,
  input: PortableBackup,
): Promise<PortableBackup["settings"]> {
  return withRestoreLock(database, () => restorePortableBackupUnlocked(database, input));
}

interface BackupSettingsStore {
  getSnapshot(): Promise<SettingsSnapshot>;
  replaceSnapshot(
    settings: SettingsSnapshot,
    options?: { includeIncomingSiteApiKeys?: boolean },
  ): Promise<SettingsSnapshot>;
}

interface RuntimeStateRollbackSnapshot {
  pageAutomations?: unknown;
  lifecycleHooks?: unknown;
}

async function captureRuntimeStateRollback(
  storageArea: ConfigSyncStorageArea,
): Promise<RuntimeStateRollbackSnapshot> {
  const stored = await storageArea.get([PAGE_AUTOMATION_STORAGE_KEY, LIFECYCLE_HOOK_STORAGE_KEY]);
  return {
    ...(Object.hasOwn(stored, PAGE_AUTOMATION_STORAGE_KEY)
      ? { pageAutomations: stored[PAGE_AUTOMATION_STORAGE_KEY] }
      : {}),
    ...(Object.hasOwn(stored, LIFECYCLE_HOOK_STORAGE_KEY)
      ? { lifecycleHooks: stored[LIFECYCLE_HOOK_STORAGE_KEY] }
      : {}),
  };
}

async function applyRuntimeStateStorage(
  storageArea: ConfigSyncStorageArea,
  runtimeState: NonNullable<PortableBackup["runtimeState"]>,
): Promise<void> {
  if (runtimeState.pageAutomations.length > 0) {
    await storageArea.set({ [PAGE_AUTOMATION_STORAGE_KEY]: runtimeState.pageAutomations });
  } else {
    await storageArea.remove(PAGE_AUTOMATION_STORAGE_KEY);
  }
  if (runtimeState.lifecycleHooks.length > 0) {
    await storageArea.set({ [LIFECYCLE_HOOK_STORAGE_KEY]: runtimeState.lifecycleHooks });
  } else {
    await storageArea.remove(LIFECYCLE_HOOK_STORAGE_KEY);
  }
}

async function restoreRuntimeStateRollback(
  storageArea: ConfigSyncStorageArea,
  snapshot: RuntimeStateRollbackSnapshot,
): Promise<void> {
  if (Object.hasOwn(snapshot, "pageAutomations") && snapshot.pageAutomations !== undefined) {
    await storageArea.set({ [PAGE_AUTOMATION_STORAGE_KEY]: snapshot.pageAutomations });
  } else {
    await storageArea.remove(PAGE_AUTOMATION_STORAGE_KEY);
  }
  if (Object.hasOwn(snapshot, "lifecycleHooks") && snapshot.lifecycleHooks !== undefined) {
    await storageArea.set({ [LIFECYCLE_HOOK_STORAGE_KEY]: snapshot.lifecycleHooks });
  } else {
    await storageArea.remove(LIFECYCLE_HOOK_STORAGE_KEY);
  }
}

export function restorePortableBackupAndSettings(
  database: DuoFlowDatabase,
  settings: BackupSettingsStore,
  input: PortableBackup,
  options: {
    includeIncomingSiteApiKeys?: boolean;
    storageArea?: ConfigSyncStorageArea;
  } = {},
): Promise<void> {
  return withRestoreLock(database, async () => {
    const backup = PortableBackupSchema.parse(input);
    const activeRuns = await blockingRunCount(database);
    if (activeRuns > 0) {
      throw domainError(
        "INVALID_CONFIGURATION",
        `还有 ${activeRuns} 个任务正在运行，请先停止后再导入备份`,
      );
    }
    const previousSettings = await settings.getSnapshot();
    const previousDatabase = await createPortableBackup(database, previousSettings);
    const shouldRestoreRuntime =
      options.storageArea !== undefined && backup.runtimeState !== undefined;
    const previousRuntimeState =
      shouldRestoreRuntime && options.storageArea
        ? await captureRuntimeStateRollback(options.storageArea)
        : undefined;
    await claimRestoreSnapshot(database, {
      settings: previousSettings,
      backup: previousDatabase,
      ...(previousRuntimeState === undefined ? {} : { runtimeStateRollback: previousRuntimeState }),
    });
    let appliedData = false;
    let appliedRuntimeState = false;
    try {
      await database.restoreSnapshots.update("pending", { phase: "applying" });
      await restorePortableBackupUnlocked(database, backup);
      appliedData = true;
      await settings.replaceSnapshot(backup.settings, options);
      if (shouldRestoreRuntime && options.storageArea && backup.runtimeState) {
        await applyRuntimeStateStorage(options.storageArea, backup.runtimeState);
        appliedRuntimeState = true;
      }
      await database.restoreSnapshots.delete("pending");
    } catch (error) {
      if (!appliedData) {
        await database.restoreSnapshots.delete("pending").catch(() => undefined);
        throw error;
      }
      try {
        await restorePortableBackupUnlocked(database, previousDatabase, { allowActiveRuns: true });
        await settings.replaceSnapshot(previousSettings, {
          includeIncomingSiteApiKeys: true,
        });
        if (appliedRuntimeState && options.storageArea && previousRuntimeState !== undefined) {
          await restoreRuntimeStateRollback(options.storageArea, previousRuntimeState);
        }
        await runRollbackContinuation(error);
        await database.restoreSnapshots.delete("pending");
      } catch {
        await database.restoreSnapshots
          .update("pending", { phase: "rollback_pending" })
          .catch(() => undefined);
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "Backup restore failed and rollback could not be confirmed",
        );
      }
      throw error;
    }
  });
}

/** Complete a restore interrupted after its rollback snapshot was persisted. */
export function recoverPendingRestore(
  database: DuoFlowDatabase,
  settings: BackupSettingsStore,
  options: {
    restoreArchiveSideEffects?: (snapshot: unknown) => Promise<void>;
    storageArea?: ConfigSyncStorageArea;
  } = {},
): Promise<boolean> {
  return withRestoreLock(database, async () => {
    const pending = await database.restoreSnapshots.get("pending");
    if (pending === undefined) return false;
    if (pending.phase === "preparing") {
      // Worker stopped before applying any backup data; clear the marker without rolling back.
      await database.restoreSnapshots.delete("pending");
      return false;
    }
    const payload = pending.payload;
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      throw domainError("UNCERTAIN_SIDE_EFFECT", "Pending backup restore cannot be recovered");
    }
    const record = payload as Record<string, unknown>;
    const previousSettings = SettingsSnapshotSchema.parse(record.settings);
    const previousDatabase = PortableBackupSchema.parse(record.backup);
    await restorePortableBackupUnlocked(database, previousDatabase, { allowActiveRuns: true });
    await settings.replaceSnapshot(previousSettings);
    if (
      record.runtimeStateRollback !== undefined &&
      record.runtimeStateRollback !== null &&
      typeof record.runtimeStateRollback === "object" &&
      !Array.isArray(record.runtimeStateRollback) &&
      options.storageArea !== undefined
    ) {
      await restoreRuntimeStateRollback(
        options.storageArea,
        record.runtimeStateRollback as RuntimeStateRollbackSnapshot,
      );
    }
    if (record.archiveRollback !== undefined) {
      if (!options.restoreArchiveSideEffects) {
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "Archive rollback state exists but its local recovery service is unavailable",
        );
      }
      await options.restoreArchiveSideEffects(record.archiveRollback);
    }
    await database.restoreSnapshots.delete("pending");
    return true;
  });
}
