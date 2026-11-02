import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { type ArchiveManifest, ArchiveManifestSchema } from "../../src/http/archive-contracts.js";
import { ArchiveRepository } from "../../src/storage/archive-repository.js";
import { StoragePolicy } from "../../src/storage/storage-policy.js";
import { storagePaths } from "../../src/storage/tenant-storage.js";

function hash(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

async function putPart(
  repository: ArchiveRepository,
  data: string,
): Promise<{ bytes: number; chunks: Array<{ hash: string; bytes: number }> }> {
  const chunks: Array<{ hash: string; bytes: number }> = [];
  const maxChunkBytes = 512 * 1024;
  for (let offset = 0; offset < data.length; offset += maxChunkBytes) {
    const chunk = data.slice(offset, offset + maxChunkBytes);
    const bytes = Buffer.byteLength(chunk, "utf8");
    const chunkHash = hash(chunk);
    await repository.putChunk(chunkHash, chunk);
    chunks.push({ hash: chunkHash, bytes });
  }
  return { bytes: Buffer.byteLength(data, "utf8"), chunks };
}

async function putEncodedPart(
  repository: ArchiveRepository,
  value: Uint8Array,
): Promise<{ bytes: number; chunks: Array<{ hash: string; bytes: number }> }> {
  return putPart(
    repository,
    JSON.stringify({ encoding: "base64", data: Buffer.from(value).toString("base64") }),
  );
}

const DEVICE_ID = "device_0123456789abcdef0123456789abcdef";
const REVISION = "0123456789abcdef0123456789abcdef";
const SNAPSHOT_ONE = "snapshot_11111111111111111111111111111111";
const SNAPSHOT_TWO = "snapshot_22222222222222222222222222222222";
const SNAPSHOT_THREE = "snapshot_33333333333333333333333333333333";

function manifest(id: string, data: string, createdAt = 1): ArchiveManifest {
  const bytes = Buffer.byteLength(data, "utf8");
  const part = { bytes, chunks: [{ hash: hash(data), bytes }] };
  const history = {
    url: "https://example.test/archive",
    conversations: [{ id: "c1", title: "Archived conversation", createdAt, updatedAt: createdAt }],
  };
  return {
    app: "web-assist-archive",
    version: 5,
    id,
    createdAt,
    device: { id: DEVICE_ID, name: "Test device" },
    globals: part,
    sites: [
      {
        origin: "https://example.test",
        revision: REVISION,
        updatedAt: createdAt,
        data: part,
        counts: { conversations: 1, annotations: 0, attachments: 0, tasks: 0 },
        history,
      },
    ],
    coverage: { knownOrigins: ["https://example.test"], missingOrigins: [], limitations: [] },
  };
}

test("缺失或哈希不符的块不能提交快照", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-missing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = new ArchiveRepository(storagePaths(root, { username: "default" }, false));
  const data = "archive content";

  await assert.rejects(repository.putSnapshot(manifest(SNAPSHOT_ONE, data)), {
    code: "ARCHIVE_CHUNK_MISSING",
  });
  await assert.rejects(repository.putChunk(hash(data), `${data}!`), {
    code: "ARCHIVE_CHUNK_HASH_MISMATCH",
  });
  await repository.putChunk(hash(data), data);
  const wrongBytes = manifest(SNAPSHOT_TWO, data);
  const reference = wrongBytes.globals.chunks[0];
  if (!reference) throw new Error("测试清单必须包含归档块");
  wrongBytes.globals.bytes += 1;
  reference.bytes += 1;
  await assert.rejects(repository.putSnapshot(wrongBytes), {
    code: "ARCHIVE_MANIFEST_INVALID",
  });
});

