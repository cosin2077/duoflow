import { WebAssistDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import { createPortableBackup, exportEncryptedBackup } from "./export";
import { importEncryptedBackup, restorePortableBackupAndSettings } from "./import";

export interface BackupSource {
  exportBackup(passphrase: string): Promise<{ fileName: string; bytes: number }>;
  importBackup(file: { arrayBuffer(): Promise<ArrayBuffer> }, passphrase: string): Promise<void>;
  estimateStorage(): Promise<{ usage: number; quota: number }>;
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
      const blob = new Blob([encrypted], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();
      } finally {
        URL.revokeObjectURL(url);
      }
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
    async estimateStorage() {
      const estimate = await navigator.storage.estimate();
      return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
    },
  };
}
