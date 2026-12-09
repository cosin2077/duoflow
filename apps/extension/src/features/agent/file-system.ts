import { estimateTextTokens } from "@duoflow/agent-core";
import { domainError, type PageTarget } from "@duoflow/contracts";
import Dexie from "dexie";
import type {
  DuoFlowDatabase,
  FileSystemChunkRecord,
  FileSystemEntryRecord,
  FileSystemOperationRecord,
  FileSystemVersionRecord,
} from "../../platform/storage/database";
import { fileContentType, validateFileText } from "./file-content-type";

const CHUNK_BYTES = 256 * 1024;
export const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_WORKSPACE_BYTES = 64 * 1024 * 1024;
const MAX_ORIGIN_BYTES = 128 * 1024 * 1024;
const MAX_PATH = 1_024;
const DEFAULT_TOOL_OUTPUT_TOKENS = 6_000;
const MAX_TOOL_OUTPUT_TOKENS = 16_000;
const DEFAULT_READ_BYTES = 64 * 1024;
const MAX_READ_BYTES = 8 * 1024 * 1024;

function toolOutputTokenBudget(value: unknown, requestedChars?: unknown): number {
  const requested = Number(value);
  if (Number.isFinite(requested) && requested > 0) {
    return Math.min(MAX_TOOL_OUTPUT_TOKENS, Math.max(1, Math.floor(requested)));
  }
  const chars = Number(requestedChars);
  if (Number.isFinite(chars) && chars > DEFAULT_TOOL_OUTPUT_TOKENS) {
    return Math.min(MAX_TOOL_OUTPUT_TOKENS, Math.ceil(chars));
  }
  return DEFAULT_TOOL_OUTPUT_TOKENS;
}

function boundedReadPrefixLength(
  value: string,
  maxChars: number,
  maxOutputTokens: number,
  maxBytes: number,
): number {
  const encoder = new TextEncoder();
  const codePoints = Array.from(value.slice(0, maxChars));
  let lower = 0;
  let upper = codePoints.length;
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    const prefix = codePoints.slice(0, middle).join("");
    if (
      estimateTextTokens(prefix) <= maxOutputTokens &&
      encoder.encode(prefix).byteLength <= maxBytes
    ) {
      lower = middle;
    } else {
      upper = middle - 1;
    }
  }
  return codePoints.slice(0, lower).join("").length;
}

export type FileContext = {
  workspaceId?: string;
  ownerConvId?: string;
  generation?: string;
  allowedFileRefs?: readonly string[] | Set<string>;
  operationId?: string;
  provenance?: { runId: string; callId: string; taskCycleId?: string };
  verifyLease?: () => Promise<boolean>;
  verifyWriteLease?: () => Promise<boolean>;
  signal?: AbortSignal;
  target?: PageTarget;
};

export type FileRange = {
  offset?: number;
  limit?: number;
  startLine?: number;
  endLine?: number;
  tailLines?: number;
};

export type FileSourceRef = {
  kind: string;
  fileRef?: string;
  ref?: string;
  id?: string;
  path?: string;
  range?: FileRange;
};

export type FileEdit = {
  find?: string;
  oldText?: string;
  replacement?: string;
  newText?: string;
  text?: string;
  replaceAll?: boolean;
};

export type FileAction =
  | { action: "info" }
  | { action: "list"; path?: string; limit?: number; cursor?: string; recursive?: boolean }
  | { action: "stat"; path?: string; fileRef?: string }
  | {
      action: "read";
      path?: string;
      fileRef?: string;
      range?: FileRange;
      cursor?: string;
      maxChars?: number;
      maxBytes?: number;
      maxMs?: number;
      maxOutputTokens?: number;
      encoding?: "utf-8" | "utf8";
    }
  | {
      action: "search";
      path?: string;
      fileRef?: string;
      query: string;
      limit?: number;
      cursor?: string;
      caseSensitive?: boolean;
      maxBytes?: number;
      maxMs?: number;
      maxOutputTokens?: number;
    }
  | {
      action: "write";
      path: string;
      content?: string | Uint8Array | ArrayBuffer | Blob;
      contentType?: string;
      encoding?: "utf-8" | "utf8";
      sourceRef?: FileSourceRef;
      mode?: "create" | "replace";
      expectedRevision?: string;
    }
  | {
      action: "append";
      path: string;
      content?: string;
      sourceRef?: FileSourceRef;
      expectedRevision?: string;
    }
  | {
      action: "edit";
      path: string;
      edits: FileEdit[];
      expectedRevision?: string;
    }
  | { action: "remove"; path?: string; paths?: string[]; expectedRevision?: string };

export interface FileSystemFile {
  fileId: string;
  fileRef: string;
  path: string;
  contentType: string;
  encoding: "utf-8" | "binary";
  bytes: number;
  contentHash: string;
  revision: string;
  updatedAt: number;
}

export interface FileSystemDirectory {
  type: "directory";
  path: string;
  updatedAt: number;
}

export type FileSystemListEntry =
  | (FileSystemFile & { type: "file"; deleted: false })
  | FileSystemDirectory;

export interface FileSystemServiceOptions {
  now?: () => number;
  makeId?: (prefix: string) => string;
  hash?: (bytes: Uint8Array) => Promise<string>;
  assertWritable?: (context: FileContext) => void | Promise<void>;
  resolveSource?: (
    sourceRef: FileSourceRef,
    context: FileContext,
  ) => Promise<{ content: string | Uint8Array | ArrayBuffer | Blob; contentType?: string }>;
}

export interface FileSystemArchiveCatalog {
  schemaVersion: 1;
  scope: "local-origin";
  storageKind: "browser-indexeddb";
  workspaceId: "*";
  generations: Record<string, string | null>;
  bytes: number;
  entries: FileSystemEntryRecord[];
  versions: FileSystemVersionRecord[];
  references: never[];
  contentParts: Array<{
    partId: string;
    workspaceId: string;
    path: string;
    versionId: string;
    fileRef: string;
    chunkIndex: number;
    bytes: number;
    hash: string;
  }>;
}

export interface FileSystemArchive {
  catalog: FileSystemArchiveCatalog;
  contents: Array<{ encoding: "base64"; data: string }>;
}

export interface FileSystemArchiveExportOptions {
  origins?: readonly string[];
}

function fsError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function pathValue(value: unknown, directory = false): string {
  if (
    typeof value !== "string" ||
    value.length > MAX_PATH ||
    value.includes("\\") ||
    value.includes("\0")
  )
    throw fsError("file_path_invalid", "FileSystem path 必须是安全的相对路径");
  const normalized = directory ? value.replace(/\/+$/u, "") : value;
  if (!normalized && directory) return "";
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw fsError("file_path_invalid", "FileSystem path 必须是安全的相对路径");
  return normalized;
}

function contextValue(
  context: FileContext,
): Required<Pick<FileContext, "workspaceId">> & FileContext {
  if (
    typeof context.workspaceId !== "string" ||
    !context.workspaceId ||
    context.workspaceId.length > 512
  )
    throw fsError("file_scope_denied", "必须由宿主提供受限 workspaceId");
  return context as Required<Pick<FileContext, "workspaceId">> & FileContext;
}

function fileRefAllowed(context: FileContext, fileRef: string): boolean {
  if (context.allowedFileRefs === undefined) return true;
  return context.allowedFileRefs instanceof Set
    ? context.allowedFileRefs.has(fileRef)
    : context.allowedFileRefs.includes(fileRef);
}

function assertSignal(signal?: AbortSignal): void {
  if (signal?.aborted) throw fsError("cancelled", "FileSystem 操作已取消");
}

function idFactory(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

async function fingerprintBytes(
  bytes: Uint8Array,
): Promise<{ byteLength: number; sha256: string }> {
  const input = new Uint8Array<ArrayBuffer>(new ArrayBuffer(bytes.byteLength));
  input.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return {
    byteLength: bytes.byteLength,
    sha256: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    ),
  };
}

async function fingerprintValue(value: unknown): Promise<unknown> {
  if (value instanceof Uint8Array) return { __bytes: await fingerprintBytes(value) };
  if (value instanceof ArrayBuffer)
    return { __bytes: await fingerprintBytes(new Uint8Array(value)) };
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return {
      __blob: {
        size: value.size,
        type: value.type,
        ...(await fingerprintBytes(new Uint8Array(await value.arrayBuffer()))),
      },
    };
  }
  if (Array.isArray(value)) return Promise.all(value.map(fingerprintValue));
  if (value && typeof value === "object") {
    const entries = await Promise.all(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(async ([key, child]) => [key, await fingerprintValue(child)] as const),
    );
    return Object.fromEntries(entries);
  }
  return value;
}

async function actionFingerprint(action: FileAction): Promise<string> {
  const digest = await fingerprintBytes(
    new TextEncoder().encode(JSON.stringify(await fingerprintValue(action))),
  );
  return `sha256:${digest.sha256}`;
}

function encodeCursor(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeCursor(value: string): Record<string, unknown> {
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const decoded = JSON.parse(new TextDecoder().decode(bytes));
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded))
      throw new Error("invalid");
    return decoded as Record<string, unknown>;
  } catch {
    throw fsError("cursor_invalid", "FileSystem cursor 无效");
  }
}

async function digest(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const nodeBuffer = (globalThis as unknown as { Buffer?: { from(value: Uint8Array): unknown } })
    .Buffer;
  const source = nodeBuffer?.from ? nodeBuffer.from(copy) : copy.buffer;
  const value = await crypto.subtle.digest("SHA-256", source as BufferSource);
  return Array.from(new Uint8Array(value), (item) => item.toString(16).padStart(2, "0")).join("");
}

function bytesOf(value: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  return new Uint8Array(value);
}

function archiveOrigin(workspaceId: string): string | undefined {
  const match = /^origin:(https?:\/\/.*):conversation:/u.exec(workspaceId);
  return match?.[1];
}

export function normalizeFileSystemSiteOrigin(
  site?: string,
  options?: { strict?: boolean },
): string {
  const raw = (site ?? "").trim();
  if (!raw || raw === "about:blank") return "about:blank";
  try {
    const url = new URL(raw);
    if (url.username || url.password) {
      throw new Error("invalid origin");
    }
    if (["http:", "https:", "chrome-extension:"].includes(url.protocol)) {
      return url.origin;
    }
    if (url.protocol === "file:") return "file:";
    if (url.protocol === "about:") return "about:blank";
    throw new Error("unsupported protocol");
  } catch {
    if (options?.strict) {
      throw domainError("PERMISSION_DENIED", "FileSystem 站点标识无效");
    }
    return raw;
  }
}

export function conversationFileSystemWorkspaceId(
  conversationId: string | undefined,
  site?: string,
  options?: { strict?: boolean },
): string {
  const normalizedConversationId = conversationId?.trim();
  if (!normalizedConversationId) {
    throw domainError("PERMISSION_DENIED", "FileSystem 必须绑定当前会话");
  }
  const origin = normalizeFileSystemSiteOrigin(site, options);
  return `origin:${origin}:conversation:${normalizedConversationId}`;
}

