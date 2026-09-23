import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { IDBFactory } from "fake-indexeddb";
import type { ArchiveFileSystem, ArchiveManifest } from "../../src/http/archive-contracts.js";
import { ArchiveRepository } from "../../src/storage/archive-repository.js";
import { storagePaths } from "../../src/storage/tenant-storage.js";

const SOURCE = await readFile(
  new URL("../fixtures/userscript-file-system.js", import.meta.url),
  "utf8",
);
const FILE_SYSTEM_START = SOURCE.indexOf(
  "  // ---------- FileSystem：本地、版本化、分块 IndexedDB 工作区（独立模块开始）",
);
const FILE_SYSTEM_END = SOURCE.indexOf(
  "  // ---------- FileSystem 独立模块结束 ----------",
  FILE_SYSTEM_START,
);
assert.notEqual(FILE_SYSTEM_START, -1, "production FileSystem module start must be present");
assert.notEqual(FILE_SYSTEM_END, -1, "production FileSystem module end must be present");

type FileSystemRecord = Record<string, unknown>;
type ContentPart = FileSystemRecord & { partId: string };
type CatalogVersion = FileSystemRecord & { fileRef: string };
type CatalogReference = FileSystemRecord & { aliasOf?: string };
type Catalog = FileSystemRecord & {
  contentParts: ContentPart[];
  workspaceId: string;
  generations: Record<string, string | null>;
  versions: CatalogVersion[];
  references: CatalogReference[];
};
type ArchivePart = { bytes: number; chunks: Array<{ hash: string; bytes: number }> };
type ExportedArchive = { catalog: Catalog };
type FileSystemApi = {
  execute(args: FileSystemRecord, context: FileSystemRecord): Promise<FileSystemRecord>;
  readSource(source: FileSystemRecord, context: FileSystemRecord): Promise<FileSystemRecord>;
  exportArchive(options: FileSystemRecord, context: FileSystemRecord): Promise<ExportedArchive>;
  importArchive(
    catalog: Catalog,
    options: FileSystemRecord,
  ): Promise<
    FileSystemRecord & {
      commit: () => Promise<FileSystemRecord>;
      finalize: () => Promise<FileSystemRecord>;
    }
  >;
};
type ProductionFactory = {
  createFileSystem(options: FileSystemRecord): FileSystemApi;
  createBrowserIndexedDBFileSystemAdapter(options: FileSystemRecord): FileSystemRecord;
};

type FakeObjectStore = {
  createIndex(name: string, keyPath: string | string[], options?: { unique?: boolean }): unknown;
};
type FakeDatabase = {
  createObjectStore(name: string, options: { keyPath: string | string[] }): FakeObjectStore;
};
type FakeOpenRequest = {
  result: FakeDatabase;
  error: unknown;
  onupgradeneeded: (() => void) | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
};
type FakeIndexedDB = {
  open(name: string, version?: number): FakeOpenRequest;
};

function productionFactory(): ProductionFactory {
  const context = vm.createContext({
    ArrayBuffer,
    Blob,
    DataView,
    TextDecoder,
    TextEncoder,
    URL,
    Uint8Array,
    console,
    crypto: webcrypto,
    structuredClone,
  });
  vm.runInContext(
    `${SOURCE.slice(FILE_SYSTEM_START, FILE_SYSTEM_END)}\nthis.createFileSystem = createFileSystem;\nthis.createBrowserIndexedDBFileSystemAdapter = createBrowserIndexedDBFileSystemAdapter;`,
    context,
  );
  return context as unknown as ProductionFactory;
}

