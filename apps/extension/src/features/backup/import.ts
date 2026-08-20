import { domainError } from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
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
  const tables = [
    database.runs,
    database.runEvents,
    database.conversations,
    database.messages,
    database.toolCalls,
    database.approvalGrants,
    database.artifacts,
    database.artifactBlobs,
    database.annotations,
    database.memories,
  ] as const;
  await database.transaction("rw", tables, async () => {
    await Promise.all(tables.map((table) => table.clear()));
    await database.runs.bulkPut(backup.records.runs);
    await database.runEvents.bulkPut(backup.records.runEvents);
    await database.conversations.bulkPut(backup.records.conversations);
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
    await database.memories.bulkPut(backup.records.memories);
  });
  return backup.settings;
}