test("ArchivePart 和快照限制按 UTF-8 字节校验，并在拒绝时保留原快照", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const repository = new ArchiveRepository(paths, undefined, {
    maxChunkBytes: 3,
    maxPartChunks: 2,
    maxPartBytes: 8,
    maxSnapshotChunks: 3,
    maxSnapshotBytes: 10,
    retentionCount: 10,
    maxTenantBytes: 10_000,
  });

  await assert.rejects(repository.putChunk(hash("😀"), "😀"), { code: "ARCHIVE_CHUNK_TOO_LARGE" });

  const firstData = "a";
  const secondData = "b";
  await repository.putChunk(hash(firstData), firstData);
  await repository.putChunk(hash(secondData), secondData);
  await repository.putSnapshot(manifest(SNAPSHOT_ONE, firstData));

  const tooManyChunks = {
    ...manifest(SNAPSHOT_TWO, firstData, 2),
    globals: {
      bytes: 3,
      chunks: [
        { hash: hash(firstData), bytes: 1 },
        { hash: hash(secondData), bytes: 1 },
        { hash: hash(firstData), bytes: 1 },
      ],
    },
  };
  await assert.rejects(repository.putSnapshot(tooManyChunks), { code: "ARCHIVE_LIMIT_EXCEEDED" });
  assert.equal((await repository.getSnapshot(SNAPSHOT_ONE))?.id, SNAPSHOT_ONE);

  const invalidUtf8Reference = {
    ...manifest(SNAPSHOT_TWO, firstData, 2),
    globals: { bytes: 1, chunks: [{ hash: hash("😀"), bytes: 1 }] },
  };
  await writeFile(path.join(paths.base, "backups", "chunks", hash("😀")), "😀", "utf8");
  await assert.rejects(repository.putSnapshot(invalidUtf8Reference), {
    code: "ARCHIVE_CHUNK_CORRUPT",
  });
  assert.equal((await repository.getSnapshot(SNAPSHOT_ONE))?.id, SNAPSHOT_ONE);
});

test("块按哈希去重，快照标识不可用不同内容覆盖", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-immutable-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const repository = new ArchiveRepository(paths);
  const data = "deduplicated content";
  const snapshot = manifest(SNAPSHOT_ONE, data);

  await repository.putChunk(hash(data), data);
  await repository.putChunk(hash(data), data);
  assert.deepEqual(await readdir(path.join(paths.base, "backups", "chunks")), [hash(data)]);
  await repository.putSnapshot(snapshot);
  await writeFile(path.join(paths.base, "backups", "chunks", hash(data)), "corrupt", "utf8");
  await assert.rejects(repository.putSnapshot(snapshot), {
    code: "ARCHIVE_CHUNK_CORRUPT",
  });
  const changed = "changed content";
  await repository.putChunk(hash(changed), changed);
  await assert.rejects(repository.putSnapshot(manifest(SNAPSHOT_ONE, changed)), {
    code: "ARCHIVE_SNAPSHOT_IMMUTABLE",
  });
});

test("并发上传在配额检查和写入之间串行化", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-quota-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const repository = new ArchiveRepository(
    paths,
    new StoragePolicy({ root: paths.base, quotaBytes: 3 }),
  );

  const results = await Promise.allSettled([
    repository.putChunk(hash("aa"), "aa"),
    repository.putChunk(hash("bb"), "bb"),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
});

test("Archive 硬上限计入未引用 chunk，并按实际替换字节增量维护", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-hard-limit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const limits = {
    maxChunkBytes: 16,
    maxPartChunks: 4,
    maxPartBytes: 16,
    maxSnapshotChunks: 8,
    maxSnapshotBytes: 32,
    retentionCount: 10,
    retentionBytes: 0,
    maxTenantBytes: 3,
  };
  const repository = new ArchiveRepository(paths, undefined, limits);

  await repository.putChunk(hash("aa"), "aa");
  await assert.rejects(repository.putChunk(hash("bb"), "bb"), { code: "ARCHIVE_LIMIT_EXCEEDED" });
  assert.equal((await repository.getChunk(hash("aa")))?.data, "aa");

  const replacementRoot = await mkdtemp(path.join(tmpdir(), "wa-archive-replace-"));
  t.after(() => rm(replacementRoot, { recursive: true, force: true }));
  const replacementPaths = storagePaths(replacementRoot, { username: "default" }, false);
  const initializer = new ArchiveRepository(replacementPaths, undefined, {
    ...limits,
    maxTenantBytes: 8,
  });
  await initializer.ready();
  await writeFile(
    path.join(replacementPaths.base, "backups", "chunks", hash("a")),
    "corrupt",
    "utf8",
  );
  const restarted = new ArchiveRepository(replacementPaths, undefined, {
    ...limits,
    maxTenantBytes: 8,
  });
  await restarted.putChunk(hash("a"), "a");
  assert.equal((await restarted.getChunk(hash("a")))?.data, "a");
  await assert.rejects(restarted.putChunk(hash("12345678"), "12345678"), {
    code: "ARCHIVE_LIMIT_EXCEEDED",
  });
});

