import "fake-indexeddb/auto";
import { estimateTextTokens } from "@web-assist/agent-core";
import { createId } from "@web-assist/contracts";
import Dexie from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FileSystemVersionRecord, WebAssistDatabase } from "../../platform/storage/database";
import { ConversationLeaseRepository } from "../../platform/storage/repositories";
import { ConversationLeaseCoordinator } from "../supervisor/conversation-lease";
import { FileSystemService } from "./file-system";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function create() {
  const database = new WebAssistDatabase(`file-system-${crypto.randomUUID()}`);
  databases.push(database);
  return new FileSystemService(database, {
    makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
  });
}

function storedVersion(
  workspaceId: string,
  versionId: string,
  bytes: number,
): FileSystemVersionRecord {
  return {
    workspaceId,
    versionId,
    fileId: `file-${versionId}`,
    fileRef: `ref-${versionId}`,
    path: "stored.bin",
    contentType: "application/octet-stream",
    encoding: "binary",
    bytes,
    contentHash: "0".repeat(64),
    revision: `revision-${versionId}`,
    createdAt: 1,
    chunks: [],
  };
}

describe("FileSystemService", () => {
  it("never rotates cached lease authority inside a transaction that can roll back", async () => {
    const database = new WebAssistDatabase(`file-lease-rollback-${crypto.randomUUID()}`);
    databases.push(database);
    let now = 0;
    const repository = new ConversationLeaseRepository(database, () => now);
    const coordinator = new ConversationLeaseCoordinator(repository, {
      owner: "writer",
      ttlMs: 1_000,
    });
    const conversationId = createId("conversation");
    await coordinator.acquire(conversationId, "running");
    const authority = coordinator.authority(conversationId);
    const recover = vi.fn(() => coordinator.recover(conversationId, "running"));
    const original = database.fileSystemEntries.put.bind(database.fileSystemEntries);
    const put = vi.spyOn(database.fileSystemEntries, "put").mockImplementation((...args) =>
      original(...args).then((result) => {
        now = 2_000;
        return result;
      }),
    );
    try {
      await expect(
        new FileSystemService(database).execute(
          { action: "write", path: "rollback.txt", content: "staged" },
          {
            workspaceId: "rollback",
            operationId: "rollback-op",
            verifyLease: recover,
            verifyWriteLease: () => coordinator.verify(conversationId),
          },
        ),
      ).rejects.toMatchObject({ code: "file_scope_denied" });
      expect(recover).toHaveBeenCalledTimes(2);
      expect(coordinator.authority(conversationId)).toEqual(authority);
      expect((await database.conversationLeases.get(conversationId))?.token).toBe(authority?.token);
      expect(await database.fileSystemOperations.count()).toBe(0);
      expect(await database.fileSystemEntries.count()).toBe(0);
      expect(await coordinator.recover(conversationId)).toBe(true);
      expect(await coordinator.verify(conversationId)).toBe(true);
    } finally {
      put.mockRestore();
      await coordinator.release(conversationId);
    }
  });
  it("rolls back file bytes and receipt if the lease becomes invalid while staging", async () => {
    const database = new WebAssistDatabase(`file-lease-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    let valid = true;
    const original = database.fileSystemEntries.put.bind(database.fileSystemEntries);
    const put = vi.spyOn(database.fileSystemEntries, "put").mockImplementation((...args) =>
      original(...args).then((result) => {
        valid = false;
        return result;
      }),
    );
    await expect(
      filesystem.execute(
        { action: "write", path: "late.txt", content: "no stale commit" },
        { workspaceId: "lease-workspace", operationId: "lease-op", verifyLease: async () => valid },
      ),
    ).rejects.toMatchObject({ code: "file_scope_denied" });
    put.mockRestore();
    expect(await database.fileSystemEntries.count()).toBe(0);
    expect(await database.fileSystemVersions.count()).toBe(0);
    expect(await database.fileSystemChunks.count()).toBe(0);
    expect(await database.fileSystemOperations.count()).toBe(0);
  });
  it("checks the durable lease in the same transaction as the file commit", async () => {
    const database = new WebAssistDatabase(`file-durable-lease-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database),
      repository = new ConversationLeaseRepository(database);
    const conversationId = createId("conversation");
    const acquired = await repository.acquire(conversationId, "first", "running", 60_000);
    if (!acquired.acquired) throw Error("lease not acquired");
    const authority = { owner: acquired.lease.owner, token: acquired.lease.token };
    let checks = 0,
      sawCommitTransaction = false;
    const verifyLease = async () => {
      if (Dexie.currentTransaction) sawCommitTransaction = true;
      const valid = await repository.verify(conversationId, authority);
      if (++checks === 2) {
        await repository.release(conversationId, authority);
        await repository.acquire(conversationId, "replacement", "running", 60_000);
      }
      return valid;
    };
    await expect(
      filesystem.execute(
        { action: "write", path: "fenced.txt", content: "old owner" },
        { workspaceId: "durable-workspace", operationId: "durable-op", verifyLease },
      ),
    ).rejects.toMatchObject({ code: "file_scope_denied" });
    expect(sawCommitTransaction).toBe(true);
    expect(await database.fileSystemEntries.count()).toBe(0);
    expect(await database.fileSystemOperations.count()).toBe(0);
    // A valid repository callback also commits successfully, without a nested
    // transaction scope or premature-commit error.
    const lease = await database.conversationLeases.get(conversationId);
    if (!lease) throw Error("replacement missing");
    await filesystem.execute(
      { action: "write", path: "valid.txt", content: "new owner" },
      {
        workspaceId: "durable-workspace",
        verifyLease: () =>
          repository.verify(conversationId, { owner: lease.owner, token: lease.token }),
      },
    );
    expect(await database.fileSystemEntries.count()).toBe(1);
  });
  it("commits file bytes and its operation receipt atomically", async () => {
    const database = new WebAssistDatabase(`file-atomic-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    const context = { workspaceId: "atomic-workspace", operationId: "atomic-op" };
    const put = vi
      .spyOn(database.fileSystemOperations, "put")
      .mockRejectedValueOnce(Error("receipt write failed"));
    await expect(
      filesystem.execute({ action: "write", path: "atomic.txt", content: "original" }, context),
    ).rejects.toThrow("receipt write failed");
    expect(await database.fileSystemEntries.count()).toBe(0);
    expect(await database.fileSystemVersions.count()).toBe(0);
    expect(await database.fileSystemChunks.count()).toBe(0);
    put.mockRestore();
    await filesystem.execute({ action: "write", path: "atomic.txt", content: "original" }, context);
    expect(await database.fileSystemEntries.count()).toBe(1);
    expect(await database.fileSystemOperations.count()).toBe(1);
    expect((await database.fileSystemOperations.toArray())[0]?.fingerprint).toMatch(
      /^sha256:[a-f0-9]{64}$/u,
    );
  });

  it("rejects a concurrent stale revision at commit instead of overwriting the winning write", async () => {
    const database = new WebAssistDatabase(`file-cas-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    const context = { workspaceId: "cas-workspace" };
    const initial = (await filesystem.execute(
      { action: "write", path: "value.txt", content: "base" },
      context,
    )) as { file: { revision: string } };
    const results = await Promise.allSettled(
      ["one", "two"].map((content) =>
        filesystem.execute(
          {
            action: "write",
            path: "value.txt",
            mode: "replace",
            expectedRevision: initial.file.revision,
            content,
          },
          context,
        ),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "file_conflict" },
    });
    expect(await database.fileSystemVersions.count()).toBe(2);
  });

  it("reconciles only the exact recorded task and call without replaying a write", async () => {
    const database = new WebAssistDatabase(`file-reconcile-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    const input = { action: "write" as const, path: "result.txt", content: "evidence" };
    const context = {
      workspaceId: "reconcile-workspace",
      operationId: "tool:call-one",
      provenance: { runId: "run-one", callId: "call-one", taskCycleId: "task-one" },
    };
    const result = await filesystem.execute(input, context);
    expect(await filesystem.reconcileOperation(input, context)).toMatchObject({ result });
    expect(
      await filesystem.reconcileOperation(input, {
        ...context,
        provenance: { ...context.provenance, taskCycleId: "task-two" },
      }),
    ).toBeUndefined();
    await expect(
      filesystem.reconcileOperation({ ...input, content: "changed" }, context),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(await database.fileSystemVersions.count()).toBe(1);
  });

  it("rolls back the entire commit when cancellation happens after bytes were staged", async () => {
    const database = new WebAssistDatabase(`file-cancel-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    const controller = new AbortController();
    const original = database.fileSystemEntries.put.bind(database.fileSystemEntries);
    const put = vi.spyOn(database.fileSystemEntries, "put").mockImplementation((...args) =>
      original(...args).then((result) => {
        controller.abort();
        return result;
      }),
    );
    await expect(
      filesystem.execute(
        { action: "write", path: "cancelled.txt", content: "no late write" },
        { workspaceId: "cancel-workspace", operationId: "cancel-op", signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
    put.mockRestore();
    expect(await database.fileSystemEntries.count()).toBe(0);
    expect(await database.fileSystemVersions.count()).toBe(0);
    expect(await database.fileSystemChunks.count()).toBe(0);
    expect(await database.fileSystemOperations.count()).toBe(0);
  });

  it("returns hashed complete raw bytes and rejects corrupted file chunks", async () => {
    const database = new WebAssistDatabase(`file-original-${crypto.randomUUID()}`);
    databases.push(database);
    const filesystem = new FileSystemService(database);
    const context = { workspaceId: "origin:https://files.test:conversation:conv-test" };
    const saved = (await filesystem.execute(
      {
        action: "write",
        path: "image.png",
        content: new Uint8Array([0, 255, 1, 42]),
        contentType: "image/png",
        mode: "create",
      },
      context,
    )) as { file: { fileRef: string } };
    const original = await filesystem.readOriginal({ fileRef: saved.file.fileRef }, context);
    expect([...original.bytes]).toEqual([0, 255, 1, 42]);
    expect(original.file.contentType).toBe("image/png");
    const chunk = await database.fileSystemChunks.toCollection().first();
    if (!chunk) throw new Error("missing chunk");
    await database.fileSystemChunks.put({
      ...chunk,
      bytes: new Uint8Array([0, 255, 2, 42]).buffer,
    });
    await expect(
      filesystem.readOriginal({ fileRef: saved.file.fileRef }, context),
    ).rejects.toMatchObject({ code: "content_hash_mismatch" });
  });
  it("infers JSONL MIME and rejects invalid UTF8/JSON before writing", async () => {
    const filesystem = create();
    const context = { workspaceId: "origin:https://files.test:conversation:conv-json" };
    const saved = (await filesystem.execute(
      { action: "write", path: "data.jsonl", content: '{"a":1}\n{"a":2}\n', mode: "create" },
      context,
    )) as { file: { contentType: string } };
    expect(saved.file.contentType).toBe("application/x-ndjson");
    await expect(
      filesystem.execute(
        { action: "write", path: "bad.json", content: "{broken", mode: "create" },
        context,
      ),
    ).rejects.toMatchObject({ code: "file_content_invalid" });
    await expect(
      filesystem.execute(
        { action: "write", path: "bad.json", content: new Uint8Array([255]), mode: "create" },
        context,
      ),
    ).rejects.toMatchObject({ code: "file_content_invalid" });
  });

  it("按站点导出并恢复 v5 FileSystem catalog 与二进制正文", async () => {
    const sourceDatabase = new WebAssistDatabase(`file-system-source-${crypto.randomUUID()}`);
    const targetDatabase = new WebAssistDatabase(`file-system-target-${crypto.randomUUID()}`);
    databases.push(sourceDatabase, targetDatabase);
    const source = new FileSystemService(sourceDatabase, {
      makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
    });
    const target = new FileSystemService(targetDatabase, {
      makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
    });
    const workspace = "origin:https://archive.example:conversation:conversation-1";
    await source.execute(
      {
        action: "write",
        path: "notes.md",
        content: "归档正文",
        mode: "create",
      },
      { workspaceId: workspace },
    );
    await source.execute(
      {
        action: "write",
        path: "image.bin",
        content: new Uint8Array([0, 1, 2, 255]),
        contentType: "application/octet-stream",
        mode: "create",
      },
      { workspaceId: workspace },
    );
    expect(await source.archiveOrigins()).toEqual(["https://archive.example"]);
    const exportTransaction = vi.spyOn(sourceDatabase, "transaction");
    const archive = await source.exportArchive({ origins: ["https://archive.example"] });
    expect(exportTransaction).toHaveBeenCalledTimes(1);
    expect(archive.catalog.workspaceId).toBe("*");
    expect(archive.catalog.entries).toHaveLength(2);
    expect(archive.contents).toHaveLength(2);

    await target.importArchive(archive);
    await expect(
      target.execute({ action: "read", path: "notes.md" }, { workspaceId: workspace }),
    ).resolves.toMatchObject({ content: "归档正文", complete: true });
    await expect(
      target.execute({ action: "read", path: "image.bin" }, { workspaceId: workspace }),
    ).resolves.toMatchObject({ content: null, file: { bytes: 4 } });
  });

  it("分支复制会校验 chunk 和完整文件哈希，并在失败时保持目标工作区为空", async () => {
    const database = new WebAssistDatabase(`file-system-fork-hash-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database, {
      makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
    });
    const sourceWorkspaceId = "origin:https://fork.example:conversation:source";
    const targetWorkspaceId = "origin:https://fork.example:conversation:target";
    const written = (await service.execute(
      { action: "write", path: "notes.txt", content: "verified branch content" },
      { workspaceId: sourceWorkspaceId },
    )) as { file: { fileRef: string } };
    const sourceVersion = await database.fileSystemVersions
      .where("[workspaceId+fileRef]")
      .equals([sourceWorkspaceId, written.file.fileRef])
      .first();
    const sourceChunk = await database.fileSystemChunks
      .where("workspaceId")
      .equals(sourceWorkspaceId)
      .first();
    if (!sourceVersion || !sourceChunk) throw new Error("source FileSystem fixture is missing");

    const corrupted = new Uint8Array(sourceChunk.bytes.slice(0));
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    await database.fileSystemChunks.put({ ...sourceChunk, bytes: corrupted.buffer });

    await expect(
      service.copyReferencedFiles(sourceWorkspaceId, targetWorkspaceId, [written.file.fileRef]),
    ).rejects.toMatchObject({ code: "storage_unavailable" });
    await expect(
      database.fileSystemVersions.where("workspaceId").equals(targetWorkspaceId).count(),
    ).resolves.toBe(0);
    await expect(
      database.fileSystemChunks.where("workspaceId").equals(targetWorkspaceId).count(),
    ).resolves.toBe(0);
  });

  it("分支复制在 chunk hash 有效但完整内容 hash 无效时仍拒绝损坏版本", async () => {
    const database = new WebAssistDatabase(`file-system-fork-content-hash-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database, {
      makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
    });
    const sourceWorkspaceId = "origin:https://fork.example:conversation:source";
    const targetWorkspaceId = "origin:https://fork.example:conversation:target";
    const written = (await service.execute(
      { action: "write", path: "notes.txt", content: "verified branch content" },
      { workspaceId: sourceWorkspaceId },
    )) as { file: { fileRef: string } };
    const sourceVersion = await database.fileSystemVersions
      .where("[workspaceId+fileRef]")
      .equals([sourceWorkspaceId, written.file.fileRef])
      .first();
    if (!sourceVersion) throw new Error("source FileSystem version is missing");
    await database.fileSystemVersions.put({ ...sourceVersion, contentHash: "f".repeat(64) });

    await expect(
      service.copyReferencedFiles(sourceWorkspaceId, targetWorkspaceId, [written.file.fileRef]),
    ).rejects.toMatchObject({ code: "storage_unavailable" });
    await expect(
      database.fileSystemVersions.where("workspaceId").equals(targetWorkspaceId).count(),
    ).resolves.toBe(0);
  });

  it("在写入事务内限制工作区和来源总配额", async () => {
    const database = new WebAssistDatabase(`file-system-quota-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const mib = 1024 * 1024;
    const origin = "https://quota.example";
    await database.fileSystemVersions.bulkPut([
      storedVersion(`origin:${origin}:conversation:one`, "origin-one", 64 * mib),
      storedVersion(`origin:${origin}:conversation:two`, "origin-two", 64 * mib),
    ]);

    await expect(
      service.execute(
        { action: "write", path: "new.bin", content: new Uint8Array([1]), mode: "create" },
        { workspaceId: `origin:${origin}:conversation:three` },
      ),
    ).rejects.toMatchObject({ code: "storage_quota_exceeded" });

    const workspace = `origin:${origin}:conversation:one`;
    await expect(
      service.execute(
        { action: "write", path: "new.bin", content: new Uint8Array([1]), mode: "create" },
        { workspaceId: workspace },
      ),
    ).rejects.toMatchObject({ code: "storage_quota_exceeded" });
  });

  it("remove 保留文件版本因此不回收配额，clearWorkspace 才释放", async () => {
    const database = new WebAssistDatabase(`file-system-remove-quota-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const mib = 1024 * 1024;
    const origin = "https://remove-quota.example";
    const workspace = `origin:${origin}:conversation:one`;
    // Seed two 30MiB versions directly: the per-file cap is 30MiB, so ordinary writes cannot
    // build this much usage, and 2 x 30MiB sits just under the 64MiB workspace quota.
    await database.fileSystemVersions.bulkPut([
      storedVersion(workspace, "seed-one", 30 * mib),
      { ...storedVersion(workspace, "seed-two", 30 * mib), path: "second.bin" },
    ]);
    await database.fileSystemEntries.bulkPut([
      {
        workspaceId: workspace,
        path: "first.bin",
        fileId: "file-seed-one",
        currentVersionId: "seed-one",
        currentFileRef: "ref-seed-one",
        updatedAt: 1,
      },
      {
        workspaceId: workspace,
        path: "second.bin",
        fileId: "file-seed-two",
        currentVersionId: "seed-two",
        currentFileRef: "ref-seed-two",
        updatedAt: 1,
      },
    ]);

    // ~4MiB of headroom left, so a 5MiB write is refused before the delete.
    const tooBig = new Uint8Array(5 * mib);
    await expect(
      service.execute(
        { action: "write", path: "third.bin", content: tooBig, mode: "create" },
        { workspaceId: workspace },
      ),
    ).rejects.toMatchObject({ code: "storage_quota_exceeded" });

    await service.execute(
      { action: "remove", path: "first.bin", expectedRevision: "revision-seed-one" },
      { workspaceId: workspace },
    );

    // remove 只给 entry 打 deletedAt，版本与字节仍保留（删除后 stat 仍能按 fileRef 读到），
    // 所以配额不会被回收，同样的写入仍然超限。这是有意为之：quota 统计的是 versions 表。
    await expect(
      service.execute(
        { action: "write", path: "third.bin", content: tooBig, mode: "create" },
        { workspaceId: workspace },
      ),
    ).rejects.toMatchObject({ code: "storage_quota_exceeded" });

    // 只有 clearWorkspace 会连同 entries/versions/chunks 一起删除并释放配额。
    await service.clearWorkspace({ workspaceId: workspace });
    await expect(
      service.execute(
        { action: "write", path: "third.bin", content: tooBig, mode: "create" },
        { workspaceId: workspace },
      ),
    ).resolves.toMatchObject({ file: { bytes: 5 * mib } });
  });

  it("拒绝超过工作区或来源配额的 FileSystem Archive 恢复", async () => {
    const sourceDatabase = new WebAssistDatabase(`file-system-quota-source-${crypto.randomUUID()}`);
    const targetDatabase = new WebAssistDatabase(`file-system-quota-target-${crypto.randomUUID()}`);
    databases.push(sourceDatabase, targetDatabase);
    const source = new FileSystemService(sourceDatabase);
    const target = new FileSystemService(targetDatabase);
    const workspaceId = "origin:https://archive.example:conversation:source";
    await source.execute(
      { action: "write", path: "notes.txt", content: "x", mode: "create" },
      { workspaceId },
    );
    const archive = await source.exportArchive({ origins: ["https://archive.example"] });
    const mib = 1024 * 1024;

    const oversizedWorkspace = structuredClone(archive);
    const version = oversizedWorkspace.catalog.versions[0];
    if (!version) throw new Error("archive version is missing");
    version.bytes = 64 * mib + 1;
    await expect(target.importArchive(oversizedWorkspace)).rejects.toMatchObject({
      code: "storage_quota_exceeded",
    });

    const oversizedOrigin = structuredClone(archive);
    const baseEntry = oversizedOrigin.catalog.entries[0];
    const baseVersion = oversizedOrigin.catalog.versions[0];
    if (!baseEntry || !baseVersion) throw new Error("archive records are missing");
    for (const suffix of ["two", "three"]) {
      const nextWorkspace = `origin:https://archive.example:conversation:${suffix}`;
      const nextVersionId = `version-${suffix}`;
      const nextFileRef = `ref-${suffix}`;
      oversizedOrigin.catalog.entries.push({
        ...structuredClone(baseEntry),
        workspaceId: nextWorkspace,
        fileId: `file-${suffix}`,
        currentVersionId: nextVersionId,
        currentFileRef: nextFileRef,
      });
      oversizedOrigin.catalog.versions.push({
        ...structuredClone(baseVersion),
        workspaceId: nextWorkspace,
        versionId: nextVersionId,
        fileId: `file-${suffix}`,
        fileRef: nextFileRef,
        bytes: 64 * mib,
      });
    }
    await expect(target.importArchive(oversizedOrigin)).rejects.toMatchObject({
      code: "storage_quota_exceeded",
    });

    const nearQuotaTarget = new WebAssistDatabase(
      `file-system-quota-existing-${crypto.randomUUID()}`,
    );
    databases.push(nearQuotaTarget);
    await nearQuotaTarget.fileSystemVersions.bulkPut([
      storedVersion(
        "origin:https://archive.example:conversation:existing-one",
        "existing-one",
        64 * mib,
      ),
      storedVersion(
        "origin:https://archive.example:conversation:existing-two",
        "existing-two",
        64 * mib,
      ),
    ]);
    await expect(
      new FileSystemService(nearQuotaTarget).importArchive(archive),
    ).rejects.toMatchObject({
      code: "storage_quota_exceeded",
    });
    await expect(nearQuotaTarget.fileSystemEntries.count()).resolves.toBe(0);
  });

  it("支持创建、范围读取、追加、精确编辑和删除墓碑", async () => {
    const service = create();
    const context = { workspaceId: "workspace-a" };
    const created = (await service.execute(
      { action: "write", path: "notes/progress.md", content: "alpha\nbeta\ngamma", mode: "create" },
      context,
    )) as { file: { fileRef: string; revision: string } };
    expect(created.file.revision).toEqual(expect.any(String));

    const firstPage = (await service.execute(
      { action: "read", fileRef: created.file.fileRef, maxChars: 6 },
      context,
    )) as { content: string; complete: boolean; nextCursor: string | null };
    expect(firstPage.content).toBe("alpha\n");
    expect(firstPage.complete).toBe(false);
    const secondPage = (await service.execute(
      {
        action: "read",
        fileRef: created.file.fileRef,
        ...(firstPage.nextCursor === null ? {} : { cursor: firstPage.nextCursor }),
      },
      context,
    )) as { content: string; complete: boolean };
    expect(secondPage.content).toBe("beta\ngamma");
    expect(secondPage.complete).toBe(true);

    const appended = (await service.execute(
      {
        action: "append",
        path: "notes/progress.md",
        content: "\ndone",
        expectedRevision: created.file.revision,
      },
      context,
    )) as { file: { revision: string } };
    const edited = (await service.execute(
      {
        action: "edit",
        path: "notes/progress.md",
        edits: [{ find: "beta", replacement: "BETA" }],
        expectedRevision: appended.file.revision,
      },
      context,
    )) as { file: { fileRef: string; revision: string } };
    expect(edited.file.revision).not.toBe(appended.file.revision);
    const aliased = (await service.execute(
      {
        action: "edit",
        path: "notes/progress.md",
        edits: [{ oldText: "BETA", newText: "Beta" }],
        expectedRevision: edited.file.revision,
      },
      context,
    )) as { file: { fileRef: string; revision: string } };
    expect(aliased.file.revision).not.toBe(edited.file.revision);
    await expect(
      service.execute(
        {
          action: "append",
          path: "notes/progress.md",
          content: "!",
          expectedRevision: appended.file.revision,
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "file_conflict" });

    await expect(
      service.execute(
        { action: "remove", path: "notes/progress.md", expectedRevision: aliased.file.revision },
        context,
      ),
    ).resolves.toMatchObject({ deleted: true });
    await expect(
      service.execute({ action: "stat", path: "notes/progress.md" }, context),
    ).rejects.toMatchObject({
      code: "file_not_found",
    });
    await expect(
      service.execute({ action: "stat", fileRef: aliased.file.fileRef }, context),
    ).resolves.toMatchObject({
      file: { revision: aliased.file.revision },
    });
  });

  it("bounds read pages by maxOutputTokens without splitting or skipping text", async () => {
    const service = create();
    const context = { workspaceId: "workspace-read-token-budget" };
    const content = `${"中".repeat(80)}${"abc🙂".repeat(30)}`;
    const created = (await service.execute(
      { action: "write", path: "notes/budget.txt", content },
      context,
    )) as { file: { fileRef: string } };

    const pages: string[] = [];
    let cursor: string | undefined;
    for (let index = 0; index < 20; index += 1) {
      const page = (await service.execute(
        {
          action: "read",
          fileRef: created.file.fileRef,
          maxOutputTokens: 32,
          maxBytes: 64,
          ...(cursor === undefined ? {} : { cursor }),
        },
        context,
      )) as { content: string; complete: boolean; nextCursor: string | null };
      expect(estimateTextTokens(page.content)).toBeLessThanOrEqual(32);
      expect(new TextEncoder().encode(page.content).byteLength).toBeLessThanOrEqual(64);
      pages.push(page.content);
      if (page.complete) break;
      if (!page.nextCursor) throw new Error("Incomplete read page did not provide a cursor");
      cursor = page.nextCursor;
    }

    expect(pages.join("")).toBe(content);
  });

  it("accepts a bare nextCursor read continuation without path or fileRef", async () => {
    const service = create();
    const context = { workspaceId: "workspace-read-cursor-only" };
    const content = `${"中".repeat(80)}${"abc🙂".repeat(30)}`;
    const created = (await service.execute(
      { action: "write", path: "notes/cursor-only.txt", content },
      context,
    )) as { file: { fileRef: string } };

    const pages: string[] = [];
    let cursor: string | undefined;
    for (let index = 0; index < 20; index += 1) {
      // 续读只传 nextCursor：游标自含 fileRef/revision，不再要求同时给 path/fileRef。
      const page = (await service.execute(
        {
          action: "read",
          ...(cursor === undefined ? { fileRef: created.file.fileRef } : { cursor }),
          maxOutputTokens: 32,
          maxBytes: 64,
        },
        context,
      )) as { content: string; complete: boolean; nextCursor: string | null };
      pages.push(page.content);
      if (page.complete) break;
      if (!page.nextCursor) throw new Error("Incomplete read page did not provide a cursor");
      cursor = page.nextCursor;
    }

    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join("")).toBe(content);

    await expect(
      service.execute({ action: "read", cursor: "not-a-cursor" }, context),
    ).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("按行读取时不把末尾换行计入下一行", async () => {
    const service = create();
    const context = { workspaceId: "workspace-line-range" };
    const created = (await service.execute(
      { action: "write", path: "report.txt", content: "alpha\nbeta\n" },
      context,
    )) as { file: { fileRef: string } };

    await expect(
      service.execute(
        { action: "read", fileRef: created.file.fileRef, range: { startLine: 2 } },
        context,
      ),
    ).resolves.toMatchObject({
      content: "beta\n",
      range: { startLine: 2, endLine: 2 },
    });
  });

  it("搜索返回每个命中、UTF-16 偏移并支持分页与 Unicode 大小写折叠", async () => {
    const service = create();
    const context = { workspaceId: "workspace-search-parity" };
    const created = (await service.execute(
      { action: "write", path: "notes/search.txt", content: "TeSt test\nİstanbul" },
      context,
    )) as { file: { fileRef: string } };
    const firstPage = (await service.execute(
      { action: "search", path: "notes", query: "test", limit: 1 },
      context,
    )) as {
      matches: Array<{ offset: number; line: number; preview: string }>;
      complete: boolean;
      nextCursor: string | null;
    };

    expect(firstPage).toMatchObject({
      complete: false,
      matches: [{ offset: 0, line: 1, preview: "TeSt test\nİstanbul" }],
    });
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    const secondPage = (await service.execute(
      {
        action: "search",
        path: "notes",
        query: "test",
        limit: 1,
        ...(firstPage.nextCursor ? { cursor: firstPage.nextCursor } : {}),
      },
      context,
    )) as { matches: Array<{ offset: number; line: number }>; complete: boolean };
    expect(secondPage).toEqual({
      matches: [
        {
          path: "notes/search.txt",
          fileRef: expect.any(String),
          revision: expect.any(String),
          offset: 5,
          line: 1,
          preview: "TeSt test\nİstanbul",
        },
      ],
      complete: true,
      query: "test",
      ok: true,
      scannedBytes: expect.any(Number),
      nextCursor: null,
    });

    const unicode = (await service.execute(
      { action: "search", fileRef: created.file.fileRef, query: "i\u0307" },
      context,
    )) as { matches: Array<{ offset: number; line: number }> };
    expect(unicode.matches).toMatchObject([{ offset: 10, line: 2 }]);
  });

  it("按 maxOutputTokens 裁剪搜索页并从第一个遗漏命中继续", async () => {
    const service = create();
    const context = { workspaceId: "workspace-search-token-budget" };
    const content = Array.from({ length: 80 }, (_, index) => `item-${index} needle context`).join(
      "\n",
    );
    await service.execute({ action: "write", path: "many.txt", content }, context);

    const offsets: number[] = [];
    const expectedOffsets: number[] = [];
    let expectedOffset = 0;
    while (expectedOffset < content.length) {
      const found = content.indexOf("needle", expectedOffset);
      if (found < 0) break;
      expectedOffsets.push(found);
      expectedOffset = found + "needle".length;
    }
    let cursor: string | undefined;
    let complete = false;
    for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
      const page = (await service.execute(
        {
          action: "search",
          path: "many.txt",
          query: "needle",
          limit: 100,
          maxBytes: 1024 * 1024,
          maxOutputTokens: 512,
          ...(cursor === undefined ? {} : { cursor }),
        },
        context,
      )) as {
        matches: Array<{ offset: number }>;
        complete: boolean;
        nextCursor: string | null;
      };
      expect(estimateTextTokens(JSON.stringify(page))).toBeLessThanOrEqual(512);
      offsets.push(...page.matches.map((match) => match.offset));
      if (page.complete) {
        complete = true;
        break;
      }
      if (!page.nextCursor) throw new Error("Incomplete search page did not provide a cursor");
      cursor = page.nextCursor;
    }

    expect(complete).toBe(true);
    expect(offsets).toEqual(expectedOffsets);
    await expect(
      service.execute(
        { action: "search", path: "many.txt", query: "needle", maxOutputTokens: 1 },
        context,
      ),
    ).rejects.toMatchObject({ code: "search_output_budget_too_small" });
  });

  it("拒绝在单个搜索命中也无法放进 token 预算时返回空游标页", async () => {
    const service = create();
    const context = { workspaceId: "workspace-search-single-match-budget" };
    const path = `${"a".repeat(900)}.txt`;
    await service.execute({ action: "write", path, content: "needle" }, context);

    await expect(
      service.execute(
        { action: "search", path: "", query: "needle", maxOutputTokens: 100 },
        context,
      ),
    ).rejects.toMatchObject({ code: "search_output_budget_too_small" });
  });

  it("可按不可变 fileRef 搜索历史版本并拒绝过期搜索游标", async () => {
    const service = create();
    const context = { workspaceId: "workspace-search-history" };
    const original = (await service.execute(
      { action: "write", path: "history.txt", content: "old needle" },
      context,
    )) as { file: { fileRef: string; revision: string } };
    await service.execute(
      {
        action: "write",
        path: "history.txt",
        content: "new value",
        mode: "replace",
        expectedRevision: original.file.revision,
      },
      context,
    );
    const historical = (await service.execute(
      { action: "search", fileRef: original.file.fileRef, query: "old" },
      context,
    )) as { matches: Array<{ fileRef: string; offset: number }> };
    expect(historical.matches).toMatchObject([{ fileRef: original.file.fileRef, offset: 0 }]);

    const pending = (await service.execute(
      { action: "write", path: "large.txt", content: "x".repeat(200) },
      context,
    )) as { file: { revision: string } };
    const page = (await service.execute(
      { action: "search", path: "large.txt", query: "needle", maxBytes: 20 },
      context,
    )) as { complete: boolean; nextCursor: string | null };
    expect(page.complete).toBe(false);
    expect(page.nextCursor).toEqual(expect.any(String));

    await service.execute(
      {
        action: "write",
        path: "large.txt",
        content: "changed",
        mode: "replace",
        expectedRevision: pending.file.revision,
      },
      context,
    );
    await expect(
      service.execute(
        {
          action: "search",
          path: "large.txt",
          query: "needle",
          maxBytes: 20,
          ...(page.nextCursor ? { cursor: page.nextCursor } : {}),
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "cursor_stale" });
  });

  it("隔离 workspace 和授权 fileRef，并检测 operationId 输入冲突", async () => {
    const service = create();
    const first = { workspaceId: "workspace-a", operationId: "op-1" };
    const created = (await service.execute(
      { action: "write", path: "a.txt", content: "one" },
      first,
    )) as { file: { fileRef: string } };
    await expect(
      service.execute({ action: "write", path: "a.txt", content: "different" }, first),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(
      service.execute(
        { action: "read", fileRef: created.file.fileRef },
        { workspaceId: "workspace-b" },
      ),
    ).rejects.toMatchObject({
      code: "file_not_found",
    });
    await expect(
      service.execute(
        { action: "read", fileRef: created.file.fileRef },
        { workspaceId: "workspace-a", allowedFileRefs: ["other"] },
      ),
    ).rejects.toMatchObject({ code: "file_scope_denied" });
    await expect(
      service.execute(
        { action: "read", fileRef: created.file.fileRef },
        { workspaceId: "workspace-a", allowedFileRefs: [created.file.fileRef] },
      ),
    ).resolves.toMatchObject({ content: "one" });
  });

  it("list and search cannot reveal files outside an authorized fileRef set", async () => {
    const service = create();
    const visible = (await service.execute(
      { action: "write", path: "visible.txt", content: "shared text" },
      { workspaceId: "workspace-a" },
    )) as { file: { fileRef: string } };
    await service.execute(
      { action: "write", path: "private/secret.txt", content: "secret needle" },
      { workspaceId: "workspace-a" },
    );
    const scoped = { workspaceId: "workspace-a", allowedFileRefs: [visible.file.fileRef] };

    const listed = (await service.execute(
      { action: "list", path: "", recursive: true },
      scoped,
    )) as {
      entries: Array<{ path: string; type: string }>;
      total: number;
    };
    expect(listed.entries.map(({ path, type }) => ({ path, type }))).toEqual([
      { path: "visible.txt", type: "file" },
    ]);
    expect(listed.total).toBe(1);
    await expect(
      service.execute({ action: "search", path: "", query: "secret" }, scoped),
    ).resolves.toMatchObject({ matches: [] });
  });

  it("用常量空间摘要绑定大二进制操作的 idempotency key", async () => {
    const service = create();
    const context = { workspaceId: "workspace-stream", operationId: "hook-write-1" };
    const bytes = new Uint8Array(256 * 1024).fill(7);
    const input = {
      action: "write" as const,
      path: "payload.bin",
      content: bytes,
      contentType: "application/octet-stream",
      mode: "create" as const,
    };

    const created = await service.execute(input, context);
    await expect(service.execute(input, context)).resolves.toEqual(created);
    await expect(
      service.execute({ ...input, content: new Uint8Array(256 * 1024).fill(8) }, context),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
  });

  it("仍能回放升级前保存的二进制 operation fingerprint", async () => {
    const database = new WebAssistDatabase(`file-system-legacy-operation-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const workspaceId = "workspace-legacy-stream";
    const operationId = "old-binary-write";
    const input = {
      action: "write" as const,
      path: "payload.bin",
      content: new Uint8Array([1, 2, 3]),
      contentType: "application/octet-stream",
      mode: "create" as const,
    };
    const previousResult = { file: { path: "payload.bin", revision: "existing" } };
    await database.fileSystemOperations.put({
      workspaceId,
      operationId,
      status: "completed",
      fingerprint: JSON.stringify({
        action: "write",
        content: { __bytes: [1, 2, 3] },
        contentType: "application/octet-stream",
        mode: "create",
        path: "payload.bin",
      }),
      result: previousResult,
      createdAt: 1,
    });

    await expect(service.execute(input, { workspaceId, operationId })).resolves.toEqual(
      previousResult,
    );
  });

  it("支持文本搜索分页和非法路径拒绝", async () => {
    const service = create();
    const context = { workspaceId: "workspace-search" };
    await service.execute({ action: "write", path: "src/a.ts", content: "needle one" }, context);
    await service.execute({ action: "write", path: "src/b.ts", content: "needle two" }, context);
    await expect(
      service.execute({ action: "write", path: "../escape", content: "x" }, context),
    ).rejects.toMatchObject({
      code: "file_path_invalid",
    });
    const result = (await service.execute(
      { action: "search", path: "src", query: "needle", limit: 1 },
      context,
    )) as {
      matches: Array<{ path: string }>;
      nextCursor: string | null;
    };
    expect(result.matches).toHaveLength(1);
    expect(result.nextCursor).toEqual(expect.any(String));
    const next = (await service.execute(
      {
        action: "search",
        path: "src",
        query: "needle",
        limit: 1,
        ...(result.nextCursor === null ? {} : { cursor: result.nextCursor }),
      },
      context,
    )) as {
      matches: Array<{ path: string }>;
    };
    expect(next.matches).toHaveLength(1);
    expect(next.matches[0]?.path).not.toBe(result.matches[0]?.path);
  });

  it("支持 edit replaceAll 批量替换、明确提示多处匹配原因，并支持 sourceRef.ref 追加合并", async () => {
    const service = create();
    const context = { workspaceId: "workspace-edit-replace-all" };
    const created = (await service.execute(
      {
        action: "write",
        path: "merged.txt",
        content: '{"a":1} {"a":2} {"a":3}',
      },
      context,
    )) as { file: { revision: string; fileRef: string } };

    await expect(
      service.execute(
        {
          action: "edit",
          path: "merged.txt",
          edits: [{ find: "} {", replacement: "}\n{" }],
          expectedRevision: created.file.revision,
        },
        context,
      ),
    ).rejects.toMatchObject({
      code: "edit_ambiguous",
      message: expect.stringContaining("replaceAll: true"),
    });

    const edited = (await service.execute(
      {
        action: "edit",
        path: "merged.txt",
        edits: [{ find: "} {", replacement: "}\n{", replaceAll: true }],
        expectedRevision: created.file.revision,
      },
      context,
    )) as { file: { revision: string; fileRef: string } };

    const chunk = (await service.execute(
      {
        action: "write",
        path: "part2.txt",
        content: '\n{"a":4}',
      },
      context,
    )) as { file: { fileRef: string } };

    await service.execute(
      {
        action: "append",
        path: "merged.txt",
        expectedRevision: edited.file.revision,
        sourceRef: { kind: "file", ref: chunk.file.fileRef },
      },
      context,
    );

    const finalRead = (await service.execute({ action: "read", path: "merged.txt" }, context)) as {
      content: string;
    };
    expect(finalRead.content).toBe('{"a":1}\n{"a":2}\n{"a":3}\n{"a":4}');
  });

  it("JSONL 连续 append 自动补齐换行并回收中间历史版本避免配额膨胀", async () => {
    const service = create();
    const context = { workspaceId: "workspace-jsonl-append-gc" };
    let rev = (
      (await service.execute(
        { action: "write", path: "posts.jsonl", content: '{"id":1}' },
        context,
      )) as { file: { revision: string } }
    ).file.revision;

    for (let i = 2; i <= 8; i += 1) {
      rev = (
        (await service.execute(
          {
            action: "append",
            path: "posts.jsonl",
            content: JSON.stringify({ id: i }),
            expectedRevision: rev,
          },
          context,
        )) as { file: { revision: string } }
      ).file.revision;
    }

    const read = (await service.execute({ action: "read", path: "posts.jsonl" }, context)) as {
      content: string;
    };
    expect(read.content.split("\n")).toHaveLength(8);
    expect(JSON.parse(read.content.split("\n")[7] ?? "{}")).toEqual({ id: 8 });

    const info = (await service.execute({ action: "info" }, context)) as {
      entries: number;
      versions: number;
    };
    expect(info.entries).toBe(1);
    expect(info.versions).toBeLessThanOrEqual(3);

    const stat = (await service.execute({ action: "stat", path: "posts.jsonl" }, context)) as {
      file: { lineCount?: number };
    };
    expect(stat.file.lineCount).toBe(8);

    const tail = (await service.execute(
      { action: "read", path: "posts.jsonl", range: { tailLines: 2 } },
      context,
    )) as { content: string; range: { startLine: number; endLine: number } };
    expect(tail.content.split("\n")).toEqual(['{"id":7}', '{"id":8}']);
    expect(tail.range.startLine).toBe(7);

    await service.execute({ action: "write", path: "tmp1.txt", content: "a" }, context);
    await service.execute({ action: "write", path: "tmp2.txt", content: "b" }, context);
    const batchRemoved = (await service.execute(
      { action: "remove", paths: ["tmp1.txt", "tmp2.txt", "missing.txt"] },
      context,
    )) as { deleted: string[]; missing: string[]; count: number };
    expect(batchRemoved).toEqual({
      deleted: ["tmp1.txt", "tmp2.txt"],
      missing: ["missing.txt"],
      count: 2,
    });
  });

  it("多 chunk 大文件支持按块范围读取首行与 tailLines，且 info 区分 activeBytes", async () => {
    const service = create();
    const context = { workspaceId: "workspace-multi-chunk-range" };
    // 构造超过 256 KiB（2 个 chunk）的 JSONL 文件
    const lines = Array.from({ length: 4000 }, (_, idx) =>
      JSON.stringify({ id: idx + 1, pad: "x".repeat(64) }),
    );
    await service.execute(
      { action: "write", path: "big.jsonl", content: `${lines.join("\n")}\n` },
      context,
    );
    await service.execute(
      { action: "write", path: "artifacts/tool-results/call_1.txt", content: "y".repeat(2048) },
      context,
    );

    const head = (await service.execute(
      { action: "read", path: "big.jsonl", range: { startLine: 1, endLine: 2 } },
      context,
    )) as { content: string; complete: boolean };
    expect(head.content.trim().split("\n")).toHaveLength(2);
    expect(JSON.parse(head.content.trim().split("\n")[0] ?? "{}").id).toBe(1);
    expect(head.complete).toBe(false);

    const tail = (await service.execute(
      { action: "read", path: "big.jsonl", range: { tailLines: 3 } },
      context,
    )) as { content: string; complete: boolean };
    const tailIds = tail.content
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).id);
    expect(tailIds).toEqual([3998, 3999, 4000]);
    expect(tail.complete).toBe(true);

    const info = (await service.execute({ action: "info" }, context)) as {
      usage: { workspaceBytes: number; activeBytes: number };
    };
    expect(info.usage.activeBytes).toBeLessThan(info.usage.workspaceBytes);
    expect(info.usage.workspaceBytes - info.usage.activeBytes).toBe(2048);
  });
});
