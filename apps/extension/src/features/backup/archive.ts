import { domainError } from "@web-assist/contracts";
import { z } from "zod";

export const MAX_ARCHIVE_CHUNK_BYTES = 512 * 1024;
const DEFAULT_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_ARCHIVE_REFS = 100_000;
export const ARCHIVE_HISTORY_MAX_BYTES = 64 * 1024 * 1024;
export const ARCHIVE_GLOBAL_MAX_BYTES = ARCHIVE_HISTORY_MAX_BYTES;
export const ARCHIVE_HISTORY_MAX_CHUNKS = 10_000;
export const ARCHIVE_CATALOG_MAX_BYTES = 256 * 1024 * 1024;
export const ARCHIVE_CATALOG_MAX_CHUNKS = 10_000;
const encoder = new TextEncoder();
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const ArchiveChunkHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const ArchiveSnapshotIdSchema = z.string().regex(/^snapshot_[a-f0-9]{32}$/);
export const ArchiveOriginSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
    } catch {
      return false;
    }
  });
export const ArchivePartSchema = z
  .object({
    bytes: count.positive(),
    chunks: z
      .array(
        z
          .object({
            hash: ArchiveChunkHashSchema,
            bytes: count.positive().max(MAX_ARCHIVE_CHUNK_BYTES),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_ARCHIVE_REFS),
  })
  .strict();
const ArchiveFileSystemSchema = z
  .object({
    catalog: ArchivePartSchema,
    contents: z.array(ArchivePartSchema).max(MAX_ARCHIVE_REFS),
  })
  .strict();
const ArchiveCountsSchema = z
  .object({
    conversations: count,
    annotations: count,
    translations: count.optional(),
    attachments: count,
    tasks: count,
  })
  .strict();
const ArchiveHistoryEntrySchema = z
  .object({
    id: z.string().min(1).max(200),
    title: z.string().max(300),
    createdAt: count,
    updatedAt: count,
  })
  .strict();
const ArchiveHistorySchema = z
  .object({
    url: z.string().max(2048),
    conversations: z.array(ArchiveHistoryEntrySchema).max(10_000),
  })
  .strict();
export const ArchiveManifestSchema = z
  .object({
    app: z.literal("web-assist-archive"),
    version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
    id: ArchiveSnapshotIdSchema,
    createdAt: count,
    device: z
      .object({ id: z.string().regex(/^device_[a-f0-9]{32}$/), name: z.string().min(1).max(200) })
      .strict(),
    globals: ArchivePartSchema,
    agentStorage: ArchivePartSchema.optional(),
    sites: z
      .array(
        z
          .object({
            origin: ArchiveOriginSchema,
            revision: z.string().regex(/^[a-f0-9]{32}$/),
            updatedAt: count,
            data: ArchivePartSchema,
            counts: ArchiveCountsSchema,
            history: ArchiveHistorySchema.optional(),
            fileSystem: ArchiveFileSystemSchema.optional(),
          })
          .strict(),
      )
      .max(10_000),
    coverage: z
      .object({
        knownOrigins: z.array(ArchiveOriginSchema).max(10_000),
        missingOrigins: z.array(ArchiveOriginSchema).max(10_000),
        limitations: z.array(z.string().max(2000)).max(10_000),
      })
      .strict(),
  })
  .strict()
  .superRefine((manifest, context) => {
    const sites = new Set(manifest.sites.map(({ origin }) => origin));
    const known = new Set(manifest.coverage.knownOrigins);
    const missing = new Set(manifest.coverage.missingOrigins);
    if (
      sites.size !== manifest.sites.length ||
      known.size !== manifest.coverage.knownOrigins.length ||
      missing.size !== manifest.coverage.missingOrigins.length ||
      [...sites].some((origin) => !known.has(origin)) ||
      [...missing].some((origin) => !known.has(origin)) ||
      [...known].some((origin) => sites.has(origin) === missing.has(origin))
    ) {
      context.addIssue({
        code: "custom",
        path: ["coverage"],
        message: "归档来源重复或覆盖信息不一致",
      });
    }
    if (manifest.version === 3) {
      for (const [index, site] of manifest.sites.entries()) {
        if (site.counts.translations !== 0)
          context.addIssue({
            code: "custom",
            path: ["sites", index, "counts", "translations"],
            message: "archive v3 translations 必须为 0",
          });
        if (site.history === undefined)
          context.addIssue({
            code: "custom",
            path: ["sites", index, "history"],
            message: "archive v3 必须包含历史索引",
          });
      }
    }
    if (manifest.version === 4) {
      for (const [index, site] of manifest.sites.entries()) {
        if (site.history === undefined)
          context.addIssue({
            code: "custom",
            path: ["sites", index, "history"],
            message: "archive v4 必须包含历史索引",
          });
      }
    }
    if (manifest.version === 5) {
      if (manifest.agentStorage !== undefined)
        context.addIssue({
          code: "custom",
          path: ["agentStorage"],
          message: "archive v5 不允许顶层 Agent Home catalog",
        });
      for (const [index, site] of manifest.sites.entries()) {
        if (site.history === undefined)
          context.addIssue({
            code: "custom",
            path: ["sites", index, "history"],
            message: "archive v5 必须包含历史索引",
          });
        if (site.counts.translations !== undefined)
          context.addIssue({
            code: "custom",
            path: ["sites", index, "counts", "translations"],
            message: "archive v5 counts 不能包含 translations",
          });
      }
    }
    if (manifest.version === 4) {
      for (const [index, site] of manifest.sites.entries()) {
        if (site.counts.translations !== undefined)
          context.addIssue({
            code: "custom",
            path: ["sites", index, "counts", "translations"],
            message: "archive v4 counts 不能包含 translations",
          });
      }
    }
    if (manifest.version === 2 && manifest.agentStorage === undefined) {
      context.addIssue({
        code: "custom",
        path: ["agentStorage"],
        message: "archive v2 必须包含 Agent Home catalog",
      });
    }
  });

const object = z.record(z.string(), z.unknown());
const ArchiveGlobalsSchema = z
  .object({
    settings: object,
    siteData: z.record(z.string(), object),
    memo: object.nullish(),
    globalStore: object.nullish(),
    sharedStore: object.nullish(),
  })
  .passthrough();
const conversation = z
  .object({
    id: z.string().min(1),
    messages: z.array(z.object({ attachments: z.array(z.unknown()).optional() }).passthrough()),
  })
  .passthrough();
const ArchiveSiteDataSchema = z
  .object({
    origin: ArchiveOriginSchema,
    url: z.string().max(2048).optional(),
    convData: z.object({ conversations: z.record(z.string(), conversation) }).passthrough(),
    // v1/v2 may carry the legacy field; archive v4 rejects it explicitly
    // during bundle validation instead of silently normalizing it away.
    inlineConversations: z.array(conversation).optional(),
    runtimeTasks: z.array(
      z.object({ taskId: z.string().min(1), host: z.string().min(1) }).passthrough(),
    ),
    annotations: z.string().nullish(),
    translations: z.string().nullish(),
    annotationsV3: z
      .object({
        schemaVersion: z.literal(3),
        annotations: z.array(z.record(z.string(), z.unknown())),
      })
      .optional(),
    anchorConversations: z
      .array(
        z
          .object({
            id: z.string().min(1),
            mainConvId: z.string().min(1),
          })
          .passthrough()
          .superRefine((row, context) => {
            if ("messages" in row) {
              context.addIssue({
                code: "custom",
                path: ["messages"],
                message: "归档锚点不能嵌入会话正文",
              });
            }
          }),
      )
      .optional(),
    hostSelection: z.string().max(2048).optional(),
    taskState: z.string().nullish(),
  })
  .passthrough()
  .superRefine((data, context) => {
    if (
      data.annotationsV3 !== undefined &&
      (data.annotations !== undefined || data.translations !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        message: "v3 站点归档不能同时包含旧 annotations/translations",
      });
    }
    if (data.url !== undefined) {
      try {
        const url = new URL(data.url);
        if (url.origin !== data.origin || !["http:", "https:"].includes(url.protocol))
          context.addIssue({ code: "custom", path: ["url"], message: "归档页面地址来源不一致" });
      } catch {
        context.addIssue({ code: "custom", path: ["url"], message: "归档页面地址无效" });
      }
    }
  });

export type ArchiveManifest = z.infer<typeof ArchiveManifestSchema>;
export type ArchivePart = z.infer<typeof ArchivePartSchema>;
export type ArchiveGlobals = z.infer<typeof ArchiveGlobalsSchema>;
export type ArchiveSiteData = z.infer<typeof ArchiveSiteDataSchema>;
export type ArchiveHistory = z.infer<typeof ArchiveHistorySchema>;
/** Provider-specific identity attached in memory to a listed snapshot. */
export interface ArchiveSnapshotMetadata {
  sourceId?: string;
}
export type ArchiveManifestWithMetadata = ArchiveManifest & ArchiveSnapshotMetadata;
export interface ArchiveSummary {
  id: string;
  sourceId?: string;
  version: ArchiveManifest["version"];
  createdAt: number;
  sites: number;
  counts: z.infer<typeof ArchiveCountsSchema>;
  coverage: { knownOrigins: string[]; missingOrigins: string[]; limitations: string[] };
}

export function summarizeArchive(manifest: ArchiveManifestWithMetadata): ArchiveSummary {
  const counts = manifest.sites.reduce(
    (total, site) => ({
      conversations: total.conversations + site.counts.conversations,
      annotations: total.annotations + site.counts.annotations,
      translations: total.translations + (site.counts.translations ?? 0),
      attachments: total.attachments + site.counts.attachments,
      tasks: total.tasks + site.counts.tasks,
    }),
    { conversations: 0, annotations: 0, translations: 0, attachments: 0, tasks: 0 },
  );
  return {
    id: manifest.id,
    ...(typeof manifest.sourceId === "string" && manifest.sourceId.length > 0
      ? { sourceId: manifest.sourceId }
      : {}),
    version: manifest.version,
    createdAt: manifest.createdAt,
    sites: manifest.sites.length,
    counts,
    coverage: manifest.coverage,
  };
}
export interface ArchiveReadOptions {
  signal?: AbortSignal;
  maxBytes?: number;
  maxChunks?: number;
  /** Provider-specific immutable object identity for duplicate logical IDs. */
  sourceId?: string;
}

export function createArchiveHistoryIndex(
  origin: string,
  data: Pick<ArchiveSiteData, "convData">,
): ArchiveHistory {
  const conversations = Object.entries(data.convData.conversations)
    .map(([id, conversation]) => ({
      id,
      title:
        typeof conversation.title === "string" && conversation.title.trim()
          ? conversation.title.slice(0, 300)
          : "未命名会话",
      createdAt:
        typeof conversation.createdAt === "number" &&
        Number.isSafeInteger(conversation.createdAt) &&
        conversation.createdAt >= 0
          ? conversation.createdAt
          : 0,
      updatedAt:
        typeof conversation.updatedAt === "number" &&
        Number.isSafeInteger(conversation.updatedAt) &&
        conversation.updatedAt >= 0
          ? conversation.updatedAt
          : 0,
    }))
    .sort(
      (left, right) =>
        right.updatedAt - left.updatedAt ||
        right.createdAt - left.createdAt ||
        left.id.localeCompare(right.id),
    );
  return { url: `${origin}/`, conversations };
}

function validateArchiveHistoryIndex(
  origin: string,
  history: ArchiveHistory | undefined,
  data?: ArchiveSiteData,
): void {
  if (history === undefined) invalid("archive v3 缺少历史索引");
  let url: URL;
  try {
    url = new URL(history.url);
  } catch {
    invalid("归档历史索引页面地址无效");
  }
  if (url.origin !== origin || !["http:", "https:"].includes(url.protocol))
    invalid("归档历史索引页面地址无效");
  const ids = new Set<string>();
  for (const item of history.conversations) {
    if (ids.has(item.id)) invalid("归档历史索引含有重复会话");
    ids.add(item.id);
  }
  if (data !== undefined) {
    const expected = createArchiveHistoryIndex(origin, data);
    if (JSON.stringify(expected) !== JSON.stringify(history))
      invalid("归档历史索引与会话正文不一致");
  }
}
export type ArchiveChunkReader = (hash: string) => Promise<unknown>;

function invalid(message: string): never {
  throw domainError("INVALID_CONFIGURATION", message);
}

function byteLimit(options: ArchiveReadOptions): number {
  const limit = options.maxBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 1) invalid("归档读取配额无效");
  return limit;
}