test("快照保留替换按最终 manifest 占用检查 Archive 硬上限", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-retention-capacity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const data = "same";
  const first = manifest(SNAPSHOT_ONE, data, 1);
  const maxTenantBytes = Buffer.byteLength(data) + Buffer.byteLength(JSON.stringify(first));
  const repository = new ArchiveRepository(paths, undefined, {
    retentionCount: 1,
    retentionBytes: 0,
    maxTenantBytes,
  });

  await repository.putChunk(hash(data), data);
  await repository.putSnapshot(first);
  await repository.putSnapshot(manifest(SNAPSHOT_TWO, data, 2));

  assert.equal(await repository.getSnapshot(SNAPSHOT_ONE), null);
  assert.equal((await repository.getSnapshot(SNAPSHOT_TWO))?.id, SNAPSHOT_TWO);
  assert.equal((await repository.getChunk(hash(data)))?.data, data);
});

test("清单仅接受规范标识、HTTP(S) 原点和一致覆盖关系", () => {
  const valid = manifest(SNAPSHOT_ONE, "schema");
  const invalidId = { ...valid, id: "snapshot-1" };
  const invalidDevice = { ...valid, device: { ...valid.device, id: "device-1" } };
  const invalidRevision = { ...valid, sites: [{ ...valid.sites[0], revision: "revision-1" }] };
  const invalidOrigin = { ...valid, sites: [{ ...valid.sites[0], origin: "file:///tmp/archive" }] };
  const invalidCoverage = { ...valid, coverage: { ...valid.coverage, knownOrigins: [] } };

  for (const value of [invalidId, invalidDevice, invalidRevision, invalidOrigin, invalidCoverage])
    assert.throws(() => ArchiveManifestSchema.parse(value));
});

test("归档仓储只接受 v5 清单并拒绝 v4、Agent Home 字段与旧 translations 计数", () => {
  const valid = manifest(SNAPSHOT_ONE, "schema");
  assert.throws(() => ArchiveManifestSchema.parse({ ...valid, version: 4 }));
  assert.throws(() =>
    ArchiveManifestSchema.parse({ ...valid, agentStorage: { bytes: 1, chunks: [] } }),
  );
  const site = valid.sites[0];
  if (!site) throw new Error("测试清单必须包含站点");
  assert.throws(() =>
    ArchiveManifestSchema.parse({
      ...valid,
      sites: [{ ...site, counts: { ...site.counts, translations: 0 } }],
    }),
  );
});

test("单文件快照发布在重启后可分页，当前页不读取其他清单", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-list-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const repository = new ArchiveRepository(paths);
  for (const [id, data, createdAt] of [
    [SNAPSHOT_ONE, "first", 1],
    [SNAPSHOT_TWO, "second", 2],
    [SNAPSHOT_THREE, "third", 3],
  ] as const) {
    await repository.putChunk(hash(data), data);
    await repository.putSnapshot(manifest(id, data, createdAt));
  }
  const snapshotDirectory = path.join(paths.base, "backups", "snapshots");
  assert.equal((await readdir(snapshotDirectory)).includes("index.json"), false);
  await writeFile(path.join(snapshotDirectory, `1-${SNAPSHOT_ONE}.json`), "corrupt", "utf8");
  const restarted = new ArchiveRepository(paths);

  const first = await restarted.listSnapshots({ limit: 1 });
  assert.deepEqual(
    first.snapshots.map((item) => item.id),
    [SNAPSHOT_THREE],
  );
  assert.equal(first.nextCursor, SNAPSHOT_THREE);
  assert.equal("globals" in (first.snapshots[0] ?? {}), false);
  const firstSummary = first.snapshots[0];
  assert.ok(firstSummary && "totalChunks" in firstSummary);
  assert.equal(firstSummary.totalChunks, 2);
  const full = await restarted.listSnapshots({ limit: 1, detail: "full" });
  assert.equal("globals" in (full.snapshots[0] ?? {}), true);
  if (!first.nextCursor) throw new Error("第一页必须提供下一页游标");
  const second = await restarted.listSnapshots({ cursor: first.nextCursor, limit: 1 });
  assert.deepEqual(
    second.snapshots.map((item) => item.id),
    [SNAPSHOT_TWO],
  );
  assert.equal(second.nextCursor, SNAPSHOT_TWO);
  const chunk = await restarted.getChunk(hash("third"));
  assert.equal(chunk?.data, "third");
});