function assertArchiveRestoreQuota(
  incoming: readonly FileSystemVersionRecord[],
  existing: readonly FileSystemVersionRecord[],
  replacedWorkspaces: ReadonlySet<string>,
): void {
  const incomingWorkspaceBytes = new Map<string, number>();
  const incomingOriginBytes = new Map<string, number>();
  for (const version of incoming) {
    const bytes = Number(version.bytes);
    const origin = archiveOrigin(version.workspaceId);
    if (!Number.isSafeInteger(bytes) || bytes < 0 || origin === undefined) {
      throw fsError("archive_invalid", "FileSystem 归档工作区或字节数无效");
    }
    const workspaceBytes = (incomingWorkspaceBytes.get(version.workspaceId) ?? 0) + bytes;
    if (workspaceBytes > MAX_WORKSPACE_BYTES) {
      throw fsError("storage_quota_exceeded", "恢复后的工作区超过 FileSystem 配额");
    }
    incomingWorkspaceBytes.set(version.workspaceId, workspaceBytes);
    incomingOriginBytes.set(origin, (incomingOriginBytes.get(origin) ?? 0) + bytes);
  }

  const untouchedOriginBytes = new Map<string, number>();
  for (const version of existing) {
    if (replacedWorkspaces.has(version.workspaceId)) continue;
    const origin = archiveOrigin(version.workspaceId);
    if (origin === undefined) continue;
    untouchedOriginBytes.set(
      origin,
      (untouchedOriginBytes.get(origin) ?? 0) + Number(version.bytes || 0),
    );
  }
  for (const [origin, incomingBytes] of incomingOriginBytes) {
    if (incomingBytes + (untouchedOriginBytes.get(origin) ?? 0) > MAX_ORIGIN_BYTES) {
      throw fsError("storage_quota_exceeded", "恢复后的来源超过 FileSystem 配额");
    }
  }
}

function encodeBase64(value: Uint8Array): string {
  if (typeof btoa === "function") {
    const CHUNK_SIZE = 0x8000;
    const chunks: string[] = [];
    for (let offset = 0; offset < value.length; offset += CHUNK_SIZE) {
      chunks.push(String.fromCharCode(...value.subarray(offset, offset + CHUNK_SIZE)));
    }
    return btoa(chunks.join(""));
  }
  const buffer = (
    globalThis as unknown as {
      Buffer?: { from(input: Uint8Array): { toString(encoding?: string): string } };
    }
  ).Buffer;
  if (buffer) return buffer.from(value).toString("base64");
  throw fsError("storage_unavailable", "当前运行时不支持 base64 编码");
}

function decodeBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(value) || value.length % 4 !== 0)
    throw fsError("archive_invalid", "FileSystem 归档正文 base64 无效");
  if (typeof atob === "function") {
    const binary = atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }
  const buffer = (
    globalThis as unknown as { Buffer?: { from(input: string, encoding: string): Uint8Array } }
  ).Buffer;
  if (buffer) return new Uint8Array(buffer.from(value, "base64"));
  throw fsError("storage_unavailable", "当前运行时不支持 base64 解码");
}

function metadata(version: FileSystemVersionRecord): FileSystemFile {
  return {
    fileId: version.fileId,
    fileRef: version.fileRef,
    path: version.path,
    contentType: version.contentType,
    encoding: version.encoding,
    bytes: version.bytes,
    contentHash: version.contentHash,
    revision: version.revision,
    updatedAt: version.createdAt,
  };
}

