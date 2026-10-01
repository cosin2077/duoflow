import {
  NativeBackupLoadParamsSchema,
  NativeBackupSaveParamsSchema,
  type NativeMethod,
} from "@web-assist/contracts";
import { z } from "zod";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { SettingsStore } from "../../platform/storage/settings";
import { createPortableBackup, exportEncryptedBackup } from "../backup/export";
import { importEncryptedBackup, restorePortableBackupAndSettings } from "../backup/import";
import { base64ToBytes, bytesToBase64 } from "../backup/types";

const BACKUP_NAME = "web-assist-state.webassist";
const PassphraseSchema = z.string().min(8).max(1_024);
const BackupSaveResultSchema = z.object({ bytes: z.number().int().nonnegative() }).strict();
const BackupLoadResultSchema = z
  .object({ data: z.string().min(1), bytes: z.number().int().nonnegative() })
  .strict();

export interface CompanionBackupDependencies {
  createEncryptedBackup(passphrase: string): Promise<Uint8Array>;
  restoreEncryptedBackup(data: Uint8Array, passphrase: string): Promise<void>;
  call(method: Exclude<NativeMethod, "health">, params: unknown): Promise<unknown>;
}

export class CompanionBackupService {
  constructor(private readonly dependencies: CompanionBackupDependencies) {}

  async backup(passphrase: string): Promise<{ bytes: number }> {
    const validated = PassphraseSchema.parse(passphrase);
    const encrypted = await this.dependencies.createEncryptedBackup(validated);
    return BackupSaveResultSchema.parse(
      await this.dependencies.call(
        "backup.save",
        NativeBackupSaveParamsSchema.parse({
          name: BACKUP_NAME,
          data: bytesToBase64(encrypted),
          overwrite: true,
        }),
      ),
    );
  }

  async restore(passphrase: string): Promise<{ restored: true }> {
    const validated = PassphraseSchema.parse(passphrase);
    const result = BackupLoadResultSchema.parse(
      await this.dependencies.call(
        "backup.load",
        NativeBackupLoadParamsSchema.parse({ name: BACKUP_NAME }),
      ),
    );
    await this.dependencies.restoreEncryptedBackup(base64ToBytes(result.data), validated);
    return { restored: true };
  }
}

export function createChromeCompanionBackupService(
  database: WebAssistDatabase,
  settings: SettingsStore,
  client: Pick<CompanionBackupDependencies, "call">,
): CompanionBackupService {
  return new CompanionBackupService({
    call: (method, params) => client.call(method, params),
    async createEncryptedBackup(passphrase) {
      return exportEncryptedBackup(
        await createPortableBackup(database, await settings.getSnapshot(), Date.now(), {
          includeSiteApiKeys: true,
        }),
        passphrase,
      );
    },
    async restoreEncryptedBackup(data, passphrase) {
      const backup = await importEncryptedBackup(data, passphrase);
      await restorePortableBackupAndSettings(database, settings, backup, {
        includeIncomingSiteApiKeys: true,
      });
    },
  });
}