test("orphan 宽限期从失去最后引用开始，并且重新引用会清除 marker", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-cleanup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const repository = new ArchiveRepository(paths, undefined, {
    maxChunkBytes: 512 * 1024,
    maxPartChunks: 1_024,
    maxPartBytes: 64 * 1024 * 1024,
    maxSnapshotChunks: 4_096,
    maxSnapshotBytes: 128 * 1024 * 1024,
    retentionCount: 2,
    retentionBytes: 0,
    maxTenantBytes: 10_000,
  });
  const shared = "sh";
  const first = "one";
  const second = "two";
  const third = "tri";
  for (const value of [shared, first, second, third]) await repository.putChunk(hash(value), value);

  const withShared = (id: string, data: string, createdAt: number): ArchiveManifest => {
    const base = manifest(id, data, createdAt);
    const site = base.sites[0];
    if (!site) throw new Error("测试清单必须包含站点");
    return {
      ...base,
      globals: {
        bytes: Buffer.byteLength(shared),
        chunks: [{ hash: hash(shared), bytes: Buffer.byteLength(shared) }],
      },
      sites: [
        {
          ...site,
          data: {
            bytes: Buffer.byteLength(data),
            chunks: [{ hash: hash(data), bytes: Buffer.byteLength(data) }],
          },
        },
      ],
    };
  };

  await repository.putSnapshot(withShared(SNAPSHOT_ONE, first, 1));
  await repository.putSnapshot(withShared(SNAPSHOT_TWO, second, 2));
  await utimes(path.join(paths.base, "backups", "chunks", hash(first)), 0, 0);
  await repository.putSnapshot(withShared(SNAPSHOT_THREE, third, 3));
  await repository.putChunk(hash("orphan"), "orphan");
  await utimes(path.join(paths.base, "backups", "chunks", hash("orphan")), 0, 0);

  assert.equal(await repository.getSnapshot(SNAPSHOT_ONE), null);
  assert.equal(
    (await repository.getChunk(hash(first)))?.data,
    first,
    "旧 chunk 的 mtime 不能跳过失去引用后的宽限期",
  );
  await utimes(path.join(paths.base, "backups", "orphans", hash(first)), 0, 0);
  await repository.maintain();
  assert.equal(await repository.getChunk(hash(first)), null);
  assert.equal((await repository.getChunk(hash(shared)))?.data, shared);
  assert.equal((await repository.getSnapshot(SNAPSHOT_TWO))?.id, SNAPSHOT_TWO);
  assert.equal((await repository.getSnapshot(SNAPSHOT_THREE))?.id, SNAPSHOT_THREE);
  assert.equal((await repository.getChunk(hash("orphan")))?.data, "orphan");
  await utimes(path.join(paths.base, "backups", "orphans", hash("orphan")), 0, 0);
  await repository.maintain();
  assert.equal(await repository.getChunk(hash("orphan")), null);

  const deleted = await repository.deleteSnapshot(SNAPSHOT_TWO);
  assert.deepEqual(deleted, { id: SNAPSHOT_TWO, deleted: true });
  assert.equal(await repository.getSnapshot(SNAPSHOT_TWO), null);
  assert.equal((await repository.getChunk(hash(shared)))?.data, shared);
  assert.deepEqual(await repository.deleteSnapshot(SNAPSHOT_TWO), {
    id: SNAPSHOT_TWO,
    deleted: false,
  });

  await repository.deleteSnapshot(SNAPSHOT_THREE);
  assert.equal((await repository.getChunk(hash(shared)))?.data, shared);
  assert.equal((await repository.getChunk(hash(third)))?.data, third);
  await utimes(path.join(paths.base, "backups", "orphans", hash(shared)), 0, 0);
  await utimes(path.join(paths.base, "backups", "orphans", hash(third)), 0, 0);
  await repository.maintain();
  assert.equal(await repository.getChunk(hash(shared)), null);
  assert.equal(await repository.getChunk(hash(third)), null);
  await assert.rejects(repository.deleteSnapshot("../outside"));
});

