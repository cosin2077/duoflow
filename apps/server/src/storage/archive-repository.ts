import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ArchiveFilePayloadSchema,
  type ArchiveFileSystem,
  ArchiveFileSystemCatalogSchema,
  type ArchiveManifest,
  ArchiveManifestSchema,
  ArchiveSnapshotIdSchema,
  MAX_FILE_SYSTEM_CATALOG_BYTES,
  MAX_FILE_SYSTEM_CATALOG_ENTRIES,
  MAX_FILE_SYSTEM_CONTENT_BYTES,
} from "../http/archive-contracts.js";
import { ArchiveChunkHashSchema } from "../http/content-contracts.js";
import { type ArchiveLimits, resolveArchiveLimits } from "../shared/archive-limits.js";
import { AppError, isNodeError } from "../shared/errors.js";
import { durableWriteFile } from "./durable-file.js";
import { type StoragePolicy, storageDirectoryUsage } from "./storage-policy.js";
import type { TenantStoragePaths } from "./tenant-storage.js";

const DEFAULT_LIST_LIMIT = 50;
const ARCHIVE_ORPHAN_GRACE_MS = 60 * 60 * 1000;
const ARCHIVE_CHUNK_NAME_PATTERN = /^[a-f0-9]{64}$/;
const SNAPSHOT_FILE_PATTERN = /^(0|[1-9][0-9]*)-(snapshot_[a-f0-9]{32})\.json$/;

interface ListSnapshotsOptions {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly detail?: "summary" | "full" | undefined;
}

interface ChunkData {
  readonly data: string;
  readonly bytes: number;
}

interface SnapshotFileEntry {
  readonly id: string;
  readonly createdAt: number;
  readonly name: string;
}

interface SnapshotRecord {
  readonly entry: SnapshotFileEntry;
  readonly manifest: ArchiveManifest;
  readonly manifestBytes: number;
  readonly referencedBytes: number;
}

interface ArchiveChunkFile {
  readonly hash: string;
  readonly file: string;
  readonly bytes: number;
}

export interface ArchiveSnapshotSummary {
  readonly app: "web-assist-archive";
  readonly id: string;
  readonly version: 5;
  readonly createdAt: number;
  readonly device: { readonly id: string; readonly name: string };
  readonly siteCount: number;
  readonly knownOriginCount: number;
  readonly missingOriginCount: number;
  readonly totalChunks: number;
  readonly totalBytes: number;
  readonly fileSystemBytes: number;
  readonly fileCount: number;
}

export interface ArchiveDeleteResult {
  readonly id: string;
  readonly deleted: boolean;
}

