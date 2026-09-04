import { domainError, type SettingsSnapshot } from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { createPortableBackup } from "./export";
import {
  base64ToBytes,
  deriveBackupKey,
  EncryptedBackupEnvelopeSchema,
  type PortableBackup,
  PortableBackupSchema,
} from "./types";

export async function importEncryptedBackup(
  input: Uint8Array,
  passphrase: string,
): Promise<PortableBackup> {
  try {
    const envelope = EncryptedBackupEnvelopeSchema.parse(
      JSON.parse(new TextDecoder().decode(input)) as unknown,
    );
    const salt = base64ToBytes(envelope.crypto.salt);
    const iv = base64ToBytes(envelope.crypto.iv);
    if (salt.byteLength !== 16 || iv.byteLength !== 12) throw new Error("invalid parameters");
    const key = await deriveBackupKey(
      passphrase,
      salt as Uint8Array<ArrayBuffer>,
      envelope.crypto.iterations,
      "decrypt",
    );
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      base64ToBytes(envelope.ciphertext),
    );
    return PortableBackupSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)) as unknown);
  } catch {
    throw domainError(
      "INVALID_CONFIGURATION",
      "Backup passphrase is incorrect or the file is corrupted",
    );
  }
}

export async function restorePortableBackup(
  database: WebAssistDatabase,
  input: PortableBackup,
): Promise<PortableBackup["settings"]> {
  const backup = PortableBackupSchema.parse(input);
  const activeRuns = await database.runs
    .where("status")
    .noneOf(["completed", "failed", "aborted"])
    .count();
  if (activeRuns > 0) {
    throw domainError(
      "INVALID_CONFIGURATION",
      "Cannot restore backup while an Agent run is active",
    );
  }
  const tables = [
    database.runs,
    database.runEvents,
    database.conversations,
    database.conversationAutomationStates,
    database.conversationDrafts,
    database.messages,
    database.toolCalls,
    database.approvalGrants,
    database.artifacts,
    database.artifactBlobs,
    database.annotations,
    database.researchAnchors,
    database.memories,
    database.skills,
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
    await database.messages.bulkPut(backup.records.messages);
    await database.toolCalls.bulkPut(backup.records.toolCalls);
    await database.artifacts.bulkPut(backup.records.artifacts);
    await database.artifactBlobs.bulkPut(
      backup.records.artifactBlobs.map((record) => ({
        sha256: record.sha256,
        size: record.size,
        blob: new Blob([base64ToBytes(record.data)], { type: record.mimeType }),
      })),
    );
    await database.annotations.bulkPut(backup.records.annotations);
    await database.researchAnchors.bulkPut(backup.records.researchAnchors);
    await database.memories.bulkPut(backup.records.memories);
    await database.skills.bulkPut(backup.records.skills);
    await database.toolVariables.bulkPut(backup.records.toolVariables);
    await database.globalState.bulkPut(backup.records.globalState);
    await database.crossPageMailbox.bulkPut(backup.records.crossPageMailbox);
    await database.queuedInstructions.bulkPut(backup.records.queuedInstructions);
    await database.runtimeTasks.bulkPut(backup.records.runtimeTasks);
    await database.runtimePlugins.bulkPut(backup.records.runtimePlugins);
    await database.runtimeEvents.bulkPut(backup.records.runtimeEvents);
    await database.pageSourceOverlays.bulkPut(backup.records.pageSourceOverlays);
  });
  return backup.settings;
}

interface BackupSettingsStore {
  getSnapshot(): Promise<SettingsSnapshot>;
  replaceSnapshot(settings: SettingsSnapshot): Promise<SettingsSnapshot>;
}

export async function restorePortableBackupAndSettings(
  database: WebAssistDatabase,
  settings: BackupSettingsStore,
  input: PortableBackup,
): Promise<void> {
  const backup = PortableBackupSchema.parse(input);
  const previousSettings = await settings.getSnapshot();
  const previousDatabase = await createPortableBackup(database, previousSettings);
  await restorePortableBackup(database, backup);
  try {
    await settings.replaceSnapshot(backup.settings);
  } catch (error) {
    try {
      await restorePortableBackup(database, previousDatabase);
      await settings.replaceSnapshot(previousSettings);
    } catch {
      throw domainError(
        "UNCERTAIN_SIDE_EFFECT",
        "Backup restore failed and rollback could not be confirmed",
      );
    }
    throw error;
  }
}