function chunkLimit(options: ArchiveReadOptions): number {
  const limit = options.maxChunks ?? MAX_ARCHIVE_REFS;
  if (!Number.isSafeInteger(limit) || limit < 1) invalid("归档分块配额无效");
  return limit;
}

export async function archiveHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createArchivePart(
  value: unknown,
  chunks: Map<string, string>,
  options: ArchiveReadOptions = {},
): Promise<ArchivePart> {
  options.signal?.throwIfAborted();
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    invalid("归档内容不可序列化");
  }
  if (text === undefined) invalid("归档内容不可序列化");
  const bytes = encoder.encode(text).byteLength;
  if (bytes > byteLimit(options)) invalid("归档内容超过读取配额");
  const refs: ArchivePart["chunks"] = [];
  for (let start = 0; start < text.length; ) {
    options.signal?.throwIfAborted();
    if (refs.length >= chunkLimit(options)) invalid("归档分块数量超过读取配额");
    let end = Math.min(start + 131_072, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    const data = text.slice(start, end);
    const hash = await archiveHash(data);
    options.signal?.throwIfAborted();
    chunks.set(hash, data);
    refs.push({ hash, bytes: encoder.encode(data).byteLength });
    start = end;
  }
  return ArchivePartSchema.parse({ bytes, chunks: refs });
}