export class FileSystemService {
  private readonly now: () => number;
  private readonly makeId: (prefix: string) => string;

  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly options: FileSystemServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.makeId = options.makeId ?? idFactory;
  }

  /**
   * 0.97.68 及以前版本中 `new URL("about:blank").origin` 返回字符串 `"null"`，
   * 导致纯对话工作区键为 `origin:null:conversation:<id>`；0.97.69 统一为
   * `origin:about:blank:conversation:<id>`。访问同一会话的 `about:blank`
   * 工作区时自动把旧键记录幂等迁入新键，遇到同名活跃文件时保留新文件同时保留旧版本 `fileRef`。
   */
  private async migrateLegacyAboutBlankWorkspaceIfNeeded(workspaceId: string): Promise<void> {
    const prefix = "origin:about:blank:conversation:";
    if (!workspaceId.startsWith(prefix)) return;
    const conversationId = workspaceId.slice(prefix.length);
    if (!conversationId) return;
    const legacyWorkspaceId = `origin:null:conversation:${conversationId}`;
    const [legacyVersionCount, legacyEntryCount] = await Promise.all([
      this.database.fileSystemVersions.where("workspaceId").equals(legacyWorkspaceId).count(),
      this.database.fileSystemEntries.where("workspaceId").equals(legacyWorkspaceId).count(),
    ]);
    if (legacyVersionCount === 0 && legacyEntryCount === 0) return;

    await this.database.transaction(
      "rw",
      this.database.fileSystemEntries,
      this.database.fileSystemVersions,
      this.database.fileSystemChunks,
      this.database.fileSystemOperations,
      async () => {
        const [legacyEntries, legacyVersions, legacyChunks, legacyOps] = await Promise.all([
          this.database.fileSystemEntries.where("workspaceId").equals(legacyWorkspaceId).toArray(),
          this.database.fileSystemVersions.where("workspaceId").equals(legacyWorkspaceId).toArray(),
          this.database.fileSystemChunks.where("workspaceId").equals(legacyWorkspaceId).toArray(),
          this.database.fileSystemOperations
            .where("workspaceId")
            .equals(legacyWorkspaceId)
            .toArray(),
        ]);
        if (legacyEntries.length === 0 && legacyVersions.length === 0) return;

        const existingEntries = await this.database.fileSystemEntries
          .where("workspaceId")
          .equals(workspaceId)
          .toArray();
        const existingEntryByPath = new Map(existingEntries.map((entry) => [entry.path, entry]));
        const existingVersionIds = new Set(
          (
            await this.database.fileSystemVersions
              .where("workspaceId")
              .equals(workspaceId)
              .toArray()
          ).map((version) => version.versionId),
        );
        const existingOpIds = new Set(
          (
            await this.database.fileSystemOperations
              .where("workspaceId")
              .equals(workspaceId)
              .toArray()
          ).map((op) => op.operationId),
        );

        const versionsToPut = legacyVersions
          .filter((version) => !existingVersionIds.has(version.versionId))
          .map((version) => ({ ...version, workspaceId }));
        if (versionsToPut.length > 0) {
          await this.database.fileSystemVersions.bulkPut(versionsToPut);
        }
        const chunksToPut = legacyChunks
          .filter((chunk) => !existingVersionIds.has(chunk.versionId))
          .map((chunk) => ({ ...chunk, workspaceId }));
        if (chunksToPut.length > 0) {
          await this.database.fileSystemChunks.bulkPut(chunksToPut);
        }
        const entriesToPut: FileSystemEntryRecord[] = [];
        for (const entry of legacyEntries) {
          const existing = existingEntryByPath.get(entry.path);
          if (!existing || (existing.deletedAt !== undefined && entry.deletedAt === undefined)) {
            entriesToPut.push({ ...entry, workspaceId });
          }
        }
        if (entriesToPut.length > 0) {
          await this.database.fileSystemEntries.bulkPut(entriesToPut);
        }
        const opsToPut = legacyOps
          .filter((op) => !existingOpIds.has(op.operationId))
          .map((op) => ({ ...op, workspaceId }));
        if (opsToPut.length > 0) {
          await this.database.fileSystemOperations.bulkPut(opsToPut);
        }

        await Promise.all([
          this.database.fileSystemEntries.where("workspaceId").equals(legacyWorkspaceId).delete(),
          this.database.fileSystemVersions.where("workspaceId").equals(legacyWorkspaceId).delete(),
          this.database.fileSystemChunks.where("workspaceId").equals(legacyWorkspaceId).delete(),
          this.database.fileSystemOperations
            .where("workspaceId")
            .equals(legacyWorkspaceId)
            .delete(),
        ]);
      },
    );
  }

  async copyReferencedFiles(
    sourceWorkspaceId: string,
    targetWorkspaceId: string,
    fileRefs: readonly string[],
  ): Promise<{ copiedVersionCount: number; fileRefAliases: Record<string, string> }> {
    const source = contextValue({ workspaceId: sourceWorkspaceId }).workspaceId;
    const target = contextValue({ workspaceId: targetWorkspaceId }).workspaceId;
    if (source === target) throw fsError("file_scope_denied", "分支工作区必须与来源工作区不同");
    await this.migrateLegacyAboutBlankWorkspaceIfNeeded(source);
    const requestedRefs = [...new Set(fileRefs.map((value) => value.trim()).filter(Boolean))];
    if (requestedRefs.length === 0) return { copiedVersionCount: 0, fileRefAliases: {} };

    return this.database.transaction(
      "rw",
      [
        this.database.fileSystemEntries,
        this.database.fileSystemVersions,
        this.database.fileSystemChunks,
        this.database.fileSystemOperations,
      ],
      async () => {
        const [targetEntries, targetVersions, targetChunks, targetOperations] = await Promise.all([
          this.database.fileSystemEntries.where("workspaceId").equals(target).count(),
          this.database.fileSystemVersions.where("workspaceId").equals(target).count(),
          this.database.fileSystemChunks.where("workspaceId").equals(target).count(),
          this.database.fileSystemOperations.where("workspaceId").equals(target).count(),
        ]);
        if (targetEntries + targetVersions + targetChunks + targetOperations > 0) {
          throw fsError("file_workspace_conflict", "分支 FileSystem 工作区已存在数据");
        }

        const sourceVersions = await this.database.fileSystemVersions
          .where("workspaceId")
          .equals(source)
          .toArray();
        const versionsByRef = new Map<string, FileSystemVersionRecord[]>();
        for (const version of sourceVersions) {
          const versions = versionsByRef.get(version.fileRef) ?? [];
          versions.push(version);
          versionsByRef.set(version.fileRef, versions);
        }
        const selectedVersions: FileSystemVersionRecord[] = [];
        for (const fileRef of requestedRefs) {
          const matches = versionsByRef.get(fileRef) ?? [];
          if (matches.length !== 1) {
            throw fsError(
              "file_not_found",
              matches.length === 0 ? "分支引用的文件不存在" : "分支文件引用不唯一",
            );
          }
          const match = matches[0];
          if (!match) throw fsError("file_not_found", "分支引用的文件不存在");
          selectedVersions.push(match);
        }

        const selectedPaths = new Set(selectedVersions.map(({ path }) => path));
        const sourceEntries = await this.database.fileSystemEntries
          .where("workspaceId")
          .equals(source)
          .toArray();
        const copiedEntries = sourceEntries.filter((entry) => selectedPaths.has(entry.path));
        const includedVersionIds = new Set(selectedVersions.map(({ versionId }) => versionId));
        for (const entry of copiedEntries) includedVersionIds.add(entry.currentVersionId);
        const copiedVersions = sourceVersions.filter((version) =>
          includedVersionIds.has(version.versionId),
        );
        if (copiedVersions.length !== includedVersionIds.size) {
          throw fsError("storage_unavailable", "分支文件当前版本记录不完整");
        }

        const sourceChunks = await this.database.fileSystemChunks
          .where("workspaceId")
          .equals(source)
          .toArray();
        const chunksByVersion = new Map<string, FileSystemChunkRecord[]>();
        for (const chunk of sourceChunks) {
          if (!includedVersionIds.has(chunk.versionId)) continue;
          const chunks = chunksByVersion.get(chunk.versionId) ?? [];
          chunks.push(chunk);
          chunksByVersion.set(chunk.versionId, chunks);
        }
        for (const version of copiedVersions) {
          const chunks = (chunksByVersion.get(version.versionId) ?? []).sort(
            (left, right) => left.chunkIndex - right.chunkIndex,
          );
          if (
            !Number.isSafeInteger(version.bytes) ||
            version.bytes < 0 ||
            version.bytes > MAX_FILE_BYTES ||
            chunks.length !== version.chunks.length
          ) {
            throw fsError("storage_unavailable", "分支文件正文分块不完整");
          }
          const content = new Uint8Array(version.bytes);
          let offset = 0;
          for (const [index, chunk] of chunks.entries()) {
            const descriptor = version.chunks[index];
            const bytes = new Uint8Array(chunk.bytes);
            if (
              !descriptor ||
              chunk.chunkIndex !== descriptor.chunkIndex ||
              bytes.byteLength !== descriptor.bytes ||
              bytes.byteLength > content.byteLength - offset
            ) {
              throw fsError("storage_unavailable", "分支文件正文分块不完整");
            }
            if ((await Dexie.waitFor(this.hash(bytes))) !== descriptor.hash) {
              throw fsError("storage_unavailable", "分支文件正文分块校验失败");
            }
            content.set(bytes, offset);
            offset += bytes.byteLength;
          }
          if (
            offset !== version.bytes ||
            (await Dexie.waitFor(this.hash(content))) !== version.contentHash
          ) {
            throw fsError("storage_unavailable", "分支文件正文 hash 校验失败");
          }
        }

        const allVersions = await this.database.fileSystemVersions.toArray();
        const incomingBytes = copiedVersions.reduce((sum, version) => sum + version.bytes, 0);
        if (incomingBytes > MAX_WORKSPACE_BYTES) {
          throw fsError("storage_quota_exceeded", "分支 FileSystem 工作区配额不足");
        }
        const origin = archiveOrigin(target);
        if (origin !== undefined) {
          const currentOriginBytes = allVersions
            .filter((version) => archiveOrigin(version.workspaceId) === origin)
            .reduce((sum, version) => sum + version.bytes, 0);
          if (currentOriginBytes + incomingBytes > MAX_ORIGIN_BYTES) {
            throw fsError("storage_quota_exceeded", "分支 FileSystem 来源配额不足");
          }
        }

        const reservedFileRefs = new Set(sourceVersions.map(({ fileRef }) => fileRef));
        const fileRefAliases = new Map<string, string>();
        const generatedFileRefs = new Set<string>();
        for (const version of copiedVersions) {
          let copiedFileRef: string | undefined;
          for (let attempt = 0; attempt < 8; attempt += 1) {
            const candidate = this.makeId("fileRef").trim();
            if (
              candidate &&
              !reservedFileRefs.has(candidate) &&
              !generatedFileRefs.has(candidate)
            ) {
              copiedFileRef = candidate;
              break;
            }
          }
          if (!copiedFileRef) {
            throw fsError("storage_unavailable", "无法为分支文件生成独立引用");
          }
          fileRefAliases.set(version.fileRef, copiedFileRef);
          generatedFileRefs.add(copiedFileRef);
        }
        const remappedVersions = copiedVersions.map((version) => {
          const fileRef = fileRefAliases.get(version.fileRef);
          if (!fileRef) throw fsError("storage_unavailable", "分支文件引用缺失");
          return { ...version, workspaceId: target, fileRef };
        });
        const remappedEntries = copiedEntries.map((entry) => {
          const currentFileRef = fileRefAliases.get(entry.currentFileRef);
          if (!currentFileRef) {
            throw fsError("storage_unavailable", "分支文件当前引用缺失");
          }
          return { ...entry, workspaceId: target, currentFileRef };
        });

        await this.database.fileSystemVersions.bulkPut(remappedVersions);
        await this.database.fileSystemChunks.bulkPut(
          sourceChunks
            .filter((chunk) => includedVersionIds.has(chunk.versionId))
            .map((chunk) => ({ ...chunk, workspaceId: target })),
        );
        await this.database.fileSystemEntries.bulkPut(remappedEntries);
        return {
          copiedVersionCount: copiedVersions.length,
          fileRefAliases: Object.fromEntries(fileRefAliases),
        };
      },
    );
  }

  private async hash(bytes: Uint8Array): Promise<string> {
    return this.options.hash ? this.options.hash(bytes) : digest(bytes);
  }

  private assertAllowed(context: FileContext, fileRef: string): void {
    if (!fileRefAllowed(context, fileRef))
      throw fsError("file_scope_denied", "文件引用不在当前调用授权范围内");
  }

  private async versionFor(
    input: { path?: string; fileRef?: string },
    context: FileContext,
  ): Promise<FileSystemVersionRecord> {
    const ctx = contextValue(context);
    if ((input.path === undefined) === (input.fileRef === undefined))
      throw fsError("invalid_arguments", "path 与 fileRef 必须二选一");
    if (input.fileRef !== undefined) {
      this.assertAllowed(ctx, input.fileRef);
      const version = await this.database.fileSystemVersions
        .where("[workspaceId+fileRef]")
        .equals([ctx.workspaceId, input.fileRef])
        .first();
      if (!version) throw fsError("file_not_found", "文件引用不存在");
      return version;
    }
    const path = pathValue(input.path);
    const entry = await this.database.fileSystemEntries.get([ctx.workspaceId, path]);
    if (!entry || entry.deletedAt) throw fsError("file_not_found", "文件不存在");
    const version = await this.database.fileSystemVersions.get([
      ctx.workspaceId,
      entry.currentVersionId,
    ]);
    if (!version) throw fsError("file_not_found", "文件版本不存在");
    this.assertAllowed(ctx, version.fileRef);
    return version;
  }

  private async readBytes(
    version: FileSystemVersionRecord,
    context: FileContext,
  ): Promise<Uint8Array> {
    const chunks = await this.database.fileSystemChunks
      .where("[workspaceId+versionId]")
      .equals([contextValue(context).workspaceId, version.versionId])
      .sortBy("chunkIndex");
    const output = new Uint8Array(version.bytes);
    let offset = 0;
    for (const chunk of chunks) {
      assertSignal(context.signal);
      output.set(new Uint8Array(chunk.bytes), offset);
      offset += chunk.bytes.byteLength;
    }
    if (offset !== version.bytes) throw fsError("storage_unavailable", "文件正文分块不完整");
    return output;
  }

  private async readChunkRange(
    version: FileSystemVersionRecord,
    startChunkIndex: number,
    endChunkIndex: number,
    context: FileContext,
  ): Promise<Uint8Array> {
    const workspaceId = contextValue(context).workspaceId;
    const chunks = await this.database.fileSystemChunks
      .where("[workspaceId+versionId+chunkIndex]")
      .between(
        [workspaceId, version.versionId, startChunkIndex],
        [workspaceId, version.versionId, endChunkIndex],
        true,
        true,
      )
      .sortBy("chunkIndex");
    const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.bytes.byteLength, 0);
    const output = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      assertSignal(context.signal);
      output.set(new Uint8Array(chunk.bytes), offset);
      offset += chunk.bytes.byteLength;
    }
    return output;
  }

  private async textFor(
    version: FileSystemVersionRecord,
    context: FileContext,
  ): Promise<string | null> {
    if (version.encoding !== "utf-8") return null;
    return new TextDecoder().decode(await this.readBytes(version, context));
  }

  private applySourceRange(
    payload: { content: string | Uint8Array | ArrayBuffer | Blob; contentType?: string },
    range: FileRange | undefined,
  ): { content: string | Uint8Array | ArrayBuffer | Blob; contentType?: string } {
    if (!range) return payload;
    const hasRangeConstraint =
      range.tailLines !== undefined ||
      range.startLine !== undefined ||
      range.endLine !== undefined ||
      range.offset !== undefined ||
      range.limit !== undefined;
    if (!hasRangeConstraint) return payload;
    if (typeof payload.content !== "string") {
      throw fsError("file_not_text", "sourceRef.range 仅支持 UTF-8 文本来源");
    }
    const text = payload.content;
    if (range.tailLines !== undefined) {
      if (!Number.isSafeInteger(range.tailLines) || range.tailLines < 1) {
        throw fsError("range_invalid", "tailLines 必须为正整数");
      }
      const rawLines = text.split("\n");
      const hasTrailingNewline = text.endsWith("\n");
      const logicalLines = hasTrailingNewline ? rawLines.slice(0, -1) : rawLines;
      const sliceStart = Math.max(0, logicalLines.length - range.tailLines);
      const tail = logicalLines.slice(sliceStart).join("\n") + (hasTrailingNewline ? "\n" : "");
      return {
        ...payload,
        content: range.limit !== undefined ? tail.slice(0, range.limit) : tail,
      };
    }
    if (range.startLine !== undefined || range.endLine !== undefined) {
      const startLine = range.startLine ?? 1;
      const endLine =
        range.endLine ??
        (range.limit !== undefined && Number.isSafeInteger(range.limit) && range.limit >= 1
          ? startLine + range.limit - 1
          : startLine);
      if (
        !Number.isSafeInteger(startLine) ||
        startLine < 1 ||
        !Number.isSafeInteger(endLine) ||
        endLine < startLine
      ) {
        throw fsError("range_invalid", "行范围无效");
      }
      const lines = text.split("\n");
      if (startLine > lines.length) throw fsError("range_invalid", "startLine 超出文件行数");
      const requestedEnd = Math.min(endLine, lines.length);
      return {
        ...payload,
        content: lines.slice(startLine - 1, requestedEnd).join("\n"),
      };
    }
    const offset = range.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) {
      throw fsError("range_invalid", "UTF-16 offset 无效");
    }
    return {
      ...payload,
      content:
        range.limit !== undefined ? text.slice(offset, offset + range.limit) : text.slice(offset),
    };
  }

  private async sourcePayload(
    sourceRef: FileSourceRef,
    context: FileContext,
  ): Promise<{ content: string | Uint8Array | ArrayBuffer | Blob; contentType?: string }> {
    const kind = sourceRef.kind.toLocaleLowerCase();
    if (["local", "local_file", "file", "file_version"].includes(kind)) {
      const resolvedRef = sourceRef.fileRef ?? sourceRef.ref ?? sourceRef.id;
      const version = await this.versionFor(
        resolvedRef !== undefined
          ? { fileRef: resolvedRef }
          : sourceRef.path !== undefined
            ? { path: sourceRef.path }
            : {},
        context,
      );
      const bytes = await this.readBytes(version, context);
      return this.applySourceRange(
        {
          content: version.encoding === "utf-8" ? new TextDecoder().decode(bytes) : bytes,
          contentType: version.contentType,
        },
        sourceRef.range,
      );
    }
    if (!this.options.resolveSource)
      throw fsError("file_source_denied", "sourceRef 未被宿主授权解析");
    const resolved = await this.options.resolveSource(sourceRef, context);
    if (sourceRef.range && resolved.content instanceof Blob) {
      const decoded = new TextDecoder().decode(await resolved.content.arrayBuffer());
      return this.applySourceRange({ ...resolved, content: decoded }, sourceRef.range);
    }
    return this.applySourceRange(resolved, sourceRef.range);
  }

  async info(context: FileContext) {
    const ctx = contextValue(context);
    await this.migrateLegacyAboutBlankWorkspaceIfNeeded(ctx.workspaceId);
    const versions = await this.database.fileSystemVersions
      .where("workspaceId")
      .equals(ctx.workspaceId)
      .toArray();
    const entries = (
      await this.database.fileSystemEntries.where("workspaceId").equals(ctx.workspaceId).toArray()
    ).filter((entry) => !entry.deletedAt);
    const versionById = new Map(versions.map((version) => [version.versionId, version]));
    const activeBytes = entries
      .filter((entry) => !entry.path.startsWith("artifacts/tool-results/"))
      .reduce((sum, entry) => sum + (versionById.get(entry.currentVersionId)?.bytes ?? 0), 0);
    return {
      workspaceId: ctx.workspaceId,
      entries: entries.length,
      versions: versions.length,
      usage: {
        workspaceBytes: versions.reduce((sum, version) => sum + version.bytes, 0),
        activeBytes,
      },
    };
  }

  async listWorkspacesForOrigin(
    originInput: string,
    options: { workspaceId?: string; limit?: number; cursor?: string } = {},
  ) {
    let origin: string;
    const rawOrigin = originInput.trim();
    if (rawOrigin === "about:blank" || rawOrigin === "file:") {
      origin = rawOrigin;
    } else {
      try {
        const url = new URL(rawOrigin);
        if (url.username || url.password) {
          throw new Error("invalid origin");
        }
        if (["http:", "https:", "chrome-extension:"].includes(url.protocol)) {
          origin = url.origin;
        } else if (url.protocol === "file:") {
          origin = "file:";
        } else if (url.protocol === "about:") {
          origin = "about:blank";
        } else {
          throw new Error("invalid origin");
        }
      } catch {
        throw fsError("file_scope_denied", "工作区目录站点标识无效");
      }
    }

    const prefix = `origin:${origin}:conversation:`;
    const exactWorkspaceId = options.workspaceId?.trim() ?? "";
    if (
      exactWorkspaceId &&
      (exactWorkspaceId.length > 512 || !exactWorkspaceId.startsWith(prefix))
    ) {
      throw fsError("file_scope_denied", "工作区不存在或不在当前站点目录中");
    }
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw fsError("list_invalid", "workspace limit 必须为 1..100");
    }
    if (exactWorkspaceId && options.cursor) {
      throw fsError("list_invalid", "精确工作区查询不接受 cursor");
    }
    let after = "";
    if (options.cursor) {
      const cursor = decodeCursor(options.cursor);
      if (cursor.kind !== "workspaces" || cursor.origin !== origin) {
        throw fsError("cursor_invalid", "workspace cursor 与当前站点不匹配");
      }
      after = typeof cursor.after === "string" ? cursor.after : "";
    }

    const snapshot = await this.database.transaction(
      "r",
      this.database.fileSystemEntries,
      this.database.fileSystemVersions,
      async () => {
        const entriesQuery = this.database.fileSystemEntries.where("workspaceId");
        const versionsQuery = this.database.fileSystemVersions.where("workspaceId");
        const [entries, versions] = await Promise.all([
          exactWorkspaceId
            ? entriesQuery.equals(exactWorkspaceId).toArray()
            : entriesQuery.startsWith(prefix).toArray(),
          exactWorkspaceId
            ? versionsQuery.equals(exactWorkspaceId).toArray()
            : versionsQuery.startsWith(prefix).toArray(),
        ]);
        return { entries, versions };
      },
    );

    const byWorkspace = new Map<
      string,
      { entries: FileSystemEntryRecord[]; versions: FileSystemVersionRecord[]; updatedAt: number }
    >();
    const ensure = (workspaceId: string) => {
      let row = byWorkspace.get(workspaceId);
      if (!row) {
        row = { entries: [], versions: [], updatedAt: 0 };
        byWorkspace.set(workspaceId, row);
      }
      return row;
    };
    for (const version of snapshot.versions) {
      const row = ensure(version.workspaceId);
      row.versions.push(version);
      row.updatedAt = Math.max(row.updatedAt, version.createdAt);
    }
    for (const entry of snapshot.entries) {
      if (entry.deletedAt && !entry.currentVersionId) continue;
      const row = ensure(entry.workspaceId);
      row.entries.push(entry);
      row.updatedAt = Math.max(row.updatedAt, entry.updatedAt);
    }

    const records = [...byWorkspace.entries()]
      .map(([workspaceId, row]) => {
        const versionsById = new Map(row.versions.map((version) => [version.versionId, version]));
        const current = row.entries.filter(
          (entry) => !entry.deletedAt && versionsById.has(entry.currentVersionId),
        );
        return {
          workspaceId,
          updatedAt: row.updatedAt,
          usage: {
            workspaceBytes: row.versions.reduce((sum, version) => sum + version.bytes, 0),
            versionCount: row.versions.length,
            currentFileCount: current.length,
          },
        };
      })
      .filter((row) => row.usage.versionCount > 0)
      .sort((left, right) => left.workspaceId.localeCompare(right.workspaceId));
    const available = records.filter((row) => row.workspaceId.localeCompare(after) > 0);
    const selected = available.slice(0, limit);
    const last = selected.at(-1);
    return {
      ok: true,
      scope: "local-origin",
      storageKind: "browser-indexeddb",
      workspaces: selected,
      nextCursor:
        selected.length < available.length && last
          ? encodeCursor({ kind: "workspaces", origin, after: last.workspaceId })
          : null,
    };
  }

  /**
   * Remove the complete local workspace, including historical versions and
   * chunk rows. The UI uses this as an explicit, irreversible action after a
   * confirmation prompt; callers still pass through the normal writable
   * context guard so a model tool cannot silently clear a workspace.
   */
  async clearWorkspace(context: FileContext) {
    const ctx = contextValue(context);
    await this.options.assertWritable?.(ctx);
    assertSignal(ctx.signal);
    await this.migrateLegacyAboutBlankWorkspaceIfNeeded(ctx.workspaceId);
    let entryCount = 0;
    let versionCount = 0;
    let totalBytes = 0;
    await this.database.transaction(
      "rw",
      this.database.fileSystemEntries,
      this.database.fileSystemVersions,
      this.database.fileSystemChunks,
      this.database.fileSystemOperations,
      async () => {
        assertSignal(ctx.signal);
        const [entries, versions] = await Promise.all([
          this.database.fileSystemEntries.where("workspaceId").equals(ctx.workspaceId).toArray(),
          this.database.fileSystemVersions.where("workspaceId").equals(ctx.workspaceId).toArray(),
        ]);
        entryCount = entries.length;
        versionCount = versions.length;
        totalBytes = versions.reduce((sum, version) => sum + version.bytes, 0);
        await Promise.all([
          this.database.fileSystemEntries.where("workspaceId").equals(ctx.workspaceId).delete(),
          this.database.fileSystemVersions.where("workspaceId").equals(ctx.workspaceId).delete(),
          this.database.fileSystemChunks.where("workspaceId").equals(ctx.workspaceId).delete(),
          this.database.fileSystemOperations.where("workspaceId").equals(ctx.workspaceId).delete(),
        ]);
      },
    );
    return {
      cleared: true,
      workspaceId: ctx.workspaceId,
      entries: entryCount,
      versions: versionCount,
      bytes: totalBytes,
    };
  }

  async archiveOrigins(): Promise<string[]> {
    const rows = await this.database.fileSystemEntries.toArray();
    return [
      ...new Set(
        rows
          .map((row) => archiveOrigin(row.workspaceId))
          .filter((value): value is string => value !== undefined),
      ),
    ].sort();
  }

  async exportArchive(options: FileSystemArchiveExportOptions = {}): Promise<FileSystemArchive> {
    const allowedOrigins = options.origins === undefined ? undefined : new Set(options.origins);
    const snapshot = await this.database.transaction(
      "r",
      this.database.fileSystemEntries,
      this.database.fileSystemVersions,
      this.database.fileSystemChunks,
      async () => {
        const entries = (await this.database.fileSystemEntries.toArray()).filter((entry) => {
          const origin = archiveOrigin(entry.workspaceId);
          return (
            origin !== undefined && (allowedOrigins === undefined || allowedOrigins.has(origin))
          );
        });
        const workspaceIds = new Set(entries.map((entry) => entry.workspaceId));
        const versions = (await this.database.fileSystemVersions.toArray()).filter((version) =>
          workspaceIds.has(version.workspaceId),
        );
        const chunksByVersion = new Map(
          await Promise.all(
            versions.map(
              async (version) =>
                [
                  `${version.workspaceId}\0${version.versionId}`,
                  await this.database.fileSystemChunks
                    .where("[workspaceId+versionId]")
                    .equals([version.workspaceId, version.versionId])
                    .sortBy("chunkIndex"),
                ] as const,
            ),
          ),
        );
        return { entries, versions, chunksByVersion };
      },
    );
    const contents: Array<{ encoding: "base64"; data: string }> = [];
    const contentParts: FileSystemArchiveCatalog["contentParts"] = [];
    let totalBytes = 0;
    for (const version of snapshot.versions) {
      const chunks =
        snapshot.chunksByVersion.get(`${version.workspaceId}\0${version.versionId}`) ?? [];
      for (const descriptor of version.chunks) {
        const chunk = chunks.find((item) => item.chunkIndex === descriptor.chunkIndex);
        if (!chunk) throw fsError("version_unavailable", "归档读取文件分块失败");
        const data = new Uint8Array(chunk.bytes);
        if (data.byteLength !== descriptor.bytes || (await this.hash(data)) !== descriptor.hash)
          throw fsError("version_unavailable", "归档文件分块完整性校验失败");
        const part = {
          partId: `${version.workspaceId}:${version.fileRef}:${descriptor.chunkIndex}`,
          workspaceId: version.workspaceId,
          path: version.path,
          versionId: version.versionId,
          fileRef: version.fileRef,
          chunkIndex: descriptor.chunkIndex,
          bytes: data.byteLength,
          hash: descriptor.hash,
        };
        contentParts.push(part);
        contents.push({ encoding: "base64", data: encodeBase64(data) });
        totalBytes += data.byteLength;
      }
    }
    const workspaceIds = new Set(snapshot.entries.map((entry) => entry.workspaceId));
    const generations = Object.fromEntries([...workspaceIds].map((id) => [id, null]));
    return {
      catalog: {
        schemaVersion: 1,
        scope: "local-origin",
        storageKind: "browser-indexeddb",
        workspaceId: "*",
        generations,
        bytes: totalBytes,
        entries: structuredClone(snapshot.entries),
        versions: structuredClone(snapshot.versions),
        references: [],
        contentParts,
      },
      contents,
    };
  }

  async importArchive(archive: FileSystemArchive): Promise<{ imported: number; bytes: number }> {
    const catalog = archive?.catalog;
    if (
      catalog?.schemaVersion !== 1 ||
      catalog?.scope !== "local-origin" ||
      catalog?.storageKind !== "browser-indexeddb" ||
      catalog?.workspaceId !== "*" ||
      !Array.isArray(catalog?.entries) ||
      !Array.isArray(catalog?.versions) ||
      !Array.isArray(catalog?.contentParts) ||
      catalog?.contentParts.length !== archive.contents.length
    )
      throw fsError("archive_invalid", "FileSystem catalog 无效");
    const workspaceIds = new Set(catalog.entries.map((entry) => entry.workspaceId));
    assertArchiveRestoreQuota(catalog.versions, [], workspaceIds);
    const parts = new Map<string, Uint8Array>();
    let totalBytes = 0;
    for (const [index, descriptor] of catalog.contentParts.entries()) {
      const payload = archive.contents[index];
      if (payload?.encoding !== "base64")
        throw fsError("archive_invalid", "FileSystem 正文 payload 无效");
      const data = decodeBase64(payload.data);
      if (data.byteLength !== descriptor.bytes || (await this.hash(data)) !== descriptor.hash)
        throw fsError("archive_invalid", "FileSystem 正文分块校验失败");
      parts.set(descriptor.partId, data);
      totalBytes += data.byteLength;
    }
    if (totalBytes !== catalog.bytes)
      throw fsError("archive_invalid", "FileSystem catalog bytes 不一致");
    for (const version of catalog.versions) {
      if (!workspaceIds.has(version.workspaceId))
        throw fsError("archive_invalid", "FileSystem 版本工作区无效");
      const full = new Uint8Array(version.bytes);
      let offset = 0;
      for (const chunk of version.chunks) {
        const descriptor = catalog.contentParts.find(
          (part) =>
            part.workspaceId === version.workspaceId &&
            part.versionId === version.versionId &&
            part.chunkIndex === chunk.chunkIndex,
        );
        if (!descriptor) throw fsError("archive_invalid", "FileSystem 版本缺少正文分段");
        const data = parts.get(descriptor.partId);
        if (!data || data.byteLength !== chunk.bytes)
          throw fsError("archive_invalid", "FileSystem 版本分块大小不一致");
        full.set(data, offset);
        offset += data.byteLength;
      }
      if (offset !== version.bytes || (await this.hash(full)) !== version.contentHash)
        throw fsError("archive_invalid", "FileSystem 文件正文 hash 校验失败");
    }
    const existingWorkspaces = [...workspaceIds];
    await this.database.transaction(
      "rw",
      this.database.fileSystemEntries,
      this.database.fileSystemVersions,
      this.database.fileSystemChunks,
      this.database.fileSystemOperations,
      async () => {
        const existingVersions = await this.database.fileSystemVersions.toArray();
        assertArchiveRestoreQuota(catalog.versions, existingVersions, workspaceIds);
        for (const workspaceId of existingWorkspaces) {
          await this.database.fileSystemEntries.where("workspaceId").equals(workspaceId).delete();
          await this.database.fileSystemVersions.where("workspaceId").equals(workspaceId).delete();
          await this.database.fileSystemChunks.where("workspaceId").equals(workspaceId).delete();
          await this.database.fileSystemOperations
            .where("workspaceId")
            .equals(workspaceId)
            .delete();
        }
        await this.database.fileSystemVersions.bulkPut(
          catalog.versions.map((version) => structuredClone(version)),
        );
        await this.database.fileSystemEntries.bulkPut(
          catalog.entries.map((entry) => structuredClone(entry)),
        );
        const chunkRows: FileSystemChunkRecord[] = [];
        for (const descriptor of catalog.contentParts) {
          const data = parts.get(descriptor.partId);
          if (!data) throw fsError("archive_invalid", "FileSystem 正文缺失");
          chunkRows.push({
            workspaceId: descriptor.workspaceId,
            versionId: descriptor.versionId,
            chunkIndex: descriptor.chunkIndex,
            bytes: new Uint8Array(data).buffer as ArrayBuffer,
          });
        }
        await this.database.fileSystemChunks.bulkPut(chunkRows);
      },
    );
    return { imported: catalog.entries.length, bytes: totalBytes };
  }

  async execute(raw: FileAction, context: FileContext = {}): Promise<unknown> {
    const ctx = contextValue(context);
    assertSignal(ctx.signal);
    await this.migrateLegacyAboutBlankWorkspaceIfNeeded(ctx.workspaceId);
    const fingerprint = ctx.operationId === undefined ? undefined : await actionFingerprint(raw);
    const previous = await this.completedOperation(ctx, fingerprint);
    if (previous) return structuredClone(previous.result);
    let result: unknown;
    switch (raw.action) {
      case "info":
        result = await this.info(ctx);
        break;
      case "stat": {
        const version = await this.versionFor(raw, ctx);
        let lineCount: number | undefined;
        if (version.encoding === "utf-8") {
          const bytes = await this.readBytes(version, ctx);
          if (bytes.byteLength === 0) {
            lineCount = 0;
          } else {
            let newlines = 0;
            for (let index = 0; index < bytes.byteLength; index += 1) {
              if (bytes[index] === 0x0a) newlines += 1;
            }
            lineCount = newlines + (bytes[bytes.byteLength - 1] === 0x0a ? 0 : 1);
          }
        }
        result = {
          file: {
            ...metadata(version),
            ...(lineCount === undefined ? {} : { lineCount }),
          },
        };
        break;
      }
      case "read": {
        // nextCursor 自含 fileRef/revision：只传 cursor 续读时先从游标解出目标文件，
        // 否则 versionFor 的"path 与 fileRef 二选一"校验会把纯 cursor 续读误拒。
        let target: { path?: string; fileRef?: string } = raw;
        if (raw.cursor !== undefined && raw.path === undefined && raw.fileRef === undefined) {
          const cursor = decodeCursor(raw.cursor);
          if (cursor.kind !== "read") throw fsError("cursor_invalid", "FileSystem cursor 无效");
          target = { fileRef: String(cursor.fileRef || "") };
        }
        const version = await this.versionFor(target, ctx);
        if (version.encoding !== "utf-8") {
          result = { file: metadata(version), content: null };
        } else {
          let range = raw.range ?? {};
          const limit = Math.min(64_000, Math.max(1, raw.maxChars ?? range.limit ?? 24_000));
          const maxOutputTokens = toolOutputTokenBudget(
            raw.maxOutputTokens,
            raw.maxChars ?? range.limit,
          );
          const requestedBytes = Number(raw.maxBytes);
          const maxBytes =
            Number.isFinite(requestedBytes) && requestedBytes > 0
              ? Math.min(MAX_READ_BYTES, Math.max(1, Math.floor(requestedBytes)))
              : DEFAULT_READ_BYTES;

          // 大文件（多 chunk）按需读取尾块（tailLines）或首块（offset=0 / startLine=1），避免全量加载几十 MiB。
          if (
            version.chunks.length > 1 &&
            raw.cursor === undefined &&
            range.tailLines !== undefined
          ) {
            const tailLines = range.tailLines;
            if (!Number.isSafeInteger(tailLines) || tailLines < 1)
              throw fsError("range_invalid", "tailLines 必须为正整数");
            const lastChunkIdx = version.chunks.length - 1;
            const collectedChunks: Uint8Array[] = [];
            let newlineCount = 0;
            let firstLoadedChunk = lastChunkIdx;
            for (let idx = lastChunkIdx; idx >= 0; idx -= 1) {
              const part = await this.readChunkRange(version, idx, idx, ctx);
              collectedChunks.unshift(part);
              firstLoadedChunk = idx;
              for (let b = 0; b < part.byteLength; b += 1) {
                if (part[b] === 0x0a) newlineCount += 1;
              }
              if (newlineCount >= tailLines + 1) break;
            }
            const mergedLen = collectedChunks.reduce((sum, part) => sum + part.byteLength, 0);
            const merged = new Uint8Array(mergedLen);
            let pos = 0;
            for (const part of collectedChunks) {
              merged.set(part, pos);
              pos += part.byteLength;
            }
            const tailDecoded = new TextDecoder().decode(merged);
            const rawLines = tailDecoded.split("\n");
            const hasTrailingNewline = tailDecoded.endsWith("\n");
            const logicalLines = hasTrailingNewline ? rawLines.slice(0, -1) : rawLines;
            const sliceStartLine = Math.max(0, logicalLines.length - tailLines);
            const sliced =
              logicalLines.slice(sliceStartLine).join("\n") + (hasTrailingNewline ? "\n" : "");
            const boundedText = sliced.slice(0, limit);
            const boundedLength = boundedReadPrefixLength(
              boundedText,
              limit,
              maxOutputTokens,
              maxBytes,
            );
            const value = boundedText.slice(0, boundedLength);
            const linesInValue = value.split("\n").length - (value.endsWith("\n") ? 1 : 0);
            result = {
              file: metadata(version),
              content: value,
              range: {
                offset: Math.max(0, version.bytes - new TextEncoder().encode(sliced).byteLength),
                end: version.bytes,
                startLine: firstLoadedChunk === 0 ? sliceStartLine + 1 : 1,
                endLine:
                  firstLoadedChunk === 0
                    ? sliceStartLine + Math.max(1, linesInValue)
                    : Math.max(1, linesInValue),
              },
              complete: true,
              nextCursor: null,
            };
            break;
          }
          if (
            version.chunks.length > 1 &&
            raw.cursor === undefined &&
            range.tailLines === undefined &&
            (range.offset === undefined || range.offset === 0) &&
            (range.startLine === undefined || range.startLine === 1)
          ) {
            const lineLimitMode =
              range.startLine !== undefined &&
              range.endLine === undefined &&
              range.limit !== undefined &&
              Number.isSafeInteger(range.limit) &&
              range.limit >= 1;
            const targetEndLine = lineLimitMode ? range.limit : range.endLine;
            const effectiveCharCap = lineLimitMode
              ? Math.min(64_000, Math.max(1, raw.maxChars ?? 24_000))
              : limit;
            if (
              targetEndLine !== undefined &&
              (!Number.isSafeInteger(targetEndLine) || targetEndLine < 1)
            ) {
              throw fsError("range_invalid", "行范围无效");
            }
            const parts: Uint8Array[] = [];
            let decoded = "";
            let loadedAll = false;
            for (let idx = 0; idx < version.chunks.length; idx += 1) {
              const part = await this.readChunkRange(version, idx, idx, ctx);
              parts.push(part);
              const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
              const merged = new Uint8Array(totalLen);
              let pos = 0;
              for (const p of parts) {
                merged.set(p, pos);
                pos += p.byteLength;
              }
              decoded = new TextDecoder().decode(merged);
              const enoughChars = decoded.length >= effectiveCharCap + 1;
              const enoughLines =
                targetEndLine === undefined || decoded.split("\n").length > targetEndLine;
              if (idx === version.chunks.length - 1) {
                loadedAll = true;
                break;
              }
              if (enoughChars && enoughLines) break;
            }
            let effectiveLimit = effectiveCharCap;
            if (targetEndLine !== undefined) {
              const lines = decoded.split("\n");
              const requestedEnd = Math.min(targetEndLine, lines.length);
              const requested = lines.slice(0, requestedEnd).join("\n");
              effectiveLimit = Math.min(
                effectiveCharCap,
                requested.length + (requestedEnd < lines.length ? 1 : 0),
              );
            }
            const boundedText = decoded.slice(0, effectiveLimit);
            const boundedLength = boundedReadPrefixLength(
              boundedText,
              effectiveLimit,
              maxOutputTokens,
              maxBytes,
            );
            if (boundedLength === 0 && decoded.length > 0) {
              throw fsError(
                "read_budget_too_small",
                "read token/byte budget is too small for the next character",
              );
            }
            const value = boundedText.slice(0, boundedLength);
            const end = value.length;
            const complete = loadedAll && end >= decoded.length;
            const linesInValue = value.split("\n").length;
            const trailingLineBreak = value.endsWith("\n") ? 1 : 0;
            result = {
              file: metadata(version),
              content: value,
              range: {
                offset: 0,
                end,
                startLine: 1,
                endLine: Math.max(1, linesInValue - trailingLineBreak),
              },
              complete,
              nextCursor: complete
                ? null
                : encodeCursor({
                    kind: "read",
                    workspaceId: ctx.workspaceId,
                    fileRef: version.fileRef,
                    revision: version.revision,
                    offset: end,
                  }),
            };
            break;
          }

          const content = (await this.textFor(version, ctx)) ?? "";
          let offset = 0;
          if (raw.cursor !== undefined) {
            const cursor = decodeCursor(raw.cursor);
            if (
              cursor.kind !== "read" ||
              cursor.workspaceId !== ctx.workspaceId ||
              cursor.fileRef !== version.fileRef ||
              cursor.revision !== version.revision
            )
              throw fsError("cursor_stale", "read cursor 已失效");
            offset = typeof cursor.offset === "number" ? cursor.offset : 0;
            range = raw.range?.limit !== undefined ? { limit: raw.range.limit } : {};
          } else if (range.tailLines !== undefined) {
            const tailLines = range.tailLines;
            if (!Number.isSafeInteger(tailLines) || tailLines < 1)
              throw fsError("range_invalid", "tailLines 必须为正整数");
            const rawLines = content.split("\n");
            const hasTrailingNewline = content.endsWith("\n");
            const logicalLineCount = hasTrailingNewline
              ? Math.max(0, rawLines.length - 1)
              : rawLines.length;
            if (logicalLineCount === 0) {
              offset = 0;
              range = { offset: 0, limit: content.length || 1 };
            } else {
              const startLine = Math.max(1, logicalLineCount - tailLines + 1);
              offset = rawLines.slice(0, startLine - 1).join("\n").length + (startLine > 1 ? 1 : 0);
              range = { offset, limit: Math.max(1, content.length - offset) };
            }
          } else if (range.startLine !== undefined || range.endLine !== undefined) {
            const startLine = range.startLine ?? 1;
            const endLine =
              range.endLine ??
              (range.limit !== undefined && Number.isSafeInteger(range.limit) && range.limit >= 1
                ? startLine + range.limit - 1
                : startLine);
            if (
              !Number.isSafeInteger(startLine) ||
              startLine < 1 ||
              !Number.isSafeInteger(endLine) ||
              endLine < startLine
            )
              throw fsError("range_invalid", "行范围无效");
            const lines = content.split("\n");
            if (startLine > lines.length) throw fsError("range_invalid", "startLine 超出文件行数");
            offset = lines.slice(0, startLine - 1).join("\n").length + (startLine > 1 ? 1 : 0);
            const requestedEnd = Math.min(endLine, lines.length);
            const requested = lines.slice(startLine - 1, requestedEnd).join("\n");
            range = { offset, limit: requested.length + (requestedEnd < lines.length ? 1 : 0) };
          } else {
            offset = range.offset ?? 0;
          }
          if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.length)
            throw fsError("range_invalid", "UTF-16 offset 无效");
          const effectiveLimit = Math.min(
            64_000,
            Math.max(1, raw.maxChars ?? range.limit ?? 24_000),
          );
          const boundedText = content.slice(offset, offset + effectiveLimit);
          const boundedLength = boundedReadPrefixLength(
            boundedText,
            effectiveLimit,
            maxOutputTokens,
            maxBytes,
          );
          if (boundedLength === 0 && offset < content.length) {
            throw fsError(
              "read_budget_too_small",
              "read token/byte budget is too small for the next character",
            );
          }
          const value = boundedText.slice(0, boundedLength);
          const end = offset + value.length;
          const complete = end >= content.length;
          const linesBefore = content.slice(0, offset).split("\n").length;
          const linesInValue = value.split("\n").length;
          const trailingLineBreak = value.endsWith("\n") ? 1 : 0;
          result = {
            file: metadata(version),
            content: value,
            range: {
              offset,
              end,
              startLine: linesBefore,
              endLine: linesBefore + linesInValue - 1 - trailingLineBreak,
            },
            complete,
            nextCursor: complete
              ? null
              : encodeCursor({
                  kind: "read",
                  workspaceId: ctx.workspaceId,
                  fileRef: version.fileRef,
                  revision: version.revision,
                  offset: end,
                }),
          };
        }
        break;
      }
      case "list": {
        const prefix = pathValue(raw.path ?? "", true);
        const recursive = raw.recursive === true;
        const limit = raw.limit ?? 50;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
          throw fsError("list_invalid", "list limit 必须为 1..100");
        const rows = (
          await this.database.fileSystemEntries
            .where("workspaceId")
            .equals(ctx.workspaceId)
            .toArray()
        )
          .filter((entry) => {
            if (entry.deletedAt) return false;
            if (!entry.path.startsWith(prefix ? `${prefix}/` : "")) return false;
            return fileRefAllowed(ctx, entry.currentFileRef);
          })
          .sort((left, right) => left.path.localeCompare(right.path));
        const directoryEntries = new Map<string, FileSystemDirectory>();
        const fileRows: FileSystemEntryRecord[] = [];
        for (const row of rows) {
          const relative = row.path.slice(prefix ? prefix.length + 1 : 0);
          if (!relative) continue;
          if (!recursive && relative.includes("/")) {
            const path = `${prefix ? `${prefix}/` : ""}${relative.split("/")[0]}`;
            directoryEntries.set(path, { type: "directory", path, updatedAt: row.updatedAt });
            continue;
          }
          if (recursive) {
            const parts = relative.split("/");
            for (let index = 1; index < parts.length; index += 1) {
              const path = `${prefix ? `${prefix}/` : ""}${parts.slice(0, index).join("/")}`;
              directoryEntries.set(path, { type: "directory", path, updatedAt: row.updatedAt });
            }
          }
          fileRows.push(row);
        }
        const fileEntries = await Promise.all(
          fileRows.map(async (entry) => {
            const version = await this.database.fileSystemVersions.get([
              ctx.workspaceId,
              entry.currentVersionId,
            ]);
            return version
              ? ({
                  type: "file",
                  ...metadata(version),
                  deleted: false,
                } satisfies FileSystemListEntry)
              : undefined;
          }),
        );
        const entries: FileSystemListEntry[] = [
          ...directoryEntries.values(),
          ...fileEntries.filter((file): file is NonNullable<typeof file> => file !== undefined),
        ].sort(
          (left, right) =>
            left.path.localeCompare(right.path) || left.type.localeCompare(right.type),
        );
        let afterPath = "";
        let afterType = "";
        if (raw.cursor !== undefined) {
          const cursor = decodeCursor(raw.cursor);
          if (
            cursor.kind !== "list" ||
            cursor.workspaceId !== ctx.workspaceId ||
            cursor.path !== prefix ||
            cursor.recursive !== recursive
          )
            throw fsError("cursor_invalid", "list cursor 与当前查询不匹配");
          if (cursor.after && typeof cursor.after === "object") {
            const after = cursor.after as { path?: unknown; type?: unknown };
            afterPath = String(after.path ?? "");
            afterType = String(after.type ?? "");
          } else if (cursor.after !== undefined) {
            afterPath = String(cursor.after);
          }
        }
        const afterEntry = { path: afterPath, type: afterType };
        const available = entries.filter(
          (entry) =>
            entry.path.localeCompare(afterEntry.path) > 0 ||
            (entry.path === afterEntry.path && entry.type.localeCompare(afterEntry.type) > 0),
        );
        const selected = available.slice(0, limit);
        const last = selected.at(-1);
        result = {
          ok: true,
          path: prefix,
          entries: selected,
          total: entries.length,
          nextCursor:
            selected.length < available.length && last
              ? encodeCursor({
                  kind: "list",
                  workspaceId: ctx.workspaceId,
                  path: prefix,
                  recursive,
                  after: { path: last.path, type: last.type },
                })
              : null,
        };
        break;
      }
      case "search": {
        const prefix = pathValue(raw.path ?? "", true);
        const query = raw.query;
        if (!query || query.length > 8_192) throw fsError("search_invalid", "search query 无效");
        const caseSensitive = raw.caseSensitive === true;
        const foldedQuery = caseSensitive ? query : query.toLocaleLowerCase();
        const overlapChars = Math.max(1, Math.min(32 * 1024, query.length * 4));
        const requestedMaxBytes = Math.max(1, Number(raw.maxBytes) || 8 * 1024 * 1024);
        const maxBytes = Math.min(
          8 * 1024 * 1024,
          Math.max(requestedMaxBytes, overlapChars * 4 + 4),
        );
        const requestedMaxMs = Math.max(1, Number(raw.maxMs) || 1_000);
        const maxMs = Math.min(1_000, requestedMaxMs);
        const limit = Math.min(100, Math.max(1, Math.floor(Number(raw.limit) || 20)));
        const maxOutputTokens = toolOutputTokenBudget(raw.maxOutputTokens);
        const targetFileRef = raw.fileRef == null ? "" : String(raw.fileRef);
        const exactVersion = targetFileRef ? await this.versionFor(raw, ctx) : undefined;
        const entries = exactVersion
          ? []
          : (
              await this.database.fileSystemEntries
                .where("workspaceId")
                .equals(ctx.workspaceId)
                .toArray()
            )
              .filter(
                (entry) =>
                  !entry.deletedAt &&
                  (!prefix || entry.path === prefix || entry.path.startsWith(`${prefix}/`)) &&
                  fileRefAllowed(ctx, entry.currentFileRef),
              )
              .sort((left, right) => left.path.localeCompare(right.path));
        const candidates: Array<{ path: string; version: FileSystemVersionRecord }> = [];
        if (exactVersion) candidates.push({ path: exactVersion.path, version: exactVersion });
        else {
          for (const entry of entries) {
            const version = await this.database.fileSystemVersions.get([
              ctx.workspaceId,
              entry.currentVersionId,
            ]);
            if (!version) throw fsError("storage_unavailable", "FileSystem 当前版本记录缺失");
            candidates.push({ path: entry.path, version });
          }
        }
        const snapshot = await digest(
          new TextEncoder().encode(
            JSON.stringify(candidates.map(({ path, version }) => [path, version.revision])),
          ),
        );
        let entryIndex = 0;
        let offset = 0;
        let skipThrough = 0;
        if (raw.cursor !== undefined) {
          const cursor = decodeCursor(raw.cursor);
          if (
            cursor.kind !== "search" ||
            cursor.workspaceId !== ctx.workspaceId ||
            cursor.path !== prefix ||
            cursor.query !== query ||
            cursor.caseSensitive !== caseSensitive ||
            String(cursor.fileRef ?? "") !== targetFileRef
          )
            throw fsError("cursor_invalid", "search cursor 与当前查询不匹配");
          if (cursor.snapshot !== snapshot)
            throw fsError("cursor_stale", "search cursor 对应的文件版本已变化");
          entryIndex = typeof cursor.entryIndex === "number" ? cursor.entryIndex : 0;
          offset = typeof cursor.offset === "number" ? cursor.offset : 0;
          skipThrough = typeof cursor.skipThrough === "number" ? cursor.skipThrough : 0;
          if (
            !Number.isSafeInteger(entryIndex) ||
            entryIndex < 0 ||
            entryIndex > candidates.length ||
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            !Number.isSafeInteger(skipThrough) ||
            skipThrough < 0
          )
            throw fsError("cursor_invalid", "search cursor 位置无效");
        }
        const matches: Array<{
          path: string;
          fileRef: string;
          revision: string;
          offset: number;
          line: number;
          preview: string;
        }> = [];
        const matchPositions: Array<{ entryIndex: number; start: number; end: number }> = [];
        const started = Date.now();
        let scannedBytes = 0;
        let complete = true;
        let resumeIndex = candidates.length;
        let resumeOffset = 0;
        let resumeSkipThrough = 0;
        const foldedText = (value: string, absoluteStart: number) => {
          const text = caseSensitive ? value : value.toLocaleLowerCase();
          const starts: number[] = [];
          const ends: number[] = [];
          let estimatedLength = 0;
          for (let index = 0; index < value.length; ) {
            const codePoint = value.codePointAt(index) ?? 0;
            const width = codePoint > 0xffff ? 2 : 1;
            const piece = caseSensitive
              ? value.slice(index, index + width)
              : value.slice(index, index + width).toLocaleLowerCase();
            for (let unit = 0; unit < piece.length; unit += 1) {
              starts.push(absoluteStart + index);
              ends.push(absoluteStart + index + width);
            }
            estimatedLength += piece.length;
            index += width;
          }
          if (estimatedLength !== text.length) {
            starts.length = 0;
            ends.length = 0;
            for (let unit = 0; unit < text.length; unit += 1) {
              const originalStart = Math.min(
                value.length - 1,
                Math.floor((unit * value.length) / Math.max(1, text.length)),
              );
              const originalEnd = Math.min(
                value.length,
                Math.max(
                  originalStart + 1,
                  Math.ceil(((unit + 1) * value.length) / Math.max(1, text.length)),
                ),
              );
              starts.push(absoluteStart + originalStart);
              ends.push(absoluteStart + originalEnd);
            }
          }
          return { text, starts, ends };
        };
        const endOffsetForBytes = (text: string, start: number, budget: number) => {
          let cursor = start;
          let bytes = 0;
          while (cursor < text.length) {
            const codePoint = text.codePointAt(cursor) ?? 0;
            const width = codePoint > 0xffff ? 2 : 1;
            const byteWidth =
              codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
            if (bytes + byteWidth > budget) break;
            bytes += byteWidth;
            cursor += width;
          }
          return { end: cursor, bytes };
        };
        for (let index = entryIndex; index < candidates.length; index += 1) {
          const candidate = candidates[index];
          if (!candidate) continue;
          const startOffset = index === entryIndex ? offset : 0;
          const previousEnd = index === entryIndex ? skipThrough : 0;
          if (Date.now() - started >= maxMs || scannedBytes >= maxBytes) {
            complete = false;
            resumeIndex = index;
            resumeOffset = startOffset;
            resumeSkipThrough = previousEnd;
            break;
          }
          if (candidate.version.encoding !== "utf-8") continue;
          const content = await this.textFor(candidate.version, ctx);
          if (content === null) continue;
          const bounded = endOffsetForBytes(content, startOffset, maxBytes - scannedBytes);
          const segment = content.slice(startOffset, bounded.end);
          const folded = foldedText(segment, startOffset);
          let foldedOffset = 0;
          let lastMatchEnd = startOffset;
          let extraMatchFound = false;
          let timedOut = false;
          while (true) {
            if (Date.now() - started >= maxMs) {
              timedOut = true;
              break;
            }
            const found = folded.text.indexOf(foldedQuery, foldedOffset);
            if (found < 0) break;
            const lastUnit = found + Math.max(1, foldedQuery.length) - 1;
            const matchStart = folded.starts[found] ?? startOffset;
            const matchEnd = folded.ends[lastUnit] ?? matchStart + query.length;
            foldedOffset = found + Math.max(1, foldedQuery.length);
            if (matchEnd > bounded.end) break;
            if (matchEnd <= previousEnd || matchStart < startOffset) continue;
            if (matches.length >= limit) {
              extraMatchFound = true;
              break;
            }
            matchPositions.push({ entryIndex: index, start: matchStart, end: matchEnd });
            matches.push({
              path: candidate.path,
              fileRef: candidate.version.fileRef,
              revision: candidate.version.revision,
              offset: matchStart,
              line: content.slice(0, matchStart).split("\n").length,
              preview: content.slice(
                Math.max(0, matchStart - 80),
                Math.min(content.length, matchEnd + 80),
              ),
            });
            lastMatchEnd = matchEnd;
          }
          scannedBytes += bounded.bytes;
          if (extraMatchFound) {
            complete = false;
            resumeIndex = index;
            resumeOffset = lastMatchEnd;
            resumeSkipThrough = lastMatchEnd;
            break;
          }
          if (timedOut) {
            complete = false;
            resumeIndex = index;
            resumeOffset = Math.max(startOffset, lastMatchEnd);
            resumeSkipThrough = Math.max(previousEnd, lastMatchEnd);
            break;
          }
          if (bounded.end < content.length) {
            complete = false;
            resumeIndex = index;
            resumeOffset = Math.max(startOffset, bounded.end - overlapChars);
            resumeSkipThrough = bounded.end;
            break;
          }
          if (matches.length >= limit && index + 1 < candidates.length) {
            complete = false;
            resumeIndex = index + 1;
            resumeOffset = 0;
            resumeSkipThrough = 0;
            break;
          }
        }
        let nextCursor = complete
          ? null
          : encodeCursor({
              kind: "search",
              workspaceId: ctx.workspaceId,
              path: prefix,
              query,
              caseSensitive,
              fileRef: targetFileRef,
              snapshot,
              entryIndex: resumeIndex,
              offset: resumeOffset,
              skipThrough: resumeSkipThrough,
            });
        let firstOmittedMatch: (typeof matchPositions)[number] | undefined;
        result = {
          ok: true,
          query,
          matches,
          scannedBytes,
          complete,
          nextCursor,
        };
        while (estimateTextTokens(JSON.stringify(result)) > maxOutputTokens && matches.length > 0) {
          const omitted = matchPositions.pop();
          if (!omitted) break;
          matches.pop();
          firstOmittedMatch = omitted;
          const previous = matchPositions.at(-1);
          const continuesPreviousFile = previous?.entryIndex === omitted.entryIndex;
          complete = false;
          nextCursor = encodeCursor({
            kind: "search",
            workspaceId: ctx.workspaceId,
            path: prefix,
            query,
            caseSensitive,
            fileRef: targetFileRef,
            snapshot,
            entryIndex: omitted.entryIndex,
            offset: continuesPreviousFile ? previous.end : omitted.start,
            skipThrough: continuesPreviousFile ? previous.end : 0,
          });
          result = {
            ok: true,
            query,
            matches,
            scannedBytes,
            complete,
            nextCursor,
          };
        }
        if (
          estimateTextTokens(JSON.stringify(result)) > maxOutputTokens ||
          (firstOmittedMatch !== undefined && matches.length === 0)
        ) {
          throw fsError(
            "search_output_budget_too_small",
            "search result cannot make progress within maxOutputTokens",
          );
        }
        break;
      }
      case "write":
      case "append":
      case "edit":
      case "remove":
        return this.writeAction(raw, ctx, fingerprint);
    }
    if (ctx.operationId) {
      const operation: FileSystemOperationRecord = {
        workspaceId: ctx.workspaceId,
        operationId: ctx.operationId,
        status: "completed",
        ...(fingerprint === undefined ? {} : { fingerprint }),
        ...(ctx.provenance === undefined ? {} : { provenance: ctx.provenance }),
        result: structuredClone(result),
        createdAt: this.now(),
      };
      await this.database.fileSystemOperations.put(operation);
    }
    return result;
  }

  private async completedOperation(
    ctx: Required<Pick<FileContext, "workspaceId">> & FileContext,
    fingerprint: string | undefined,
  ): Promise<FileSystemOperationRecord | undefined> {
    if (!ctx.operationId) return;
    const previous = await this.database.fileSystemOperations.get([
      ctx.workspaceId,
      ctx.operationId,
    ]);
    if (!previous) return;
    if (previous.fingerprint !== undefined && previous.fingerprint !== fingerprint) {
      throw fsError("idempotency_conflict", "operationId 已用于另一份输入");
    }
    return previous;
  }

  /** Read-only reconciliation; never replays a write or trusts a model receipt. */
  async reconcileOperation(raw: FileAction, context: FileContext) {
    const ctx = contextValue(context);
    assertSignal(ctx.signal);
    const operation = await this.completedOperation(ctx, await actionFingerprint(raw));
    if (
      !operation?.provenance ||
      !ctx.provenance ||
      operation.provenance.runId !== ctx.provenance.runId ||
      operation.provenance.callId !== ctx.provenance.callId ||
      operation.provenance.taskCycleId !== ctx.provenance.taskCycleId
    )
      return undefined;
    const result = operation.result as {
      file?: { fileRef?: unknown; contentHash?: unknown; bytes?: unknown };
    };
    if (typeof result.file?.fileRef === "string") {
      const original = await this.readOriginal({ fileRef: result.file.fileRef }, ctx);
      if (
        original.file.contentHash !== result.file.contentHash ||
        original.file.bytes !== result.file.bytes
      )
        throw fsError("content_hash_mismatch", "操作回执与持久文件不一致");
    }
    return { result: structuredClone(operation.result), completedAt: operation.createdAt };
  }

  private async assertWriteContext(context: FileContext): Promise<void> {
    assertSignal(context.signal);
    await this.options.assertWritable?.(context);
    await this.assertWriteLease(context);
  }

  private async assertWriteLease(context: FileContext, committing = false): Promise<void> {
    assertSignal(context.signal);
    const verify = committing
      ? (context.verifyWriteLease ?? context.verifyLease)
      : context.verifyLease;
    if (verify && !(await verify())) throw fsError("file_scope_denied", "当前文件写入租约已失效");
    assertSignal(context.signal);
  }

  private async commitWrite(
    raw: Extract<FileAction, { action: "write" | "append" | "edit" | "remove" }>,
    ctx: Required<Pick<FileContext, "workspaceId">> & FileContext,
    fingerprint: string | undefined,
    preparedRevision: string | undefined,
    write: () => Promise<unknown>,
  ): Promise<unknown> {
    await this.assertWriteContext(ctx);
    return this.database.transaction(
      "rw",
      this.database.fileSystemEntries,
      this.database.fileSystemVersions,
      this.database.fileSystemChunks,
      this.database.fileSystemOperations,
      this.database.conversationLeases,
      async () => {
        assertSignal(ctx.signal);
        const previous = await this.completedOperation(ctx, fingerprint);
        if (previous) return structuredClone(previous.result);
        const entry = await this.database.fileSystemEntries.get([
          ctx.workspaceId,
          pathValue(raw.path),
        ]);
        const current =
          entry && !entry.deletedAt
            ? await this.database.fileSystemVersions.get([ctx.workspaceId, entry.currentVersionId])
            : undefined;
        if (current?.revision !== preparedRevision)
          throw fsError("file_conflict", "文件在准备写入期间已变化");
        // The workflow fence only reads conversationLeases in this
        // transaction's scope. Lease replacement/release and the file receipt
        // therefore serialize together. Keep async callback work alive in IDB.
        await Dexie.waitFor(this.assertWriteLease(ctx, true));
        const result = await write();
        assertSignal(ctx.signal);
        if (ctx.operationId)
          await this.database.fileSystemOperations.put({
            workspaceId: ctx.workspaceId,
            operationId: ctx.operationId,
            status: "completed",
            ...(fingerprint === undefined ? {} : { fingerprint }),
            ...(ctx.provenance === undefined ? {} : { provenance: ctx.provenance }),
            result: structuredClone(result),
            createdAt: this.now(),
          });
        await Dexie.waitFor(this.assertWriteLease(ctx, true));
        return result;
      },
    );
  }

  private async writeAction(
    raw: Extract<FileAction, { action: "write" | "append" | "edit" | "remove" }>,
    context: FileContext,
    fingerprint: string | undefined,
  ) {
    await this.assertWriteContext(context);
    const ctx = contextValue(context);
    if (raw.action === "remove") {
      if (Array.isArray(raw.paths) && raw.paths.length > 0) {
        const normalizedPaths = [...new Set(raw.paths.map((item) => pathValue(item)))];
        await this.assertWriteContext(ctx);
        return this.database.transaction(
          "rw",
          this.database.fileSystemEntries,
          this.database.fileSystemOperations,
          this.database.conversationLeases,
          async () => {
            assertSignal(ctx.signal);
            const previous = await this.completedOperation(ctx, fingerprint);
            if (previous) return structuredClone(previous.result);
            await Dexie.waitFor(this.assertWriteLease(ctx, true));
            const deleted: string[] = [];
            const missing: string[] = [];
            const now = this.now();
            for (const targetPath of normalizedPaths) {
              const entry = await this.database.fileSystemEntries.get([
                ctx.workspaceId,
                targetPath,
              ]);
              if (!entry || entry.deletedAt) {
                missing.push(targetPath);
                continue;
              }
              await this.database.fileSystemEntries.update([ctx.workspaceId, targetPath], {
                deletedAt: now,
                updatedAt: now,
              });
              deleted.push(targetPath);
            }
            const batchResult = { deleted, missing, count: deleted.length };
            if (ctx.operationId) {
              await this.database.fileSystemOperations.put({
                workspaceId: ctx.workspaceId,
                operationId: ctx.operationId,
                status: "completed",
                ...(fingerprint === undefined ? {} : { fingerprint }),
                ...(ctx.provenance === undefined ? {} : { provenance: ctx.provenance }),
                result: structuredClone(batchResult),
                createdAt: now,
              });
            }
            await Dexie.waitFor(this.assertWriteLease(ctx, true));
            return batchResult;
          },
        );
      }
      if (raw.path === undefined)
        throw fsError("invalid_arguments", "remove 必须提供 path 或 paths");
      const path = pathValue(raw.path);
      const entry = await this.database.fileSystemEntries.get([ctx.workspaceId, path]);
      if (!entry || entry.deletedAt) throw fsError("file_not_found", "文件不存在");
      const version = await this.database.fileSystemVersions.get([
        ctx.workspaceId,
        entry.currentVersionId,
      ]);
      if (
        !version ||
        raw.expectedRevision === undefined ||
        version.revision !== raw.expectedRevision
      )
        throw fsError("file_conflict", "文件 revision 冲突");
      return this.commitWrite(raw, ctx, fingerprint, version.revision, async () => {
        await this.database.fileSystemEntries.update([ctx.workspaceId, path], {
          deletedAt: this.now(),
          updatedAt: this.now(),
        });
        return { deleted: true, fileRef: version.fileRef };
      });
    }
    const path = pathValue(raw.path);
    const entry = await this.database.fileSystemEntries.get([ctx.workspaceId, path]);
    const current =
      entry && !entry.deletedAt
        ? await this.database.fileSystemVersions.get([ctx.workspaceId, entry.currentVersionId])
        : undefined;
    let content: string | Uint8Array | ArrayBuffer | Blob;
    let contentType = "text/plain";
    const sourceRef = "sourceRef" in raw ? raw.sourceRef : undefined;
    const source = sourceRef === undefined ? undefined : await this.sourcePayload(sourceRef, ctx);
    let incrementalJsonlBytes: Uint8Array | undefined;
    if (raw.action === "append") {
      if (!current) throw fsError("file_not_found", "文件不存在");
      if (raw.expectedRevision === undefined || current.revision !== raw.expectedRevision)
        throw fsError("file_conflict", "文件 revision 冲突");
      const previous = await this.textFor(current, ctx);
      if (previous === null) throw fsError("file_not_text", "只能向文本文件追加");
      const suffix =
        raw.content ??
        (source?.content instanceof Blob
          ? new TextDecoder().decode(await source.content.arrayBuffer())
          : source?.content);
      if (typeof suffix !== "string")
        throw fsError("file_not_text", "append 只支持文本 content/sourceRef");
      const mime = current.contentType.split(";")[0]?.trim().toLowerCase();
      const isJsonl = mime === "application/x-ndjson" || mime === "application/jsonl";
      const separator =
        isJsonl &&
        previous.length > 0 &&
        !previous.endsWith("\n") &&
        suffix.length > 0 &&
        !suffix.startsWith("\n")
          ? "\n"
          : "";
      if (isJsonl) {
        incrementalJsonlBytes = new TextEncoder().encode(suffix);
      }
      content = previous + separator + suffix;
      contentType = current.contentType;
    } else if (raw.action === "edit") {
      if (!current) throw fsError("file_not_found", "文件不存在");
      if (raw.expectedRevision === undefined || current.revision !== raw.expectedRevision)
        throw fsError("file_conflict", "文件 revision 冲突");
      const previous = await this.textFor(current, ctx);
      if (previous === null) throw fsError("file_not_text", "只能编辑文本文件");
      content = previous;
      const locations: Array<{ start: number; end: number; replacement: string }> = [];
      for (const edit of raw.edits) {
        const needle = edit.find ?? edit.oldText ?? "";
        const replacement = edit.replacement ?? edit.newText ?? edit.text ?? "";
        if (!needle) throw fsError("edit_invalid", "edit 的 find 不能为空");
        const first = previous.indexOf(needle);
        if (first < 0) throw fsError("edit_not_found", "edit 目标不存在");
        if (edit.replaceAll === true) {
          let cursor = first;
          while (cursor >= 0) {
            locations.push({
              start: cursor,
              end: cursor + needle.length,
              replacement,
            });
            cursor = previous.indexOf(needle, cursor + needle.length);
          }
          continue;
        }
        const second = previous.indexOf(needle, first + needle.length);
        if (second >= 0) {
          let count = 2;
          let cursor = previous.indexOf(needle, second + needle.length);
          while (cursor >= 0 && count < 100) {
            count += 1;
            cursor = previous.indexOf(needle, cursor + needle.length);
          }
          const suffix = cursor >= 0 ? `${count}+` : String(count);
          throw fsError(
            "edit_ambiguous",
            `edit 目标不唯一（匹配到 ${suffix} 处）；请提供更长上下文或设置 replaceAll: true`,
          );
        }
        locations.push({
          start: first,
          end: first + needle.length,
          replacement,
        });
      }
      locations.sort((left, right) => left.start - right.start);
      for (let index = 1; index < locations.length; index += 1) {
        if ((locations[index - 1]?.end ?? 0) > (locations[index]?.start ?? 0))
          throw fsError("edit_ambiguous", "edit 范围不能重叠");
      }
      content = locations.reduceRight(
        (value, edit) => `${value.slice(0, edit.start)}${edit.replacement}${value.slice(edit.end)}`,
        previous,
      );
      contentType = current.contentType;
    } else {
      if (current && raw.mode !== "replace")
        throw fsError("file_conflict", "文件已存在，replace 需要显式指定");
      if (
        current &&
        (raw.expectedRevision === undefined || current.revision !== raw.expectedRevision)
      )
        throw fsError("file_conflict", "文件 revision 冲突");
      const nextContent = raw.content ?? source?.content;
      if (nextContent === undefined)
        throw fsError("file_source_invalid", "必须提供 content 或 sourceRef");
      content = nextContent;
      contentType =
        raw.contentType ??
        source?.contentType ??
        fileContentType(path) ??
        (typeof content === "string" ? "text/plain" : "application/octet-stream");
    }
    const inputBytes =
      content instanceof Blob ? new Uint8Array(await content.arrayBuffer()) : bytesOf(content);
    if (inputBytes.byteLength > MAX_FILE_BYTES)
      throw fsError("file_too_large", "文件超过单文件上限");
    try {
      validateFileText(incrementalJsonlBytes ?? inputBytes, contentType);
    } catch {
      // validateFileText 的错误细节对调用方无用：契约里只有固定的 INVALID_CONFIGURATION 语义。
      throw fsError(
        "file_content_invalid",
        "文件 JSON/JSONL 正文或 UTF-8 无效（JSONL 须每行一条独立 JSON 对象）",
      );
    }
    const now = this.now();
    const versionId = this.makeId("version");
    const fileId = current?.fileId ?? this.makeId("file");
    const fileRef = this.makeId("fileRef");
    const revision = this.makeId("revision");
    const encoding =
      typeof content === "string" ||
      /^text\//u.test(contentType) ||
      /json|javascript|xml|yaml/u.test(contentType)
        ? "utf-8"
        : "binary";
    const chunks: FileSystemChunkRecord[] = [];
    const descriptors: FileSystemVersionRecord["chunks"] = [];
    const contentHash = await this.hash(inputBytes);
    for (
      let offset = 0, index = 0;
      offset < inputBytes.byteLength;
      offset += CHUNK_BYTES, index += 1
    ) {
      const part = inputBytes.slice(offset, Math.min(inputBytes.byteLength, offset + CHUNK_BYTES));
      descriptors.push({ chunkIndex: index, bytes: part.byteLength, hash: await this.hash(part) });
      chunks.push({
        workspaceId: ctx.workspaceId,
        versionId,
        chunkIndex: index,
        bytes: part.buffer,
      });
    }
    const version: FileSystemVersionRecord = {
      workspaceId: ctx.workspaceId,
      versionId,
      fileId,
      fileRef,
      path,
      contentType,
      encoding,
      bytes: inputBytes.byteLength,
      contentHash,
      revision,
      createdAt: now,
      chunks: descriptors,
    };
    const nextEntry: FileSystemEntryRecord = {
      workspaceId: ctx.workspaceId,
      path,
      fileId,
      currentVersionId: versionId,
      currentFileRef: fileRef,
      updatedAt: now,
    };
    return this.commitWrite(raw, ctx, fingerprint, current?.revision, async () => {
      let workspaceVersions = await this.database.fileSystemVersions
        .where("workspaceId")
        .equals(ctx.workspaceId)
        .toArray();
      const workspaceEntries = await this.database.fileSystemEntries
        .where("workspaceId")
        .equals(ctx.workspaceId)
        .toArray();
      const activeVersionIds = new Set(
        workspaceEntries.filter((item) => !item.deletedAt).map((item) => item.currentVersionId),
      );
      // 多次 append 产生大量中间历史副本时，回收同文件最旧的非活跃中间版本，避免 O(N^2) 空间膨胀击穿 64 MiB 工作区配额。
      const sameFileSuperseded = workspaceVersions
        .filter((item) => item.fileId === fileId && !activeVersionIds.has(item.versionId))
        .sort((left, right) => left.createdAt - right.createdAt);
      const pruneTargets: FileSystemVersionRecord[] = [];
      if (raw.action === "append" && sameFileSuperseded.length > 1) {
        pruneTargets.push(...sameFileSuperseded.slice(0, sameFileSuperseded.length - 1));
      }
      const pruneIds = new Set(pruneTargets.map((item) => item.versionId));
      if (pruneTargets.length > 0) {
        for (const stale of pruneTargets) {
          await this.database.fileSystemVersions.delete([stale.workspaceId, stale.versionId]);
          await this.database.fileSystemChunks
            .where("[workspaceId+versionId]")
            .equals([stale.workspaceId, stale.versionId])
            .delete();
        }
        workspaceVersions = workspaceVersions.filter((item) => !pruneIds.has(item.versionId));
      }
      const workspaceBytes = workspaceVersions.reduce((sum, item) => sum + item.bytes, 0);
      if (workspaceBytes + inputBytes.byteLength > MAX_WORKSPACE_BYTES)
        throw fsError("storage_quota_exceeded", "FileSystem 工作区配额不足");
      const origin = archiveOrigin(ctx.workspaceId);
      if (origin !== undefined) {
        const originVersions = await this.database.fileSystemVersions
          .where("workspaceId")
          .startsWith(`origin:${origin}:`)
          .toArray();
        const originBytes = originVersions
          .filter((item) => archiveOrigin(item.workspaceId) === origin)
          .reduce((sum, item) => sum + item.bytes, 0);
        if (originBytes + inputBytes.byteLength > MAX_ORIGIN_BYTES)
          throw fsError("storage_quota_exceeded", "FileSystem 来源配额不足");
      }
      await this.database.fileSystemVersions.put(version);
      await this.database.fileSystemChunks.bulkPut(chunks);
      await this.database.fileSystemEntries.put(nextEntry);
      return { file: metadata(version) };
    });
  }

  async readOriginal(target: { fileRef?: string; path?: string }, context: FileContext) {
    const ctx = contextValue(context);
    await this.migrateLegacyAboutBlankWorkspaceIfNeeded(ctx.workspaceId);
    const version = await this.versionFor(target, ctx);
    assertSignal(context.signal);
    const bytes = await this.readBytes(version, context);
    if (bytes.byteLength !== version.bytes || (await this.hash(bytes)) !== version.contentHash)
      throw fsError("content_hash_mismatch", "文件原件完整性校验失败");
    assertSignal(context.signal);
    return { bytes, file: metadata(version) };
  }

  async readSource(
    input: { kind: "local" | "file"; fileRef: string; range?: FileRange },
    context: FileContext,
  ) {
    const result = await this.execute(
      {
        action: "read",
        fileRef: input.fileRef,
        ...(input.range === undefined ? {} : { range: input.range }),
      },
      context,
    );
    if (!result || typeof result !== "object")
      throw fsError("storage_unavailable", "读取文件结果无效");
    const read = result as {
      content?: unknown;
      range?: FileRange & { end?: number; startLine?: number; endLine?: number };
      complete?: boolean;
    };
    const data =
      read.content === null
        ? await this.readBytes(await this.versionFor({ fileRef: input.fileRef }, context), context)
        : typeof read.content === "string"
          ? new TextEncoder().encode(read.content)
          : (() => {
              throw fsError("storage_unavailable", "读取文件正文无效");
            })();
    return {
      data,
      range: read.range ?? { offset: 0, end: data.byteLength, startLine: 1, endLine: 1 },
      complete: read.complete ?? true,
    };
  }
}
