import { safeErrorMessage } from "../../platform/logging/safe-error";
import type { WebAssistDatabase } from "../../platform/storage/database";
import { recoverPendingRestore } from "./import";

/** Derived from the recovery entry point so this module never duplicates its contract. */
export type BackupSettingsStore = Parameters<typeof recoverPendingRestore>[1];

export interface RestoreRecoveryStatus {
  /** A restore claim outlives its rollback snapshot, so every new import is refused while it survives. */
  pending: boolean;
  /** The last attempt failed, so only an explicit user retry can re-open the backup feature. */
  degraded: boolean;
  message?: string;
}

export interface RestoreRecovery {
  status(): Promise<RestoreRecoveryStatus>;
  recover(): Promise<{ recovered: boolean; status: RestoreRecoveryStatus }>;
  /** Startup hook: never rejects, so a claim that cannot be repaired cannot keep the worker from booting. */
  recoverOnStartup(): Promise<void>;
}

export function createRestoreRecovery(
  database: WebAssistDatabase,
  settings: BackupSettingsStore,
  options: { warn?: (message: string) => void } = {},
): RestoreRecovery {
  let failure: string | undefined;
  const status = async (): Promise<RestoreRecoveryStatus> => {
    const pending = (await database.restoreSnapshots.get("pending")) !== undefined;
    return {
      pending,
      degraded: failure !== undefined,
      ...(failure === undefined ? {} : { message: failure }),
    };
  };
  const attempt = async (): Promise<boolean> => {
    try {
      const recovered = await recoverPendingRestore(database, settings);
      failure = undefined;
      return recovered;
    } catch (error) {
      failure = safeErrorMessage(error, "未能自动完成上次中断的恢复");
      throw error;
    }
  };
  return {
    status,
    async recover() {
      return { recovered: await attempt(), status: await status() };
    },
    async recoverOnStartup() {
      try {
        await attempt();
      } catch {
        // The claim stays on disk on purpose: the manual route can retry it once the
        // underlying cause is gone, while the rest of the worker keeps starting.
        options.warn?.(failure ?? "未能自动完成上次中断的恢复");
      }
    },
  };
}