test("orphan chunk 重新获得引用时删除旧 marker", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-orphan-referenced-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const repository = new ArchiveRepository(paths);
  const data = "referenced again";
  const marker = path.join(paths.base, "backups", "orphans", hash(data));

  await repository.putChunk(hash(data), data);
  await utimes(marker, 0, 0);
  await repository.putSnapshot(manifest(SNAPSHOT_ONE, data));
  await repository.maintain();

  assert.equal((await readdir(path.dirname(marker))).includes(hash(data)), false);
  assert.equal((await repository.getChunk(hash(data)))?.data, data);
});

test("v5 FileSystem catalog is validated, summarized, and garbage collected", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = storagePaths(root, { username: "default" }, false);
  const repository = new ArchiveRepository(paths, undefined, {
    retentionCount: 2,
    retentionBytes: 0,
    maxTenantBytes: 100_000,
  });
  const file = Buffer.from("hello 文件", "utf8");
  const fileHash = hash(file);
  const contentPart = await putEncodedPart(repository, file);
  const global = "v5-global";
  await repository.putChunk(hash(global), global);
  const catalogValue = {
    schemaVersion: 1,
    scope: "local-origin",
    storageKind: "browser-indexeddb",
    workspaceId: "workspace-a",
    generation: "g1",
    bytes: file.byteLength,
    entries: [
      {
        workspaceId: "workspace-a",
        path: "notes/hello.txt",
        fileId: "file-a",
        currentVersionId: "version-a",
        currentFileRef: "file_ref_a",
        revision: REVISION,
        contentType: "text/plain",
        encoding: "utf-8",
        bytes: file.byteLength,
        updatedAt: 1,
        createdAt: 1,
        deletedAt: null,
        generation: "g1",
      },
    ],
    versions: [
      {
        workspaceId: "workspace-a",
        path: "notes/hello.txt",
        fileId: "file-a",
        versionId: "version-a",
        fileRef: "file_ref_a",
        revision: REVISION,
        bytes: file.byteLength,
        contentHash: fileHash,
        contentType: "text/plain",
        encoding: "utf-8",
        isText: true,
        chars: "hello 文件".length,
        lines: 1,
        chunks: [{ chunkIndex: 0, bytes: file.byteLength, hash: fileHash }],
        chunkCount: 1,
        createdAt: 1,
        updatedAt: 1,
        generation: "g1",
        source: { kind: "local" },
        capture: { complete: true },
        retention: "referenced",
        staged: false,
      },
    ],
    references: [
      {
        workspaceId: "workspace-a",
        fileRef: "file_ref_a",
        versionId: "version-a",
        fileId: "file-a",
        path: "notes/hello.txt",
        ownerConvId: null,
        convId: null,
        generation: "g1",
        reason: "current",
        createdAt: 1,
      },
      {
        workspaceId: "workspace-a",
        fileRef: "legacy_file_ref_a",
        versionId: "version-a",
        fileId: "file-a",
        path: "notes/hello.txt",
        generation: "g1",
        reason: "archive-alias",
        createdAt: 1,
        aliasOf: "file_ref_a",
      },
    ],
    contentParts: [
      {
        partId: "file_ref_a:0",
        workspaceId: "workspace-a",
        path: "notes/hello.txt",
        versionId: "version-a",
        fileRef: "file_ref_a",
        chunkIndex: 0,
        bytes: file.byteLength,
        hash: fileHash,
      },
    ],
  };
  const catalog = await putPart(repository, JSON.stringify(catalogValue));
  const value = manifest(SNAPSHOT_ONE, global);
  const withFileSystem: ArchiveManifest = {
    ...value,
    sites: value.sites.map((site) => ({
      ...site,
      fileSystem: { catalog, contents: [contentPart] },
    })),
  };

  await repository.putSnapshot(withFileSystem);
  const rejectCatalog = async (id: string, mutate: (catalog: typeof catalogValue) => void) => {
    const invalidCatalog = JSON.parse(JSON.stringify(catalogValue)) as typeof catalogValue;
    mutate(invalidCatalog);
    const catalogPart = await putPart(repository, JSON.stringify(invalidCatalog));
    await assert.rejects(
      repository.putSnapshot({
        ...value,
        id,
        sites: value.sites.map((site) => ({
          ...site,
          fileSystem: { catalog: catalogPart, contents: [contentPart] },
        })),
      }),
      { code: "ARCHIVE_MANIFEST_INVALID" },
    );
  };
  await rejectCatalog("snapshot_44444444444444444444444444444444", (catalog) => {
    const canonical = catalog.references[0];
    if (canonical) canonical.aliasOf = canonical.fileRef;
  });
  await rejectCatalog("snapshot_55555555555555555555555555555555", (catalog) => {
    const alias = catalog.references[1];
    if (alias) alias.aliasOf = "unknown-file-ref";
  });
  await rejectCatalog("snapshot_66666666666666666666666666666666", (catalog) => {
    const alias = catalog.references[1];
    if (alias) alias.workspaceId = "workspace-b";
  });
  await rejectCatalog("snapshot_77777777777777777777777777777777", (catalog) => {
    const canonical = catalog.references[0];
    if (canonical) catalog.references.push({ ...canonical });
  });
  await rejectCatalog("snapshot_88888888888888888888888888888888", (catalog) => {
    const version = catalog.versions[0];
    if (version) version.staged = true;
  });
  assert.equal((await repository.getSnapshot(SNAPSHOT_ONE))?.version, 5);
  const summary = (await repository.listSnapshots({ detail: "summary" })).snapshots[0];
  assert.equal(summary && "fileCount" in summary ? summary.fileCount : -1, 1);
  assert.equal(
    summary && "fileSystemBytes" in summary ? summary.fileSystemBytes : -1,
    catalog.bytes + contentPart.bytes,
  );

  await repository.deleteSnapshot(SNAPSHOT_ONE);
  await repository.maintain();
  const contentHash = contentPart.chunks[0]?.hash;
  assert.ok(contentHash && (await repository.getChunk(contentHash)));
  await utimes(path.join(paths.base, "backups", "orphans", contentHash ?? ""), 0, 0);
  await repository.maintain();
  assert.equal(await repository.getChunk(contentHash ?? ""), null);
});

