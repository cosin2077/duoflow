import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  createId,
  domainError,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcRouter } from "../../platform/messaging/router";
import { WebAssistDatabase } from "../../platform/storage/database";
import { type AgentStorageAdapter, AgentStorageService } from "../agent/agent-storage";
import { FileSystemService } from "../agent/file-system";
import { registerArchiveRoutes } from "./archive-routes";
import { createPortableBackup } from "./export";
import { restoreExtensionArchiveSideEffects } from "./extension-archive";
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
  it("restores FileSystem bytes and operation receipts after an interrupted Archive restore", async () => {
    const database = openDatabase();
    const source = openDatabase();
    const destinationFileSystem = new FileSystemService(database);
    const sourceFileSystem = new FileSystemService(source);
    const origin = "https://files.example";
    const previousWorkspace = `origin:${origin}:conversation:previous`;
    const incomingWorkspace = `origin:${origin}:conversation:incoming`;
    const previousSettings = settings;
    let currentSettings = previousSettings;
    let restoredPageAutomations: unknown[] | undefined;
    const store = {
      getSnapshot: async () => currentSettings,
      replaceSnapshot: async (value: typeof settings) => {
        currentSettings = value;
        return value;
      },
    };

    const previousBackup = await createPortableBackup(database, previousSettings, 100);
    const remoteFiles = new Map<
      string,
      {
        content: string;
        contentType: "text/plain" | "application/json";
        etag: string;
        updatedAt: number;
      }
    >();
    let remoteRevision = 0;
    const remote: AgentStorageAdapter = {
      async list() {
        return {
          ok: true,
          truncated: false,
          entries: [...remoteFiles.entries()].map(([path, file]) => ({
            type: "file" as const,
            path,
            contentType: file.contentType,
            bytes: new TextEncoder().encode(file.content).byteLength,
            etag: file.etag,
            updatedAt: file.updatedAt,
          })),
        };
      },
      async get(input) {
        const path = String(input.path);
        const file = remoteFiles.get(path);
        if (!file) throw domainError("NOT_FOUND", "not found");
        return {
          ok: true,
          file: {
            type: "file" as const,
            path,
            ...file,
            bytes: new TextEncoder().encode(file.content).byteLength,
          },
        };
      },
      async put(input) {
        const path = String(input.path);
        const previous = remoteFiles.get(path);
        if (input.ifNoneMatch && previous)
          throw domainError("REVISION_CONFLICT", "remote file exists");
        if (input.ifMatch !== undefined && previous?.etag !== input.ifMatch)
          throw domainError("REVISION_CONFLICT", "remote file changed");
        const content = String(input.content ?? "");
        const file = {
          content,
          contentType: input.contentType ?? "text/plain",
          etag: (++remoteRevision).toString(16).padStart(64, "0"),
          updatedAt: remoteRevision,
        };
        remoteFiles.set(path, file);
        return {
          ok: true,
          file: {
            type: "file" as const,
            path,
            ...file,
            bytes: new TextEncoder().encode(content).byteLength,
          },
        };
      },
      async delete(input) {
        const path = String(input.path);
        const previous = remoteFiles.get(path);
        if (input.ifMatch !== undefined && previous?.etag !== input.ifMatch)
          throw domainError("REVISION_CONFLICT", "remote file changed");
        remoteFiles.delete(path);
        return { ok: true, path, deleted: true };
      },
    };
    const agentStorage = new AgentStorageService(database, { server: remote });
    await remote.put({
      path: "remote/a.txt",
      content: "before",
      contentType: "text/plain",
      ifNoneMatch: true,
    });
    const incomingAgentStorage = {
      version: 1 as const,
      files: [
        {
          provider: "server" as const,
          path: "remote/a.txt",
          contentType: "text/plain" as const,
          content: "after",
        },
        {
          provider: "server" as const,
          path: "remote/new.txt",
          contentType: "text/plain" as const,
          content: "new remote file",
        },
      ],
    };
    const previousAgentStorage = await agentStorage.captureImportRollback(incomingAgentStorage);
    await agentStorage.importCatalog(incomingAgentStorage, previousAgentStorage);
    await destinationFileSystem.execute(
      { action: "write", path: "notes.txt", content: "before", mode: "create" },
      { workspaceId: previousWorkspace, operationId: "archive-restore-previous-write" },
    );
    const previousFileSystem = await destinationFileSystem.exportArchive({ origins: [origin] });
    await sourceFileSystem.execute(
      { action: "write", path: "notes.txt", content: "after", mode: "create" },
      { workspaceId: previousWorkspace },
    );
    await sourceFileSystem.execute(
      { action: "write", path: "new.txt", content: "new workspace", mode: "create" },
      { workspaceId: incomingWorkspace },
    );
    const importedFileSystem = await sourceFileSystem.exportArchive({ origins: [origin] });
    const operationWorkspaceIds = [previousWorkspace, incomingWorkspace];
    const previousOperations = await database.fileSystemOperations
      .where("workspaceId")
      .anyOf(operationWorkspaceIds)
      .toArray();
    await destinationFileSystem.importArchive(importedFileSystem);

    const changedSettings = SettingsSnapshotSchema.parse({
      ...previousSettings,
      agent: {
        ...previousSettings.agent,
        resumeInterruptedRuns: !previousSettings.agent.resumeInterruptedRuns,
      },
    });
    currentSettings = changedSettings;
    await database.restoreSnapshots.put({
      id: "pending",
      createdAt: 101,
      phase: "applying",
      payload: {
        settings: previousSettings,
        backup: previousBackup,
        kind: "archive",
        archiveRollback: {
          pageAutomations: [{ id: "previous-rule" }],
          fileSystem: {
            archive: previousFileSystem,
            incomingWorkspaceIds: operationWorkspaceIds,
            operationWorkspaceIds,
            operations: previousOperations,
          },
          agentStorage: previousAgentStorage,
        },
      },
    });

    const recovery = createRestoreRecovery(database, store, {
      restoreArchiveSideEffects: (snapshot) =>
        restoreExtensionArchiveSideEffects(database, snapshot, {
          fileSystem: destinationFileSystem,
          runtimeState: {
            savePageAutomations: async (rules) => {
              restoredPageAutomations = rules;
            },
          },
          agentStorage,
        }),
    });
    await recovery.recoverOnStartup();

    expect(restoredPageAutomations).toEqual([{ id: "previous-rule" }]);
    await expect(store.getSnapshot()).resolves.toEqual(previousSettings);
    await expect(database.restoreSnapshots.get("pending")).resolves.toBeUndefined();
    await expect(
      destinationFileSystem.execute(
        { action: "read", path: "notes.txt" },
        { workspaceId: previousWorkspace },
      ),
    ).resolves.toMatchObject({ content: "before" });
    await expect(
      destinationFileSystem.execute(
        { action: "stat", path: "new.txt" },
        { workspaceId: incomingWorkspace },
      ),
    ).rejects.toMatchObject({ code: "file_not_found" });
    await expect(
      database.fileSystemOperations.where("workspaceId").equals(previousWorkspace).toArray(),
    ).resolves.toContainEqual(
      expect.objectContaining({ operationId: "archive-restore-previous-write" }),
    );
    await expect(
      agentStorage.execute({ action: "get", provider: "server", path: "remote/a.txt" }),
    ).resolves.toMatchObject({ file: { content: "before" } });
    await expect(
      agentStorage.execute({ action: "get", provider: "server", path: "remote/new.txt" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("attempts remote and automation rollback even when FileSystem rollback fails", async () => {
    const database = openDatabase();
    const savePageAutomations = vi.fn(async () => undefined);
    const rollbackImport = vi.fn(async () => undefined);
    const fileSystem = {
      importArchive: vi.fn(async () => {
        throw new Error("simulated FileSystem rollback failure");
      }),
    } as unknown as FileSystemService;

    await expect(
      restoreExtensionArchiveSideEffects(
        database,
        {
          fileSystem: {
            archive: { catalog: { entries: [] } },
            incomingWorkspaceIds: [],
            operationWorkspaceIds: [],
            operations: [],
          },
          pageAutomations: [],
          agentStorage: { version: 1, expectedBefore: [], targets: [], previousRemoteFiles: [] },
        },
        {
          fileSystem,
          runtimeState: { savePageAutomations },
          agentStorage: { rollbackImport } as unknown as AgentStorageService,
        },
      ),
    ).rejects.toThrow("simulated FileSystem rollback failure");

    expect(savePageAutomations).toHaveBeenCalledWith([]);
    expect(rollbackImport).toHaveBeenCalledWith({
      version: 1,
      expectedBefore: [],
      targets: [],
      previousRemoteFiles: [],
    });
  });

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
