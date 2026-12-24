import { downloadBlob } from "../../platform/download";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import type { ConfigSyncStorageArea } from "../server/config-sync";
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
  downloadBlob(new Blob([bytes as BlobPart], { type: mimeType }), fileName);
}

function defaultChromeLocalStorage(): ConfigSyncStorageArea | undefined {
  const local = (globalThis as { chrome?: { storage?: { local?: ConfigSyncStorageArea } } }).chrome
    ?.storage?.local;
  return local && typeof local.get === "function" && typeof local.set === "function"
    ? local
    : undefined;
}

export function createChromeBackupSource(
  database = new DuoFlowDatabase(),
  settings = new SettingsStore(),
  storageArea: ConfigSyncStorageArea | undefined = defaultChromeLocalStorage(),
): BackupSource {
  return {
    async exportBackup(passphrase) {
      const payload = await createPortableBackup(
        database,
        await settings.getSnapshot(),
        Date.now(),
        {
          includeSiteApiKeys: true,
          ...(storageArea === undefined ? {} : { storageArea }),
        },
      );
      const encrypted = await exportEncryptedBackup(payload, passphrase);
      const fileName = `duoflow-${new Date(payload.createdAt).toISOString().slice(0, 10)}.duoflow`;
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
        ...(storageArea === undefined ? {} : { storageArea }),
      });
    },
    async exportConfig() {
      const payload = await createConfigExport(database, await settings.getSnapshot(), Date.now(), {
        ...(storageArea === undefined ? {} : { storageArea }),
      });
      const bytes = serializeConfigExport(payload);
      const fileName = `duoflow-config-${new Date(payload.createdAt).toISOString().slice(0, 10)}.json`;
      triggerDownload(bytes, fileName);
      return { fileName, bytes: bytes.byteLength };
    },
    async importConfig(file, mode = "merge") {
      return importConfigSnapshot(database, settings, await file.text(), mode, {
        ...(storageArea === undefined ? {} : { storageArea }),
      });
    },
    async estimateStorage() {
      const estimate = await navigator.storage.estimate();
      return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
    },
  };
}
