import { domainError } from "@duoflow/contracts";
import { safeErrorMessage } from "../../platform/logging/safe-error";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import type { ConfigSyncStorageArea } from "../server/config-sync";
import { recoverPendingRestore } from "./import";

/** Derived from the recovery entry point so this module never duplicates its contract. */
export type BackupSettingsStore = Parameters<typeof recoverPendingRestore>[1];

function defaultChromeLocalStorage(): ConfigSyncStorageArea | undefined {
  const local = (globalThis as { chrome?: { storage?: { local?: ConfigSyncStorageArea } } }).chrome
    ?.storage?.local;
  return local && typeof local.get === "function" && typeof local.set === "function"
    ? local
    : undefined;
}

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
  database: DuoFlowDatabase,
  settings: BackupSettingsStore,
  options: {
    warn?: (message: string) => void;
    restoreArchiveSideEffects?: (snapshot: unknown) => Promise<void>;
    storageArea?: ConfigSyncStorageArea;
  } = {},
): RestoreRecovery {
  let failure: string | undefined;
  const storageArea = options.storageArea ?? defaultChromeLocalStorage();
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
      const recovered = await recoverPendingRestore(database, settings, {
        ...(options.restoreArchiveSideEffects === undefined
          ? {}
          : { restoreArchiveSideEffects: options.restoreArchiveSideEffects }),
        ...(storageArea === undefined ? {} : { storageArea }),
      });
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
      // 启动自愈必须无视活跃运行（那是恢复已中断的遗留 claim，不覆盖新数据）；
      // 但用户手动触发时若还有 Agent 在跑，回滚会盖掉正在写入的数据。
      const activeRuns = await database.runs
        .where("status")
        .noneOf(["completed", "failed", "aborted"])
        .count();
      if (activeRuns > 0) {
        throw domainError(
          "INVALID_CONFIGURATION",
          "Agent 运行中不能手动完成恢复，请先停止当前任务再重试",
        );
      }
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