function validatePartSize(part: ArchivePart, maxBytes: number, maxChunks: number): void {
  if (part.chunks.length > maxChunks) invalid("归档分块数量超过读取配额");
  const bytes = part.chunks.reduce((sum, ref) => sum + ref.bytes, 0);
  if (bytes !== part.bytes || bytes > maxBytes) invalid("归档字节数不一致或超过读取配额");
}

export async function readArchivePart(
  raw: unknown,
  readChunk: ArchiveChunkReader,
  options: ArchiveReadOptions = {},
): Promise<unknown> {
  options.signal?.throwIfAborted();
  const part = ArchivePartSchema.parse(raw);
  validatePartSize(part, byteLimit(options), chunkLimit(options));
  const values: string[] = [];
  for (const ref of part.chunks) {
    options.signal?.throwIfAborted();
    const data = await readChunk(ref.hash);
    options.signal?.throwIfAborted();
    const dataBytes = typeof data === "string" ? encoder.encode(data).byteLength : -1;
    if (
      typeof data !== "string" ||
      dataBytes > MAX_ARCHIVE_CHUNK_BYTES ||
      dataBytes !== ref.bytes ||
      (await archiveHash(data)) !== ref.hash
    ) {
      invalid("归档块缺失或完整性校验失败");
    }
    options.signal?.throwIfAborted();
    values.push(data);
  }
  try {
    return JSON.parse(values.join("")) as unknown;
  } catch {
    invalid("归档内容不是有效 JSON");
  }
}

