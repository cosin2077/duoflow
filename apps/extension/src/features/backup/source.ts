import { WebAssistDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import {
  type ConfigImportMode,
  type ConfigImportSummary,
  createConfigExport,
  importConfigSnapshot,
  serializeConfigExport,
} from "./config-portable";
import { createPortableBackup, exportEncryptedBackup } from "./export";
import { importEncryptedBackup, restorePortableBackupAndSettings } from "./import";

export interface BackupSource {
  exportBackup(passphrase: string): Promise<{ fileName: string; bytes: number }>;
  importBackup(file: { arrayBuffer(): Promise<ArrayBuffer> }, passphrase: string): Promise<void>;
  exportConfig?(): Promise<{ fileName: string; bytes: number }>;
  importConfig?(
    file: { text(): Promise<string> },
    mode?: ConfigImportMode,
  ): Promise<ConfigImportSummary>;
  estimateStorage(): Promise<{ usage: number; quota: number }>;
}

function triggerDownload(bytes: Uint8Array, fileName: string, mimeType = "application/json") {
  const blob = new Blob([bytes as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createChromeBackupSource(
  database = new WebAssistDatabase(),
  settings = new SettingsStore(),
): BackupSource {
  return {
    async exportBackup(passphrase) {
      const payload = await createPortableBackup(
        database,
        await settings.getSnapshot(),
        Date.now(),
        {
          includeSiteApiKeys: true,
        },
      );
      const encrypted = await exportEncryptedBackup(payload, passphrase);
      const fileName = `web-assist-${new Date(payload.createdAt).toISOString().slice(0, 10)}.webassist`;
      triggerDownload(encrypted, fileName);
      return { fileName, bytes: encrypted.byteLength };
    },
    async importBackup(file, passphrase) {
      const backup = await importEncryptedBackup(
        new Uint8Array(await file.arrayBuffer()),
        passphrase,
      );
      await restorePortableBackupAndSettings(database, settings, backup, {
        includeIncomingSiteApiKeys: true,
      });
    },
    async exportConfig() {
      const payload = await createConfigExport(database, await settings.getSnapshot(), Date.now());
      const bytes = serializeConfigExport(payload);
      const fileName = `web-assist-config-${new Date(payload.createdAt).toISOString().slice(0, 10)}.json`;
      triggerDownload(bytes, fileName);
      return { fileName, bytes: bytes.byteLength };
    },
    async importConfig(file, mode = "merge") {
      return importConfigSnapshot(database, settings, await file.text(), mode);
    },
    async estimateStorage() {
      const estimate = await navigator.storage.estimate();
      return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
    },
  };
}
