import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FileSystemVersionRecord, WebAssistDatabase } from "../../platform/storage/database";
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
});
