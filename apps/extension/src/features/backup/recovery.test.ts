import "fake-indexeddb/auto";

import { AgentRunSchema, createId, SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcRouter } from "../../platform/messaging/router";
import { WebAssistDatabase } from "../../platform/storage/database";
import { registerArchiveRoutes } from "./archive-routes";
import { createPortableBackup } from "./export";
import { restorePortableBackupAndSettings } from "./import";
import { createRestoreRecovery } from "./recovery";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

const settings = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });

function openDatabase(): WebAssistDatabase {
  const database = new WebAssistDatabase(`restore-recovery-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

async function interruptedRestore(): Promise<{
  database: WebAssistDatabase;
  store: {
    getSnapshot(): Promise<typeof settings>;
    replaceSnapshot(value: typeof settings): Promise<typeof settings>;
  };
  release(): void;
}> {
  const source = openDatabase();
  const database = openDatabase();
  await source.memories.add({
    id: `memory_${crypto.randomUUID()}` as never,
    scope: "global",
    content: "pre-restore memory",
    provenance: "user",
    createdAt: 1,
    updatedAt: 1,
  } as never);
  const backup = await createPortableBackup(source, settings, 100);
  // The settings commit is what fails twice: first in the restore, then again in its
  // rollback, which is the only path that parks the claim at rollback_pending.
  let failures = 2;
  const store = {
    getSnapshot: async () => settings,
    replaceSnapshot: async (value: typeof settings) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("settings quota exceeded");
      }
      return value;
    },
  };
  await expect(restorePortableBackupAndSettings(database, store, backup)).rejects.toMatchObject({
    code: "UNCERTAIN_SIDE_EFFECT",
  });
  return { database, store, release: () => undefined };
}

describe("restore recovery", () => {
  it("clears the claim left by an interrupted restore and re-opens importing", async () => {
    const { database, store } = await interruptedRestore();
    await expect(database.restoreSnapshots.get("pending")).resolves.toMatchObject({
      phase: "rollback_pending",
    });
    const warn = vi.fn();
    const recovery = createRestoreRecovery(database, store, { warn });

    await recovery.recoverOnStartup();

    expect(warn).not.toHaveBeenCalled();
    await expect(database.restoreSnapshots.get("pending")).resolves.toBeUndefined();
    await expect(recovery.status()).resolves.toEqual({ pending: false, degraded: false });

    const source = openDatabase();
    const backup = await createPortableBackup(source, settings, 200);
    await expect(
      restorePortableBackupAndSettings(database, store, backup),
    ).resolves.toBeUndefined();
  });

  it("degrades instead of throwing when the claim cannot be repaired", async () => {
    const database = openDatabase();
    await database.restoreSnapshots.put({ id: "pending", createdAt: 1, payload: "not-an-object" });
    const warn = vi.fn();
    const recovery = createRestoreRecovery(
      database,
      {
        getSnapshot: async () => settings,
        replaceSnapshot: async (value: typeof settings) => value,
      },
      { warn },
    );

    await expect(recovery.recoverOnStartup()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    await expect(recovery.status()).resolves.toMatchObject({ pending: true, degraded: true });
    await expect(database.restoreSnapshots.get("pending")).resolves.toBeDefined();
    await expect(recovery.recover()).rejects.toMatchObject({ code: "UNCERTAIN_SIDE_EFFECT" });
  });

  it("is a no-op when no claim is outstanding", async () => {
    const database = openDatabase();
    const warn = vi.fn();
    const recovery = createRestoreRecovery(
      database,
      {
        getSnapshot: async () => settings,
        replaceSnapshot: async (value: typeof settings) => value,
      },
      { warn },
    );

    await expect(recovery.recoverOnStartup()).resolves.toBeUndefined();
    await expect(recovery.recover()).resolves.toEqual({
      recovered: false,
      status: { pending: false, degraded: false },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("exposes the retry over RPC so a user can unlock without clearing extension data", async () => {
    const { database, store } = await interruptedRestore();
    const recovery = createRestoreRecovery(database, store);
    const router = registerArchiveRoutes(
      new RpcRouter(),
      {
        backup: async () => ({ id: "snapshot_0", sites: 0, bytes: 0 }),
        list: async () => [],
        restore: async () => ({ restored: true as const, skipped: [] }),
      },
      recovery,
    );

    const status = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "archive.restore.status",
      params: {},
    });
    expect(status).toMatchObject({ ok: true, value: { pending: true, degraded: false } });

    const retried = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "archive.restore.recover",
      params: {},
    });
    expect(retried).toMatchObject({
      ok: true,
      value: { recovered: true, status: { pending: false, degraded: false } },
    });
    await expect(database.restoreSnapshots.get("pending")).resolves.toBeUndefined();
  });

  it("refuses a manual recovery while an Agent run is still active", async () => {
    const { database, store } = await interruptedRestore();
    await database.runs.add(
      AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId: createId("conversation"),
        mode: "guarded",
        status: "running",
        target: {
          tabId: 1,
          frameId: 0,
          documentId: "document-1",
          url: "https://active.example/article",
        },
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const recovery = createRestoreRecovery(database, store, { warn: vi.fn() });

    await expect(recovery.recover()).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    // claim 必须原地保留，等用户停掉任务后还能继续恢复。
    await expect(database.restoreSnapshots.get("pending")).resolves.toMatchObject({
      phase: "rollback_pending",
    });

    // 启动自愈不同：它处理的是已中断的遗留 claim，不受活跃运行阻挡。
    await expect(recovery.recoverOnStartup()).resolves.toBeUndefined();
    await expect(database.restoreSnapshots.get("pending")).resolves.toBeUndefined();
  });
});