export function archiveSiteCounts(data: ArchiveSiteData): z.infer<typeof ArchiveCountsSchema> {
  const auxiliary = new Map<string, unknown>();
  for (const key of ["annotations", "translations", "taskState"] as const) {
    const raw = data[key];
    if (raw == null) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      invalid("站点辅助数据不是有效 JSON");
    }
    if (key === "taskState" ? !object.safeParse(value).success : !Array.isArray(value))
      invalid("站点辅助数据格式无效");
    auxiliary.set(key, value);
  }
  for (const [id, item] of Object.entries(data.convData.conversations)) {
    if (id !== item.id) invalid("归档会话 ID 不一致");
  }
  const length = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  const conversations = Object.values(data.convData.conversations);
  return {
    conversations: conversations.length,
    annotations: data.annotationsV3?.annotations.length ?? length(auxiliary.get("annotations")),
    translations: data.annotationsV3 ? 0 : length(auxiliary.get("translations")),
    attachments: [...conversations, ...(data.inlineConversations ?? [])].reduce(
      (sum, item) =>
        sum +
        item.messages.reduce((count, message) => count + (message.attachments?.length ?? 0), 0),
      0,
    ),
    tasks: data.runtimeTasks.length,
  };
}

export async function validateArchiveBundle(
  raw: unknown,
  readChunk: ArchiveChunkReader,
  options: ArchiveReadOptions = {},
): Promise<{
  manifest: ArchiveManifest;
  globals: ArchiveGlobals;
  sites: Array<{
    entry: ArchiveManifest["sites"][number];
    data: ArchiveSiteData;
    fileSystem?: { catalog: unknown; contents: unknown[] };
  }>;
  agentStorage?: unknown;
}> {
  options.signal?.throwIfAborted();
  const manifest = ArchiveManifestSchema.parse(raw);
  const parts = [
    manifest.globals,
    ...manifest.sites.flatMap(({ data, fileSystem }) => [
      data,
      ...(fileSystem === undefined ? [] : [fileSystem.catalog, ...fileSystem.contents]),
    ]),
    ...(manifest.agentStorage ? [manifest.agentStorage] : []),
  ];
  const maxBytes = byteLimit(options);
  const maxChunks = chunkLimit(options);
  let total = 0;
  let refs = 0;
  for (const [index, part] of parts.entries()) {
    const isCatalog = manifest.agentStorage !== undefined && index === parts.length - 1;
    const partMaxBytes = Math.min(
      maxBytes,
      isCatalog ? ARCHIVE_CATALOG_MAX_BYTES : ARCHIVE_HISTORY_MAX_BYTES,
    );
    const partMaxChunks = Math.min(
      maxChunks,
      isCatalog ? ARCHIVE_CATALOG_MAX_CHUNKS : ARCHIVE_HISTORY_MAX_CHUNKS,
    );
    validatePartSize(part, partMaxBytes, partMaxChunks);
    total += part.bytes;
    refs += part.chunks.length;
    if (total > maxBytes || refs > MAX_ARCHIVE_REFS) invalid("归档总量超过读取配额");
  }
  const globals = ArchiveGlobalsSchema.parse(
    await readArchivePart(manifest.globals, readChunk, {
      ...options,
      maxBytes: Math.min(maxBytes, ARCHIVE_GLOBAL_MAX_BYTES),
      maxChunks: Math.min(maxChunks, ARCHIVE_HISTORY_MAX_CHUNKS),
    }),
  );
  const sites: Array<{
    entry: ArchiveManifest["sites"][number];
    data: ArchiveSiteData;
    fileSystem?: { catalog: unknown; contents: unknown[] };
  }> = [];
  for (const entry of manifest.sites) {
    const data = ArchiveSiteDataSchema.parse(
      await readArchivePart(entry.data, readChunk, {
        ...options,
        maxBytes: Math.min(maxBytes, ARCHIVE_HISTORY_MAX_BYTES),
        maxChunks: Math.min(maxChunks, ARCHIVE_HISTORY_MAX_CHUNKS),
      }),
    );
    if (data.origin !== entry.origin) invalid("归档站点来源不一致");
    if (manifest.version === 4 || manifest.version === 5) {
      if (Object.hasOwn(data, "inlineConversations"))
        invalid(`archive v${manifest.version} 站点不能包含 inlineConversations`);
      const allowedFields = new Set([
        "origin",
        "url",
        "convData",
        "annotationsV3",
        "anchorConversations",
        "runtimeTasks",
        "taskState",
        "hostSelection",
      ]);
      const unknownFields = Object.keys(data).filter((field) => !allowedFields.has(field));
      if (unknownFields.length)
        invalid(`archive v${manifest.version} 站点包含不允许的字段：${unknownFields.join(", ")}`);
    }
    if (
      (manifest.version === 3 || manifest.version === 4 || manifest.version === 5) &&
      (data.annotationsV3 === undefined ||
        data.annotations !== undefined ||
        data.translations !== undefined)
    ) {
      invalid("archive v3 站点必须只包含 annotationsV3");
    }
    if (manifest.version === 3 || manifest.version === 4 || manifest.version === 5)
      validateArchiveHistoryIndex(entry.origin, entry.history, data);
    if (
      (manifest.version === 4 || manifest.version === 5) &&
      (data.url === undefined ||
        data.annotationsV3 === undefined ||
        data.anchorConversations === undefined ||
        data.runtimeTasks === undefined ||
        data.anchorConversations.some((row) => !row.id || !row.mainConvId || "messages" in row))
    )
      invalid(`archive v${manifest.version} 站点字段无效`);
    const counts = archiveSiteCounts(data);
    if (
      Object.entries(counts).some(([key, value]) =>
        (manifest.version === 4 || manifest.version === 5) && key === "translations"
          ? false
          : entry.counts[key as keyof typeof counts] !== value,
      )
    )
      invalid("归档数量与内容不一致");
    const fileSystem =
      entry.fileSystem === undefined
        ? undefined
        : {
            catalog: await readArchivePart(entry.fileSystem.catalog, readChunk, {
              ...options,
              maxBytes: Math.min(maxBytes, ARCHIVE_CATALOG_MAX_BYTES),
              maxChunks: Math.min(maxChunks, ARCHIVE_HISTORY_MAX_CHUNKS),
            }),
            contents: await Promise.all(
              entry.fileSystem.contents.map((part) =>
                readArchivePart(part, readChunk, {
                  ...options,
                  maxBytes: Math.min(maxBytes, 2 * 1024 * 1024),
                  maxChunks: Math.min(maxChunks, ARCHIVE_HISTORY_MAX_CHUNKS),
                }),
              ),
            ),
          };
    sites.push({ entry, data, ...(fileSystem === undefined ? {} : { fileSystem }) });
  }
  const agentStorage =
    manifest.agentStorage === undefined
      ? undefined
      : await readArchivePart(manifest.agentStorage, readChunk, {
          ...options,
          maxBytes: Math.min(maxBytes, ARCHIVE_CATALOG_MAX_BYTES),
          maxChunks: Math.min(maxChunks, ARCHIVE_CATALOG_MAX_CHUNKS),
        });
  return { manifest, globals, sites, ...(agentStorage === undefined ? {} : { agentStorage }) };
}