function contentHash(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function contentHashBytes(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function isValidArchiveFilePath(value: string): boolean {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 4096 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\u0000") ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    })
  )
    return false;
  return !value.split("/").some((segment) => !segment || segment === "." || segment === "..");
}

function archiveError(statusCode: number, code: string, message: string): AppError {
  return new AppError(statusCode, code, message);
}

export class ArchiveRepository {
  readonly #paths: TenantStoragePaths;
  readonly #policy: StoragePolicy | undefined;
  readonly #limits: ArchiveLimits;
  #localQueue: Promise<unknown> = Promise.resolve();
  #archiveBytes: number | undefined;

  constructor(
    paths: TenantStoragePaths,
    policy?: StoragePolicy,
    limits: Partial<ArchiveLimits> = {},
  ) {
    this.#paths = paths;
    this.#policy = policy;
    this.#limits = resolveArchiveLimits(limits);
  }

  async hasChunks(hashes: readonly string[]): Promise<string[]> {
    return this.#withRead(async () => {
      await this.#prepareForOperation();
      const missing: string[] = [];
      for (const hash of hashes) {
        ArchiveChunkHashSchema.parse(hash);
        try {
          await this.#readChunk(hash);
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.code === "ARCHIVE_CHUNK_MISSING" || error.code === "ARCHIVE_CHUNK_CORRUPT")
          ) {
            missing.push(hash);
            continue;
          }
          throw error;
        }
      }
      return missing;
    });
  }

  async putChunk(hash: string, data: string): Promise<{ hash: string; bytes: number }> {
    ArchiveChunkHashSchema.parse(hash);
    const bytes = Buffer.byteLength(data, "utf8");
    if (bytes > this.#limits.maxChunkBytes)
      throw archiveError(400, "ARCHIVE_CHUNK_TOO_LARGE", "归档块 UTF-8 字节数不能超过 512 KiB");
    if (contentHash(data) !== hash)
      throw archiveError(400, "ARCHIVE_CHUNK_HASH_MISMATCH", "归档块内容与声明的 SHA-256 不一致");

    return this.#withWrite(
      [
        { target: this.#chunkFile(hash), nextBytes: bytes },
        { target: this.#orphanMarkerFile(hash), nextBytes: 0 },
      ],
      async () => {
        await this.#prepareForOperation();
        const file = this.#chunkFile(hash);
        const existingBytes = await this.#fileBytes(file);
        try {
          const existing = await this.#readChunk(hash);
          if (existing.data === data) return { hash, bytes: existing.bytes };
          throw archiveError(409, "ARCHIVE_CHUNK_IMMUTABLE", "归档块标识已对应其他内容");
        } catch (error) {
          if (
            !(error instanceof AppError) ||
            !["ARCHIVE_CHUNK_MISSING", "ARCHIVE_CHUNK_CORRUPT"].includes(error.code)
          )
            throw error;
        }
        this.#assertArchiveCapacity(bytes - existingBytes);
        await durableWriteFile(file, data);
        this.#adjustArchiveBytes(bytes - existingBytes);
        await durableWriteFile(this.#orphanMarkerFile(hash), "");
        return { hash, bytes };
      },
    );
  }

  async getChunk(hash: string): Promise<ChunkData | null> {
    ArchiveChunkHashSchema.parse(hash);
    return this.#withRead(async () => {
      await this.#prepareForOperation();
      try {
        return await this.#readChunk(hash);
      } catch (error) {
        if (error instanceof AppError && error.code === "ARCHIVE_CHUNK_MISSING") return null;
        throw error;
      }
    });
  }

  async putSnapshot(manifest: ArchiveManifest): Promise<{ id: string }> {
    const checked = ArchiveManifestSchema.parse(manifest);
    this.#assertPartReferences(checked);
    this.#assertSnapshotLimits(checked);
    const serialized = JSON.stringify(checked);
    const file = this.#snapshotFile(checked.createdAt, checked.id);
    const manifestBytes = Buffer.byteLength(serialized, "utf8");
    return this.#withWrite([{ target: file, nextBytes: manifestBytes }], async () => {
      await this.#prepareForOperation();
      await this.#validateSnapshotChunks(checked);
      const existing = await this.#findSnapshotFile(checked.id);
      if (existing) {
        const prior = await fs.promises.readFile(
          path.join(this.#snapshotDirectory(), existing.name),
          "utf8",
        );
        if (prior === serialized) {
          await this.#maintainInternal();
          return { id: checked.id };
        }
        throw archiveError(409, "ARCHIVE_SNAPSHOT_IMMUTABLE", "归档快照标识已对应其他内容");
      }
      const snapshots = await this.#readSnapshotEntries(await this.#listSnapshotFiles());
      const candidate = this.#snapshotRecord(
        { id: checked.id, createdAt: checked.createdAt, name: path.basename(file) },
        checked,
        manifestBytes,
      );
      const retained = this.#selectRetainedSnapshots([candidate, ...snapshots]);
      if (!retained.some((item) => item.manifest.id === checked.id)) {
        throw archiveError(400, "ARCHIVE_LIMIT_EXCEEDED", "归档快照超过当前保留策略的容量上限");
      }
      const retainedIds = new Set(retained.map((item) => item.manifest.id));
      const removedManifestBytes = snapshots
        .filter((item) => !retainedIds.has(item.manifest.id))
        .reduce((total, item) => total + item.manifestBytes, 0);
      this.#assertArchiveCapacity(manifestBytes - removedManifestBytes);
      await durableWriteFile(file, serialized);
      this.#adjustArchiveBytes(manifestBytes);
      await this.#maintainInternal();
      return { id: checked.id };
    });
  }

  async listSnapshots(options: ListSnapshotsOptions = {}): Promise<{
    snapshots: Array<ArchiveManifest | ArchiveSnapshotSummary>;
    nextCursor: string | null;
  }> {
    return this.#withRead(async () => {
      await this.#prepareForOperation();
      const entries = await this.#listSnapshotFiles();
      const start = options.cursor
        ? entries.findIndex((entry) => entry.id === options.cursor) + 1
        : 0;
      if (options.cursor && start === 0)
        throw archiveError(400, "ARCHIVE_CURSOR_INVALID", "归档分页游标无效");
      const page = entries.slice(start, start + (options.limit ?? DEFAULT_LIST_LIMIT));
      const snapshots = await this.#readSnapshotEntries(page);
      const result =
        options.detail === "full"
          ? snapshots.map((item) => item.manifest)
          : await Promise.all(snapshots.map((item) => this.#toSummary(item.manifest)));
      return {
        snapshots: result,
        nextCursor: start + page.length < entries.length ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  async getSnapshot(id: string): Promise<ArchiveManifest | null> {
    ArchiveSnapshotIdSchema.parse(id);
    return this.#withRead(async () => {
      await this.#prepareForOperation();
      const entry = await this.#findSnapshotFile(id);
      if (!entry) return null;
      return this.#readSnapshot(entry);
    });
  }

  async deleteSnapshot(id: string): Promise<ArchiveDeleteResult> {
    ArchiveSnapshotIdSchema.parse(id);
    return this.#withMaintenance(async () => {
      await this.#prepareForOperation();
      const entries = await this.#listSnapshotFiles();
      const target = entries.find((entry) => entry.id === id);
      if (!target) {
        await this.#maintainInternal();
        return { id, deleted: false };
      }
      const records = await this.#readSnapshotEntries(entries);
      const targetRecord = records.find((record) => record.manifest.id === id);
      await fs.promises.unlink(path.join(this.#snapshotDirectory(), target.name));
      this.#adjustArchiveBytes(-(targetRecord?.manifestBytes ?? 0));
      await this.#maintainInternal();
      return { id, deleted: true };
    });
  }

  async maintain(): Promise<void> {
    await this.#withMaintenance(async () => {
      await this.#prepareForOperation();
      await this.#maintainInternal();
    });
  }

  async ready(): Promise<void> {
    await this.#ensureLayout();
    await this.#policy?.assertHealthy();
  }

  #withWrite<T>(
    targets: readonly { readonly target: string; readonly nextBytes: number }[],
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.#policy) return this.#policy.withWrites(targets, operation);
    return this.#enqueueLocal(operation);
  }

  #withRead<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#policy) return this.#policy.withRead(operation);
    return this.#enqueueLocal(operation);
  }

  #withMaintenance<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#policy) return this.#policy.withMaintenance(operation);
    return this.#enqueueLocal(operation);
  }

  #enqueueLocal<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#localQueue.then(operation);
    this.#localQueue = result.catch(() => undefined);
    return result;
  }

  #archiveRoot(): string {
    return path.join(this.#paths.base, "backups");
  }

  #chunkFile(hash: string): string {
    return path.join(this.#archiveRoot(), "chunks", hash);
  }

  #orphanDirectory(): string {
    return path.join(this.#archiveRoot(), "orphans");
  }

  #orphanMarkerFile(hash: string): string {
    return path.join(this.#orphanDirectory(), hash);
  }

  #snapshotDirectory(): string {
    return path.join(this.#archiveRoot(), "snapshots");
  }

  #snapshotFile(createdAt: number, id: string): string {
    return path.join(this.#snapshotDirectory(), `${createdAt}-${id}.json`);
  }

  async #ensureLayout(): Promise<void> {
    await fs.promises.mkdir(path.join(this.#archiveRoot(), "chunks"), {
      recursive: true,
      mode: 0o700,
    });
    await fs.promises.mkdir(this.#orphanDirectory(), { recursive: true, mode: 0o700 });
    await fs.promises.mkdir(this.#snapshotDirectory(), { recursive: true, mode: 0o700 });
    await fs.promises.access(this.#archiveRoot(), fs.constants.R_OK | fs.constants.W_OK);
  }

  async #prepareForOperation(): Promise<void> {
    await this.ready();
    await this.#ensureArchiveUsage();
  }

  async #ensureArchiveUsage(): Promise<void> {
    if (this.#archiveBytes !== undefined) return;
    this.#archiveBytes = await storageDirectoryUsage(this.#archiveRoot());
  }

  async #fileBytes(file: string): Promise<number> {
    try {
      const stat = await fs.promises.lstat(file);
      return stat.isFile() ? stat.size : 0;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return 0;
      throw error;
    }
  }

  #assertArchiveCapacity(delta: number): void {
    const current = this.#archiveBytes;
    if (current === undefined) throw new Error("Archive 容量尚未初始化");
    if (current + delta > this.#limits.maxTenantBytes) {
      throw archiveError(507, "ARCHIVE_LIMIT_EXCEEDED", "租户归档总量超过容量上限");
    }
  }

  #adjustArchiveBytes(delta: number): void {
    const current = this.#archiveBytes;
    if (current === undefined) throw new Error("Archive 容量尚未初始化");
    this.#archiveBytes = Math.max(0, current + delta);
  }

  async #readChunk(hash: string): Promise<ChunkData> {
    let data: string;
    try {
      data = await fs.promises.readFile(this.#chunkFile(hash), "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT")
        throw archiveError(404, "ARCHIVE_CHUNK_MISSING", "归档块不存在");
      throw error;
    }
    const bytes = Buffer.byteLength(data, "utf8");
    if (bytes > this.#limits.maxChunkBytes || contentHash(data) !== hash)
      throw archiveError(409, "ARCHIVE_CHUNK_CORRUPT", "归档块内容校验失败");
    return { data, bytes };
  }

  #parts(manifest: ArchiveManifest): ArchiveManifest["globals"][] {
    const parts = [manifest.globals, ...manifest.sites.map((site) => site.data)];
    for (const site of manifest.sites) {
      if (!site.fileSystem) continue;
      parts.push(site.fileSystem.catalog, ...site.fileSystem.contents);
    }
    return parts;
  }

  #referencedHashes(manifests: readonly ArchiveManifest[]): Set<string> {
    const hashes = new Set<string>();
    for (const manifest of manifests) {
      for (const part of this.#parts(manifest)) {
        for (const reference of part.chunks) hashes.add(reference.hash);
      }
    }
    return hashes;
  }

  #assertPartReferences(manifest: ArchiveManifest): void {
    for (const part of this.#parts(manifest)) {
      const referencedBytes = part.chunks.reduce((total, chunk) => total + chunk.bytes, 0);
      if (referencedBytes !== part.bytes)
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "归档分块字节数与分段总字节数不一致");
    }
  }

  #assertSnapshotLimits(manifest: ArchiveManifest): void {
    let totalChunks = 0;
    let totalBytes = 0;
    for (const part of this.#parts(manifest)) {
      if (
        part.chunks.length > this.#limits.maxPartChunks ||
        part.bytes > this.#limits.maxPartBytes
      ) {
        throw archiveError(400, "ARCHIVE_LIMIT_EXCEEDED", "归档分段超过容量上限");
      }
      for (const reference of part.chunks) {
        if (reference.bytes > this.#limits.maxChunkBytes) {
          throw archiveError(400, "ARCHIVE_LIMIT_EXCEEDED", "归档分块引用超过单块容量上限");
        }
      }
      totalChunks += part.chunks.length;
      totalBytes += part.bytes;
    }
    if (
      totalChunks > this.#limits.maxSnapshotChunks ||
      totalBytes > this.#limits.maxSnapshotBytes
    ) {
      throw archiveError(400, "ARCHIVE_LIMIT_EXCEEDED", "归档快照超过容量上限");
    }
  }

  async #validateSnapshotChunks(manifest: ArchiveManifest): Promise<void> {
    for (const part of this.#parts(manifest)) {
      for (const reference of part.chunks) {
        try {
          const chunk = await this.#readChunk(reference.hash);
          if (chunk.bytes !== reference.bytes)
            throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "归档块字节数与清单引用不一致");
        } catch (error) {
          if (error instanceof AppError && error.code === "ARCHIVE_CHUNK_MISSING")
            throw archiveError(409, "ARCHIVE_CHUNK_MISSING", "快照引用的归档块不存在");
          if (error instanceof AppError && error.code === "ARCHIVE_CHUNK_CORRUPT")
            throw archiveError(409, "ARCHIVE_CHUNK_CORRUPT", "快照引用的归档块已损坏");
          throw error;
        }
      }
    }
    for (const site of manifest.sites) {
      if (site.fileSystem) await this.#validateFileSystem(site.fileSystem, site.origin);
    }
  }

  async #validateFileSystem(fileSystem: ArchiveFileSystem, origin: string): Promise<void> {
    const catalogText = await this.#readPartText(
      fileSystem.catalog,
      "FileSystem catalog",
      MAX_FILE_SYSTEM_CATALOG_BYTES,
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(catalogText);
    } catch {
      throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "FileSystem catalog JSON 无效");
    }
    let catalog: ReturnType<typeof ArchiveFileSystemCatalogSchema.parse>;
    try {
      catalog = ArchiveFileSystemCatalogSchema.parse(parsed);
    } catch {
      throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "FileSystem catalog schema 无效");
    }
    if (catalog.workspaceId.length === 0)
      throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem workspaceId 无效");
    const wildcardWorkspace = catalog.workspaceId === "*";
    const scopedKey = (workspaceId: string, value: string): string =>
      `${workspaceId}\u0000${value}`;
    const ensureWorkspace = (workspaceId: string): void => {
      if (
        !workspaceId ||
        workspaceId === "*" ||
        (!wildcardWorkspace && workspaceId !== catalog.workspaceId)
      )
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem workspaceId 不一致");
    };
    const ensureGeneration = (workspaceId: string, generation: string | null): void => {
      let expected: string | null | undefined;
      if (catalog.generations) {
        if (!Object.hasOwn(catalog.generations, workspaceId))
          throw archiveError(
            400,
            "ARCHIVE_MANIFEST_INVALID",
            "FileSystem workspace 缺少 generation",
          );
        expected = catalog.generations[workspaceId];
      } else if (!wildcardWorkspace) {
        expected = catalog.generation;
      }
      if (expected !== undefined && generation !== expected)
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem generation 不一致");
    };
    const activePaths = new Set<string>();
    const canonicalRefs = new Map<string, string>();
    const versionIds = new Set<string>();
    const versionById = new Map<string, (typeof catalog.versions)[number]>();
    for (const version of catalog.versions) {
      ensureWorkspace(version.workspaceId);
      ensureGeneration(version.workspaceId, version.generation);
      if (!isValidArchiveFilePath(version.path))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem 文件路径无效");
      const versionKey = scopedKey(version.workspaceId, version.versionId);
      const fileRefKey = scopedKey(version.workspaceId, version.fileRef);
      if (versionIds.has(versionKey))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem versionId 重复");
      if (canonicalRefs.has(fileRefKey))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem fileRef 重复");
      versionIds.add(versionKey);
      canonicalRefs.set(fileRefKey, versionKey);
      if (version.chunkCount !== version.chunks.length)
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem chunkCount 不一致");
      if (version.staged)
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem 归档不能包含 staged 版本");
      const chunks = new Set<number>();
      for (const chunk of version.chunks) {
        if (chunks.has(chunk.chunkIndex))
          throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem chunkIndex 重复");
        chunks.add(chunk.chunkIndex);
      }
      if (version.bytes > MAX_FILE_SYSTEM_CONTENT_BYTES)
        throw archiveError(400, "ARCHIVE_LIMIT_EXCEEDED", "FileSystem 单文件超过容量上限");
      if (!version.capture.complete && !version.capture.reason)
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem 不完整文件必须说明原因");
      versionById.set(versionKey, version);
    }
    for (const entry of catalog.entries) {
      ensureWorkspace(entry.workspaceId);
      if (!isValidArchiveFilePath(entry.path))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem entry 无效");
      ensureGeneration(entry.workspaceId, entry.generation);
      const pathKey = scopedKey(entry.workspaceId, entry.path);
      if (activePaths.has(pathKey))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem 活动文件路径重复");
      activePaths.add(pathKey);
      const version = versionById.get(scopedKey(entry.workspaceId, entry.currentVersionId));
      if (
        !version ||
        version.fileRef !== entry.currentFileRef ||
        version.fileId !== entry.fileId ||
        version.path !== entry.path
      )
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem entry 引用版本无效");
      if (
        entry.bytes !== version.bytes ||
        entry.revision !== version.revision ||
        entry.generation !== version.generation
      )
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem entry 元数据与版本不一致");
    }
    const contentPartIndexByKey = new Map<string, number>();
    const contentPartIds = new Set<string>();
    for (const [index, contentPart] of catalog.contentParts.entries()) {
      ensureWorkspace(contentPart.workspaceId);
      const contentVersion = versionById.get(
        scopedKey(contentPart.workspaceId, contentPart.versionId),
      );
      ensureGeneration(contentPart.workspaceId, contentVersion?.generation ?? null);
      if (!isValidArchiveFilePath(contentPart.path))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem contentPart 无效");
      if (contentPartIds.has(contentPart.partId))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem contentPart 标识重复");
      const key = `${scopedKey(contentPart.workspaceId, contentPart.versionId)}\u0000${contentPart.chunkIndex}`;
      if (contentPartIndexByKey.has(key))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem contentPart 重复");
      const version = versionById.get(scopedKey(contentPart.workspaceId, contentPart.versionId));
      const chunk = version?.chunks.find((item) => item.chunkIndex === contentPart.chunkIndex);
      if (
        !version ||
        !chunk ||
        contentPart.fileRef !== version.fileRef ||
        contentPart.path !== version.path ||
        contentPart.bytes !== chunk.bytes ||
        contentPart.hash !== chunk.hash
      )
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem contentPart 引用闭包无效");
      contentPartIds.add(contentPart.partId);
      contentPartIndexByKey.set(key, index);
    }
    if (catalog.bytes !== catalog.versions.reduce((total, version) => total + version.bytes, 0))
      throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem catalog bytes 不一致");
    for (const version of catalog.versions) {
      const digest = createHash("sha256");
      let total = 0;
      for (const chunk of [...version.chunks].sort(
        (left, right) => left.chunkIndex - right.chunkIndex,
      )) {
        const index = contentPartIndexByKey.get(
          `${scopedKey(version.workspaceId, version.versionId)}\u0000${chunk.chunkIndex}`,
        );
        if (index === undefined)
          throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem 版本缺少正文分段");
        const part = fileSystem.contents[index];
        if (!part) throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem 正文分段不存在");
        const decoded = await this.#readEncodedPart(
          part,
          "FileSystem 文件正文",
          MAX_FILE_SYSTEM_CONTENT_BYTES,
        );
        if (decoded.bytes !== chunk.bytes || contentHashBytes(decoded.data) !== chunk.hash)
          throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "FileSystem 文件分块校验失败");
        total += decoded.bytes;
        digest.update(decoded.data);
      }
      if (total !== version.bytes || digest.digest("hex") !== version.contentHash)
        throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "FileSystem 文件正文哈希不一致");
    }
    if (contentPartIndexByKey.size !== fileSystem.contents.length)
      throw archiveError(
        400,
        "ARCHIVE_MANIFEST_INVALID",
        "FileSystem 存在未被 catalog 引用的内容分段",
      );
    if (
      catalog.contentParts.length > 0 &&
      catalog.contentParts.length !== contentPartIndexByKey.size
    )
      throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem contentParts 引用闭包不完整");
    const referenceKeys = new Set<string>();
    for (const reference of catalog.references) {
      ensureWorkspace(reference.workspaceId);
      const version = versionById.get(scopedKey(reference.workspaceId, reference.versionId));
      const versionKey = scopedKey(reference.workspaceId, reference.versionId);
      const referenceKey = scopedKey(reference.workspaceId, reference.fileRef);
      const canonicalOwner = canonicalRefs.get(referenceKey);
      if (
        !version ||
        version.fileId !== reference.fileId ||
        version.path !== reference.path ||
        version.generation !== reference.generation
      )
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem reference 无效");
      if (referenceKeys.has(referenceKey))
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem reference 重复");
      if (canonicalOwner !== undefined && canonicalOwner !== versionKey)
        throw archiveError(
          400,
          "ARCHIVE_MANIFEST_INVALID",
          "FileSystem reference 撞 canonical version",
        );
      if (
        reference.fileRef === version.fileRef
          ? reference.aliasOf !== undefined
          : reference.aliasOf !== version.fileRef
      )
        throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem alias 必须指向同一版本");
      referenceKeys.add(referenceKey);
    }
    if (catalog.generation !== null && catalog.generation.length === 0)
      throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", "FileSystem generation 无效");
    // origin 参与校验的范围：客户端把 workspaceId 派生为 origin:<origin>:conversation:<id>，
    // 归档聚合时用 "*"。凡是自称 origin 派生的 id，必须指向本 site 的 origin——
    // 否则同一份 catalog 可以被原样挂到另一个站点下，origin 与 fileSystem 之间没有任何绑定。
    // 非 origin: 前缀的历史/自定义 id 不在此校验范围内（服务端不按这些路径落盘，无穿越后果）。
    const workspaceIds = new Set([
      catalog.workspaceId,
      ...catalog.entries.map((entry) => entry.workspaceId),
      ...catalog.versions.map((version) => version.workspaceId),
      ...catalog.references.map((reference) => reference.workspaceId),
      ...catalog.contentParts.map((part) => part.workspaceId),
    ]);
    const originPrefix = `origin:${origin}:`;
    for (const workspaceId of workspaceIds) {
      if (!workspaceId.startsWith("origin:")) continue;
      if (workspaceId.startsWith(originPrefix)) continue;
      throw archiveError(
        400,
        "ARCHIVE_MANIFEST_INVALID",
        `FileSystem workspace 不属于站点来源 ${origin}`,
      );
    }
  }

  async #readEncodedPart(
    part: ArchiveManifest["globals"],
    label: string,
    maxBytes?: number,
  ): Promise<{ bytes: number; data: Buffer }> {
    const serialized = await this.#readPartRaw(part, label, MAX_FILE_SYSTEM_CATALOG_BYTES);
    let payload: ReturnType<typeof ArchiveFilePayloadSchema.parse>;
    try {
      payload = ArchiveFilePayloadSchema.parse(JSON.parse(serialized));
    } catch {
      throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", `${label} payload 无效`);
    }
    const data = Buffer.from(payload.data, "base64");
    if (data.toString("base64") !== payload.data)
      throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", `${label} base64 非规范编码`);
    if (maxBytes !== undefined && data.byteLength > maxBytes)
      throw archiveError(400, "ARCHIVE_LIMIT_EXCEEDED", `${label} 超过容量上限`);
    return { bytes: data.byteLength, data };
  }

  async #readPartText(
    part: ArchiveManifest["globals"],
    label: string,
    maxBytes?: number,
  ): Promise<string> {
    const text = await this.#readPartRaw(part, label, maxBytes);
    return text;
  }

  async #readPartRaw(
    part: ArchiveManifest["globals"],
    label: string,
    maxBytes?: number,
  ): Promise<string> {
    const referencedBytes = part.chunks.reduce((total, chunk) => total + chunk.bytes, 0);
    if (referencedBytes !== part.bytes)
      throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", `${label} 分块声明与总字节数不一致`);
    if (
      maxBytes !== undefined &&
      (part.bytes > maxBytes || part.chunks.length > MAX_FILE_SYSTEM_CATALOG_ENTRIES)
    )
      throw archiveError(400, "ARCHIVE_MANIFEST_INVALID", `${label} 超过容量上限`);
    let bytes = 0;
    const values: string[] = [];
    for (const reference of part.chunks) {
      try {
        const chunk = await this.#readChunk(reference.hash);
        if (chunk.bytes !== reference.bytes)
          throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", `${label} 分块字节数不一致`);
        values.push(chunk.data);
        bytes += chunk.bytes;
        if (maxBytes !== undefined && bytes > maxBytes)
          throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", `${label} 超过容量上限`);
      } catch (error) {
        if (error instanceof AppError && error.code === "ARCHIVE_CHUNK_MISSING")
          throw archiveError(409, "ARCHIVE_CHUNK_MISSING", `${label} 引用的归档块不存在`);
        if (error instanceof AppError && error.code === "ARCHIVE_CHUNK_CORRUPT")
          throw archiveError(409, "ARCHIVE_CHUNK_CORRUPT", `${label} 引用的归档块已损坏`);
        throw error;
      }
    }
    if (bytes !== part.bytes)
      throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", `${label} 字节数校验失败`);
    return values.join("");
  }

  async #findSnapshotFile(id: string): Promise<SnapshotFileEntry | null> {
    return (await this.#listSnapshotFiles()).find((entry) => entry.id === id) ?? null;
  }

  async #readSnapshotEntries(entries: readonly SnapshotFileEntry[]): Promise<SnapshotRecord[]> {
    const records: SnapshotRecord[] = [];
    for (const entry of entries) {
      const manifest = await this.#readSnapshot(entry);
      if (manifest.createdAt !== entry.createdAt) {
        throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "归档快照文件名与内容不一致");
      }
      this.#assertPartReferences(manifest);
      this.#assertSnapshotLimits(manifest);
      records.push(this.#snapshotRecord(entry, manifest));
    }
    return records;
  }

  #snapshotRecord(
    entry: SnapshotFileEntry,
    manifest: ArchiveManifest,
    manifestBytes?: number,
  ): SnapshotRecord {
    return {
      entry,
      manifest,
      manifestBytes: manifestBytes ?? Buffer.byteLength(JSON.stringify(manifest), "utf8"),
      referencedBytes: this.#parts(manifest).reduce((sum, part) => sum + part.bytes, 0),
    };
  }

  #selectRetainedSnapshots(records: readonly SnapshotRecord[]): SnapshotRecord[] {
    const sorted = [...records].sort(
      (left, right) =>
        right.entry.createdAt - left.entry.createdAt || right.entry.id.localeCompare(left.entry.id),
    );
    const kept: SnapshotRecord[] = [];
    let retainedBytes = 0;
    for (const record of sorted) {
      const logicalBytes = record.manifestBytes + record.referencedBytes;
      if (this.#limits.retentionCount > 0 && kept.length >= this.#limits.retentionCount) continue;
      if (
        this.#limits.retentionBytes > 0 &&
        retainedBytes + logicalBytes > this.#limits.retentionBytes
      )
        continue;
      kept.push(record);
      retainedBytes += logicalBytes;
    }
    return kept;
  }

  async #toSummary(manifest: ArchiveManifest): Promise<ArchiveSnapshotSummary> {
    const parts = this.#parts(manifest);
    let fileCount = 0;
    for (const site of manifest.sites) {
      if (!site.fileSystem) continue;
      const text = await this.#readPartText(
        site.fileSystem.catalog,
        "FileSystem catalog",
        MAX_FILE_SYSTEM_CATALOG_BYTES,
      );
      try {
        fileCount += ArchiveFileSystemCatalogSchema.parse(JSON.parse(text)).entries.length;
      } catch {
        throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "FileSystem catalog schema 无效");
      }
    }
    return {
      app: "web-assist-archive",
      version: manifest.version,
      id: manifest.id,
      createdAt: manifest.createdAt,
      device: { ...manifest.device },
      siteCount: manifest.sites.length,
      knownOriginCount: manifest.coverage.knownOrigins.length,
      missingOriginCount: manifest.coverage.missingOrigins.length,
      totalChunks: parts.reduce((sum, part) => sum + part.chunks.length, 0),
      totalBytes: parts.reduce((sum, part) => sum + part.bytes, 0),
      fileSystemBytes: manifest.sites.reduce(
        (total, site) =>
          total +
          (site.fileSystem?.catalog.bytes ?? 0) +
          (site.fileSystem?.contents.reduce((sum, part) => sum + part.bytes, 0) ?? 0),
        0,
      ),
      fileCount,
    };
  }

  async #maintainInternal(): Promise<void> {
    const records = await this.#readSnapshotEntries(await this.#listSnapshotFiles());
    const retained = this.#selectRetainedSnapshots(records);
    const retainedIds = new Set(retained.map((record) => record.manifest.id));

    for (const record of records) {
      if (!retainedIds.has(record.manifest.id)) {
        await fs.promises.unlink(path.join(this.#snapshotDirectory(), record.entry.name));
        this.#adjustArchiveBytes(-record.manifestBytes);
      }
    }

    const referenced = this.#referencedHashes(retained.map((record) => record.manifest));
    const chunks = await this.#listChunkFiles();
    const chunkHashes = new Set(chunks.map((chunk) => chunk.hash));
    for (const chunk of chunks) {
      const marker = this.#orphanMarkerFile(chunk.hash);
      if (referenced.has(chunk.hash)) {
        await this.#unlinkIfPresent(marker);
        continue;
      }
      let markerStat: fs.Stats;
      try {
        markerStat = await fs.promises.stat(marker);
      } catch (error) {
        if (!isNodeError(error) || error.code !== "ENOENT") throw error;
        await fs.promises
          .writeFile(marker, "", { flag: "wx", mode: 0o600 })
          .catch((writeError: unknown) => {
            if (!isNodeError(writeError) || writeError.code !== "EEXIST") throw writeError;
          });
        continue;
      }
      if (Date.now() - markerStat.mtimeMs < ARCHIVE_ORPHAN_GRACE_MS) continue;
      await fs.promises.unlink(chunk.file);
      this.#adjustArchiveBytes(-chunk.bytes);
      await this.#unlinkIfPresent(marker);
    }

    const markerEntries = await fs.promises.readdir(this.#orphanDirectory(), {
      withFileTypes: true,
    });
    for (const entry of markerEntries) {
      if (
        entry.isFile() &&
        ARCHIVE_CHUNK_NAME_PATTERN.test(entry.name) &&
        !chunkHashes.has(entry.name)
      ) {
        await this.#unlinkIfPresent(path.join(this.#orphanDirectory(), entry.name));
      }
    }
  }

  async #listChunkFiles(): Promise<ArchiveChunkFile[]> {
    const directory = path.join(this.#archiveRoot(), "chunks");
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    const chunks: ArchiveChunkFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !ARCHIVE_CHUNK_NAME_PATTERN.test(entry.name)) continue;
      const file = path.join(directory, entry.name);
      chunks.push({ hash: entry.name, file, bytes: (await fs.promises.lstat(file)).size });
    }
    return chunks;
  }

  async #unlinkIfPresent(file: string): Promise<void> {
    await fs.promises.unlink(file).catch((error: unknown) => {
      if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    });
  }

  async #listSnapshotFiles(): Promise<SnapshotFileEntry[]> {
    const entries = await fs.promises
      .readdir(this.#snapshotDirectory(), { withFileTypes: true })
      .catch((error: unknown) => {
        if (isNodeError(error) && error.code === "ENOENT") return [];
        throw error;
      });
    const snapshots: SnapshotFileEntry[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = SNAPSHOT_FILE_PATTERN.exec(entry.name);
      if (!match) continue;
      const createdAt = Number(match[1]);
      const id = match[2];
      if (!Number.isSafeInteger(createdAt) || !id)
        throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "归档快照文件名无效");
      snapshots.push({ id, createdAt, name: entry.name });
    }
    if (new Set(snapshots.map((entry) => entry.id)).size !== snapshots.length)
      throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "归档快照标识重复");
    return snapshots.sort(
      (left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id),
    );
  }

  async #readSnapshot(entry: SnapshotFileEntry): Promise<ArchiveManifest> {
    try {
      const manifest = this.#parseSnapshot(
        await fs.promises.readFile(path.join(this.#snapshotDirectory(), entry.name), "utf8"),
      );
      if (manifest.id !== entry.id)
        throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "归档快照标识不一致");
      return manifest;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT")
        throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "归档快照文件不存在");
      throw error;
    }
  }

  #parseSnapshot(serialized: string): ArchiveManifest {
    try {
      return ArchiveManifestSchema.parse(JSON.parse(serialized));
    } catch {
      throw archiveError(409, "ARCHIVE_SNAPSHOT_CORRUPT", "归档快照内容无效");
    }
  }
}