test("v5 FileSystem rejects incomplete content closure", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-files-invalid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = new ArchiveRepository(storagePaths(root, { username: "default" }, false));
  const base = manifest(SNAPSHOT_ONE, "global");
  const catalog = await putPart(
    repository,
    JSON.stringify({
      schemaVersion: 1,
      scope: "local-origin",
      storageKind: "browser-indexeddb",
      workspaceId: "workspace-a",
      generation: "g1",
      bytes: 0,
      entries: [],
      versions: [],
      references: [],
      contentParts: [],
    }),
  );
  const contentPart = await putEncodedPart(repository, Buffer.from("unreferenced", "utf8"));
  await repository.putChunk(hash("global"), "global");
  await assert.rejects(
    repository.putSnapshot({
      ...base,
      sites: base.sites.map((site) => ({
        ...site,
        fileSystem: { catalog, contents: [contentPart] },
      })),
    }),
    { code: "ARCHIVE_MANIFEST_INVALID" },
  );
});

test("v5 FileSystem accepts binary version stats and per-workspace generations", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-files-binary-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = new ArchiveRepository(storagePaths(root, { username: "default" }, false));
  const binary = Uint8Array.from([0, 255, 1]);
  const binaryHash = hash(binary);
  const contentPart = await putEncodedPart(repository, binary);
  const global = "binary-global";
  await repository.putChunk(hash(global), global);
  const catalog = await putPart(
    repository,
    JSON.stringify({
      schemaVersion: 1,
      scope: "local-origin",
      storageKind: "browser-indexeddb",
      workspaceId: "*",
      generation: null,
      generations: { "workspace-a": "g1", "workspace-b": null },
      bytes: binary.byteLength,
      entries: [
        {
          workspaceId: "workspace-a",
          path: "bin/data.bin",
          fileId: "file-binary",
          currentVersionId: "version-binary",
          currentFileRef: "ref-binary",
          revision: REVISION,
          contentType: "application/octet-stream",
          bytes: binary.byteLength,
          updatedAt: 1,
          createdAt: 1,
          deletedAt: null,
          generation: "g1",
        },
      ],
      versions: [
        {
          workspaceId: "workspace-a",
          path: "bin/data.bin",
          fileId: "file-binary",
          versionId: "version-binary",
          fileRef: "ref-binary",
          revision: REVISION,
          bytes: binary.byteLength,
          contentHash: binaryHash,
          contentType: "application/octet-stream",
          isText: false,
          chars: null,
          lines: null,
          chunks: [{ chunkIndex: 0, bytes: binary.byteLength, hash: binaryHash }],
          chunkCount: 1,
          createdAt: 1,
          updatedAt: 1,
          generation: "g1",
          source: { kind: "local" },
          capture: { complete: true },
          retention: "referenced",
          staged: false,
        },
      ],
      references: [
        {
          workspaceId: "workspace-a",
          fileRef: "ref-binary",
          versionId: "version-binary",
          fileId: "file-binary",
          path: "bin/data.bin",
          generation: "g1",
          reason: "current",
          createdAt: 1,
        },
      ],
      contentParts: [
        {
          partId: "ref-binary:0",
          workspaceId: "workspace-a",
          path: "bin/data.bin",
          versionId: "version-binary",
          fileRef: "ref-binary",
          chunkIndex: 0,
          bytes: binary.byteLength,
          hash: binaryHash,
        },
      ],
    }),
  );
  const base = manifest(SNAPSHOT_THREE, global, 3);
  await repository.putSnapshot({
    ...base,
    sites: base.sites.map((site) => ({
      ...site,
      fileSystem: { catalog, contents: [contentPart] },
    })),
  });
  assert.equal((await repository.getSnapshot(SNAPSHOT_THREE))?.version, 5);
});
test("FileSystem catalog 的 workspace 必须与 site.origin 一致", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-origin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = new ArchiveRepository(storagePaths(root, { username: "default" }, false));
  const binary = Uint8Array.from([0, 255, 1]);
  const binaryHash = hash(binary);
  const contentPart = await putEncodedPart(repository, binary);
  const global = "origin-global";
  await repository.putChunk(hash(global), global);

  const catalogFor = (workspaceId: string) => ({
    schemaVersion: 1,
    scope: "local-origin",
    storageKind: "browser-indexeddb",
    workspaceId: "*",
    generation: null,
    generations: { [workspaceId]: "g1" },
    bytes: binary.byteLength,
    entries: [
      {
        workspaceId,
        path: "bin/data.bin",
        fileId: "file-origin",
        currentVersionId: "version-origin",
        currentFileRef: "ref-origin",
        revision: REVISION,
        contentType: "application/octet-stream",
        bytes: binary.byteLength,
        updatedAt: 1,
        createdAt: 1,
        deletedAt: null,
        generation: "g1",
      },
    ],
    versions: [
      {
        workspaceId,
        path: "bin/data.bin",
        fileId: "file-origin",
        versionId: "version-origin",
        fileRef: "ref-origin",
        revision: REVISION,
        bytes: binary.byteLength,
        contentHash: binaryHash,
        contentType: "application/octet-stream",
        isText: false,
        chars: null,
        lines: null,
        chunks: [{ chunkIndex: 0, bytes: binary.byteLength, hash: binaryHash }],
        chunkCount: 1,
        createdAt: 1,
        updatedAt: 1,
        generation: "g1",
        source: { kind: "local" },
        capture: { complete: true },
        retention: "referenced",
        staged: false,
      },
    ],
    references: [
      {
        workspaceId,
        fileRef: "ref-origin",
        versionId: "version-origin",
        fileId: "file-origin",
        path: "bin/data.bin",
        generation: "g1",
        reason: "current",
        createdAt: 1,
      },
    ],
    contentParts: [
      {
        partId: "ref-origin:0",
        workspaceId,
        path: "bin/data.bin",
        versionId: "version-origin",
        fileRef: "ref-origin",
        chunkIndex: 0,
        bytes: binary.byteLength,
        hash: binaryHash,
      },
    ],
  });

  const putWithWorkspace = async (id: string, workspaceId: string) => {
    const catalog = await putPart(repository, JSON.stringify(catalogFor(workspaceId)));
    const base = manifest(id, global, 3);
    return repository.putSnapshot({
      ...base,
      sites: base.sites.map((site) => ({
        ...site,
        fileSystem: { catalog, contents: [contentPart] },
      })),
    });
  };

  // 站内 workspace（site.origin 是 https://example.test）：接受。
  await putWithWorkspace(
    "snapshot_66666666666666666666666666666666",
    "origin:https://example.test:conversation:conv-1",
  );
  // 同构但不属于本站的 workspace：拒绝，否则同一份 catalog 可挂到任意站点。
  await assert.rejects(
    putWithWorkspace(
      "snapshot_77777777777777777777777777777777",
      "origin:https://other.test:conversation:conv-1",
    ),
    { code: "ARCHIVE_MANIFEST_INVALID" },
  );
});