function openDatabase(indexedDB: FakeIndexedDB, name: string): Promise<FakeDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 6);
    request.onupgradeneeded = () => {
      const db = request.result;
      const entries = db.createObjectStore("fileEntries", { keyPath: ["workspaceId", "path"] });
      entries.createIndex("workspaceId", "workspaceId");
      entries.createIndex("workspaceIdUpdatedAt", ["workspaceId", "updatedAt"]);
      entries.createIndex("workspaceIdFileRef", ["workspaceId", "fileRef"]);
      const versions = db.createObjectStore("fileVersions", {
        keyPath: ["workspaceId", "versionId"],
      });
      versions.createIndex("workspaceId", "workspaceId");
      versions.createIndex("workspaceIdFileRef", ["workspaceId", "fileRef"], { unique: true });
      versions.createIndex("workspaceIdFileId", ["workspaceId", "fileId"]);
      const chunks = db.createObjectStore("fileChunks", {
        keyPath: ["workspaceId", "versionId", "chunkIndex"],
      });
      chunks.createIndex("workspaceIdVersionId", ["workspaceId", "versionId"]);
      const operations = db.createObjectStore("fileOperations", {
        keyPath: ["workspaceId", "operationId"],
      });
      operations.createIndex("workspaceId", "workspaceId");
      operations.createIndex("workspaceIdStatus", ["workspaceId", "status"]);
      const references = db.createObjectStore("fileReferences", {
        keyPath: ["workspaceId", "fileRef"],
      });
      references.createIndex("workspaceId", "workspaceId");
      references.createIndex("workspaceIdVersionId", ["workspaceId", "versionId"]);
      references.createIndex("workspaceIdOwnerConvId", ["workspaceId", "ownerConvId"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function hash(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function context(
  workspaceId: string,
  generation = "g1",
  extra: FileSystemRecord = {},
): FileSystemRecord {
  return { workspaceId, ownerConvId: workspaceId, generation, ...extra };
}

function createHarness(): { fs: FileSystemApi; dbPromise: Promise<FakeDatabase> } {
  const indexedDB = new IDBFactory() as unknown as FakeIndexedDB;
  const dbPromise = openDatabase(indexedDB, `wa-fs-archive-${Date.now()}-${Math.random()}`);
  const factory = productionFactory();
  let sequence = 0;
  const adapter = factory.createBrowserIndexedDBFileSystemAdapter({
    getDatabase: () => dbPromise,
    crypto: webcrypto,
    hash: async (bytes: Uint8Array) => hash(bytes),
    makeId: (prefix: string) => `${prefix}-${++sequence}`,
    now: () => 1000 + sequence,
  });
  return {
    dbPromise,
    fs: factory.createFileSystem({ adapter }),
  };
}

async function putPart(repository: ArchiveRepository, value: unknown): Promise<ArchivePart> {
  const data = JSON.stringify(value);
  const chunkHash = hash(data);
  await repository.putChunk(chunkHash, data);
  return {
    bytes: Buffer.byteLength(data, "utf8"),
    chunks: [{ hash: chunkHash, bytes: Buffer.byteLength(data, "utf8") }],
  };
}

async function readPart(repository: ArchiveRepository, part: ArchivePart): Promise<unknown> {
  const values: string[] = [];
  let bytes = 0;
  for (const chunk of part.chunks) {
    const stored = await repository.getChunk(chunk.hash);
    assert.ok(stored, `missing remote chunk ${chunk.hash}`);
    values.push(stored.data);
    bytes += stored.bytes;
  }
  assert.equal(bytes, part.bytes);
  return JSON.parse(values.join(""));
}

async function persistFileSystemExport(
  repository: ArchiveRepository,
  exported: ExportedArchive,
  payloads: Map<string, unknown>,
  id: string,
  createdAt: number,
): Promise<{ manifest: ArchiveManifest; catalogPart: ArchivePart }> {
  const catalogPart = await putPart(repository, exported.catalog);
  const contentParts = new Map<string, ArchivePart>();
  for (const contentPart of exported.catalog.contentParts) {
    const payload = payloads.get(contentPart.partId);
    assert.notEqual(payload, undefined, `missing exported payload ${contentPart.partId}`);
    contentParts.set(contentPart.partId, await putPart(repository, payload));
  }
  const fileSystem: ArchiveFileSystem = {
    catalog: catalogPart,
    contents: exported.catalog.contentParts.map(
      (part) => contentParts.get(part.partId) as ArchivePart,
    ),
  };
  const origin = "https://filesystem.example";
  const emptySite = {
    origin,
    url: `${origin}/`,
    convData: { currentId: null, conversations: {} },
    anchorConversations: [],
    runtimeTasks: [],
    annotationsV3: { schemaVersion: 3, annotations: [] },
  };
  const globals = await putPart(repository, {
    settings: {},
    siteData: {},
    memo: null,
    globalStore: null,
  });
  const data = await putPart(repository, emptySite);
  const manifest: ArchiveManifest = {
    app: "web-assist-archive",
    version: 5,
    id,
    createdAt,
    device: { id: "device_0123456789abcdef0123456789abcdef", name: "FileSystem integration" },
    globals,
    sites: [
      {
        origin,
        revision: "0123456789abcdef0123456789abcdef",
        updatedAt: createdAt,
        data,
        counts: { conversations: 0, annotations: 0, attachments: 0, tasks: 0 },
        history: { url: `${origin}/`, conversations: [] },
        fileSystem,
      },
    ],
    coverage: { knownOrigins: [origin], missingOrigins: [], limitations: [] },
  };
  return { manifest, catalogPart };
}

test("production FileSystem survives ArchiveRepository text, binary, history, workspace, and second backup round-trip", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-fs-archive-integration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = new ArchiveRepository(storagePaths(root, { username: "default" }, false));
  const source = createHarness();

  const firstText = await source.fs.execute(
    { action: "write", path: "notes/history.txt", content: "历史正文" },
    context("workspace-a"),
  );
  const latestText = await source.fs.execute(
    {
      action: "write",
      path: "notes/history.txt",
      mode: "replace",
      expectedRevision: (firstText.file as FileSystemRecord).revision,
      content: "当前正文",
    },
    context("workspace-a"),
  );
  const binary = await source.fs.execute(
    {
      action: "write",
      path: "bin/data.bin",
      content: new Uint8Array([0, 1, 127, 255]),
      contentType: "application/octet-stream",
    },
    context("workspace-a"),
  );
  await source.fs.execute(
    { action: "write", path: "shared/name.txt", content: "workspace b" },
    context("workspace-b"),
  );

  const sourcePayloads = new Map<string, unknown>();
  const sourceExport = await source.fs.exportArchive(
    {
      writePart: async (payload: unknown, details: ContentPart) => {
        sourcePayloads.set(details.partId, payload);
      },
    },
    context("*", "g1", { privileged: true }),
  );
  assert.equal(sourceExport.catalog.workspaceId, "*");
  assert.equal(sourceExport.catalog.generations?.["workspace-a"], "g1");
  assert.ok(
    sourceExport.catalog.versions.some(
      (version) => version.fileRef === (firstText.file as FileSystemRecord).fileRef,
    ),
  );
  assert.ok(
    sourceExport.catalog.versions.some(
      (version) => version.fileRef === (binary.file as FileSystemRecord).fileRef,
    ),
  );

  const firstSnapshot = await persistFileSystemExport(
    repository,
    sourceExport,
    sourcePayloads,
    "snapshot_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    1,
  );
  await repository.putSnapshot(firstSnapshot.manifest);
  const storedFirst = await repository.getSnapshot(firstSnapshot.manifest.id);
  assert.ok(storedFirst);
  const remoteCatalog = (await readPart(repository, firstSnapshot.catalogPart)) as Catalog;
  const remotePayloads = new Map(
    remoteCatalog.contentParts.map((part) => [
      part.partId,
      sourceExport.catalog.contentParts.find((candidate) => candidate.partId === part.partId),
    ]),
  );
  const target = createHarness();
  const staged = await target.fs.importArchive(remoteCatalog, {
    workspaceId: "*",
    workspaceIds: ["workspace-a", "workspace-b"],
    privileged: true,
    generation: "restored",
    targetGeneration: "restored",
    replaceGeneration: true,
    deferCommit: true,
    readPart: async (details: ContentPart) => {
      const part =
        firstSnapshot.manifest.sites[0]?.fileSystem?.contents[
          remoteCatalog.contentParts.findIndex((candidate) => candidate.partId === details.partId)
        ];
      assert.ok(part);
      return readPart(repository, part);
    },
  });
  await staged.commit();
  await staged.finalize();

  const restoredLatest = await target.fs.execute(
    { action: "read", path: "notes/history.txt" },
    context("workspace-a", "restored"),
  );
  assert.equal(restoredLatest.content, "当前正文");
  const restoredHistory = await target.fs.execute(
    { action: "read", fileRef: (firstText.file as FileSystemRecord).fileRef },
    context("workspace-a", "restored"),
  );
  assert.equal(restoredHistory.content, "历史正文");
  const restoredBinary = await target.fs.readSource(
    { kind: "file", path: "bin/data.bin" },
    context("workspace-a", "restored"),
  );
  assert.deepEqual([...(restoredBinary.data as Uint8Array)], [0, 1, 127, 255]);
  assert.equal(
    (
      await target.fs.execute(
        { action: "read", path: "shared/name.txt" },
        context("workspace-b", "restored"),
      )
    ).content,
    "workspace b",
  );
  await assert.rejects(
    target.fs.execute(
      { action: "read", path: "shared/name.txt" },
      context("workspace-a", "restored"),
    ),
    { code: "file_not_found" },
  );

  const targetPayloads = new Map<string, unknown>();
  const targetExport = await target.fs.exportArchive(
    {
      writePart: async (payload: unknown, details: ContentPart) => {
        targetPayloads.set(details.partId, payload);
      },
    },
    context("*", "restored", { privileged: true }),
  );
  assert.ok(targetExport.catalog.references.some((reference) => reference.aliasOf));
  const secondSnapshot = await persistFileSystemExport(
    repository,
    targetExport,
    targetPayloads,
    "snapshot_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    2,
  );
  await repository.putSnapshot(secondSnapshot.manifest);
  assert.ok(await repository.getSnapshot(secondSnapshot.manifest.id));

  const secondRemoteCatalog = (await readPart(repository, secondSnapshot.catalogPart)) as Catalog;
  const secondRemoteContents = secondSnapshot.manifest.sites[0]?.fileSystem?.contents || [];
  const third = createHarness();
  const thirdStaged = await third.fs.importArchive(secondRemoteCatalog, {
    workspaceId: "*",
    workspaceIds: ["workspace-a", "workspace-b"],
    privileged: true,
    generation: "restored-again",
    targetGeneration: "restored-again",
    replaceGeneration: true,
    deferCommit: true,
    readPart: async (details: ContentPart) => {
      const index = secondRemoteCatalog.contentParts.findIndex(
        (candidate) => candidate.partId === details.partId,
      );
      const part = secondRemoteContents[index];
      assert.ok(part);
      return readPart(repository, part);
    },
  });
  await thirdStaged.commit();
  await thirdStaged.finalize();

  const thirdGeneration = "restored-again";
  assert.equal(
    (
      await third.fs.execute(
        { action: "read", fileRef: (firstText.file as FileSystemRecord).fileRef },
        context("workspace-a", thirdGeneration),
      )
    ).content,
    "历史正文",
  );
  assert.equal(
    (
      await third.fs.execute(
        { action: "read", path: "notes/history.txt" },
        context("workspace-a", thirdGeneration),
      )
    ).content,
    "当前正文",
  );
  const thirdBinary = await third.fs.readSource(
    { kind: "file", path: "bin/data.bin" },
    context("workspace-a", thirdGeneration),
  );
  assert.deepEqual([...(thirdBinary.data as Uint8Array)], [0, 1, 127, 255]);
  assert.equal(
    (
      await third.fs.execute(
        { action: "read", path: "shared/name.txt" },
        context("workspace-b", thirdGeneration),
      )
    ).content,
    "workspace b",
  );
  const summaries = await repository.listSnapshots({ detail: "summary" });
  assert.deepEqual(
    summaries.snapshots.map((snapshot) => snapshot.id),
    [secondSnapshot.manifest.id, firstSnapshot.manifest.id],
  );
  void latestText;
  void remotePayloads;
});
