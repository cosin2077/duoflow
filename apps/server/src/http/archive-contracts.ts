import { z } from "zod";
import {
  ArchiveChunkHashSchema,
  ArchivePartSchema,
  MAX_ARCHIVE_CHUNK_BYTES,
} from "./content-contracts.js";

export const MAX_FILE_SYSTEM_CONTENT_BYTES = 30 * 1024 * 1024;
export const MAX_FILE_SYSTEM_CATALOG_ENTRIES = 10_000;
export const MAX_FILE_SYSTEM_CATALOG_BYTES = 256 * 1024 * 1024;

export const ArchiveSnapshotIdSchema = z.string().regex(/^snapshot_[a-f0-9]{32}$/);
export const ArchiveDeviceIdSchema = z.string().regex(/^device_[a-f0-9]{32}$/);
export const ArchiveRevisionSchema = z.string().regex(/^[a-f0-9]{32}$/);

const ArchiveDeviceSchema = z
  .object({
    id: ArchiveDeviceIdSchema,
    name: z.string().min(1).max(200),
  })
  .strict();

const ArchiveOriginSchema = z
  .string()
  .max(2048)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
      } catch {
        return false;
      }
    },
    { message: "归档来源必须是规范 HTTP(S) 原点" },
  );

const ArchiveCountsSchema = z
  .object({
    conversations: z.number().int().nonnegative(),
    annotations: z.number().int().nonnegative(),
    attachments: z.number().int().nonnegative(),
    tasks: z.number().int().nonnegative(),
  })
  .strict();

const ArchiveHistoryConversationSchema = z
  .object({
    id: z.string().min(1).max(200),
    title: z.string().max(300),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

const ArchiveHistoryIndexSchema = z
  .object({
    url: z.string().url().max(4096),
    conversations: z.array(ArchiveHistoryConversationSchema).max(10_000),
  })
  .strict();

const ArchiveFileSourceSchema = z
  .object({
    kind: z.string().min(1).max(128),
    ref: z.string().min(1).max(1024).nullable().optional(),
    callId: z.string().min(1).max(256).optional(),
    messageId: z.string().min(1).max(256).optional(),
    url: z.string().url().max(4096).optional(),
  })
  .strict();

const ArchiveFileCaptureSchema = z
  .object({
    complete: z.boolean(),
    reason: z.string().max(2000).optional(),
  })
  .strict();

const ArchiveFileChunkSchema = z
  .object({
    chunkIndex: z.number().int().nonnegative(),
    bytes: z.number().int().positive().max(MAX_FILE_SYSTEM_CONTENT_BYTES),
    hash: ArchiveChunkHashSchema,
  })
  .strict();

const ArchiveFileEntrySchema = z
  .object({
    workspaceId: z.string().min(1).max(512),
    path: z.string().min(1).max(4096),
    fileId: z.string().min(1).max(1024),
    currentVersionId: z.string().min(1).max(1024),
    currentFileRef: z.string().min(1).max(1024),
    revision: z.string().min(1).max(1024),
    updatedAt: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative().max(MAX_FILE_SYSTEM_CONTENT_BYTES),
    contentType: z
      .string()
      .regex(/^[^\s/]+\/[^\s]+$/)
      .max(256),
    encoding: z.literal("utf-8").optional(),
    createdAt: z.number().int().nonnegative(),
    deletedAt: z.number().int().nonnegative().nullable(),
    generation: z.string().max(1024).nullable(),
  })
  .strict();

const ArchiveFileVersionSchema = z
  .object({
    workspaceId: z.string().min(1).max(512),
    path: z.string().min(1).max(4096),
    fileId: z.string().min(1).max(1024),
    versionId: z.string().min(1).max(1024),
    fileRef: z.string().min(1).max(1024),
    revision: z.string().min(1).max(1024),
    bytes: z.number().int().nonnegative().max(MAX_FILE_SYSTEM_CONTENT_BYTES),
    contentHash: ArchiveChunkHashSchema,
    contentType: z
      .string()
      .regex(/^[^\s/]+\/[^\s]+$/)
      .max(256),
    encoding: z.literal("utf-8").optional(),
    isText: z.boolean(),
    chars: z.number().int().nonnegative().nullable().optional(),
    lines: z.number().int().nonnegative().nullable().optional(),
    chunks: z.array(ArchiveFileChunkSchema).max(MAX_FILE_SYSTEM_CATALOG_ENTRIES),
    chunkCount: z.number().int().nonnegative().max(MAX_FILE_SYSTEM_CATALOG_ENTRIES),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    generation: z.string().max(1024).nullable(),
    source: ArchiveFileSourceSchema,
    capture: ArchiveFileCaptureSchema,
    retention: z.enum(["referenced", "pinned", "temporary"]),
    staged: z.boolean(),
  })
  .strict();

const ArchiveFileReferenceSchema = z
  .object({
    workspaceId: z.string().min(1).max(512),
    fileRef: z.string().min(1).max(1024),
    versionId: z.string().min(1).max(1024),
    fileId: z.string().min(1).max(1024),
    path: z.string().min(1).max(4096),
    ownerConvId: z.string().max(1024).nullable().optional(),
    convId: z.string().max(1024).nullable().optional(),
    generation: z.string().max(1024).nullable(),
    reason: z.string().min(1).max(128),
    createdAt: z.number().int().nonnegative(),
    aliasOf: z.string().min(1).max(1024).optional(),
  })
  .strict();

const ArchiveFileContentPartSchema = z
  .object({
    partId: z.string().min(1).max(2048),
    workspaceId: z.string().min(1).max(512),
    path: z.string().min(1).max(4096),
    versionId: z.string().min(1).max(1024),
    fileRef: z.string().min(1).max(1024),
    chunkIndex: z.number().int().nonnegative(),
    bytes: z.number().int().positive().max(MAX_FILE_SYSTEM_CONTENT_BYTES),
    hash: ArchiveChunkHashSchema,
  })
  .strict();

export const ArchiveFileSystemCatalogSchema = z
  .object({
    schemaVersion: z.literal(1),
    scope: z.literal("local-origin"),
    storageKind: z.literal("browser-indexeddb"),
    workspaceId: z.string().min(1).max(512),
    generation: z.string().max(1024).nullable(),
    generations: z.record(z.string().min(1).max(512), z.string().max(1024).nullable()).optional(),
    bytes: z.number().int().nonnegative(),
    entries: z.array(ArchiveFileEntrySchema).max(MAX_FILE_SYSTEM_CATALOG_ENTRIES),
    versions: z.array(ArchiveFileVersionSchema).max(MAX_FILE_SYSTEM_CATALOG_ENTRIES),
    references: z.array(ArchiveFileReferenceSchema).max(50_000),
    contentParts: z.array(ArchiveFileContentPartSchema).max(50_000),
  })
  .strict();

export const ArchiveFilePayloadSchema = z
  .object({
    encoding: z.literal("base64"),
    data: z.string().regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  })
  .strict();

export const ArchiveFileSystemSchema = z
  .object({
    catalog: ArchivePartSchema,
    contents: z.array(ArchivePartSchema).max(10_000),
  })
  .strict();

const ArchiveSiteV5Schema = z
  .object({
    origin: ArchiveOriginSchema,
    revision: ArchiveRevisionSchema,
    updatedAt: z.number().int().nonnegative(),
    data: ArchivePartSchema,
    counts: ArchiveCountsSchema,
    history: ArchiveHistoryIndexSchema,
    fileSystem: ArchiveFileSystemSchema.optional(),
  })
  .strict();

const ArchiveManifestFieldsSchema = z
  .object({
    app: z.literal("web-assist-archive"),
    id: ArchiveSnapshotIdSchema,
    createdAt: z.number().int().nonnegative(),
    device: ArchiveDeviceSchema,
    globals: ArchivePartSchema,
    sites: z.array(ArchiveSiteV5Schema),
    coverage: z
      .object({
        knownOrigins: z.array(ArchiveOriginSchema),
        missingOrigins: z.array(ArchiveOriginSchema),
        limitations: z.array(z.string().max(2000)),
      })
      .strict(),
  })
  .strict();

type ArchiveManifestFields = z.infer<typeof ArchiveManifestFieldsSchema>;

function validateArchiveCoverage(manifest: ArchiveManifestFields, context: z.RefinementCtx): void {
  const siteOrigins = new Set(manifest.sites.map((site) => site.origin));
  const knownOrigins = new Set(manifest.coverage.knownOrigins);
  const missingOrigins = new Set(manifest.coverage.missingOrigins);
  if (siteOrigins.size !== manifest.sites.length)
    context.addIssue({ code: "custom", path: ["sites"], message: "归档快照不能包含重复来源" });
  if (knownOrigins.size !== manifest.coverage.knownOrigins.length)
    context.addIssue({
      code: "custom",
      path: ["coverage", "knownOrigins"],
      message: "已知来源不能重复",
    });
  if (missingOrigins.size !== manifest.coverage.missingOrigins.length)
    context.addIssue({
      code: "custom",
      path: ["coverage", "missingOrigins"],
      message: "缺失来源不能重复",
    });
  for (const origin of siteOrigins) {
    if (!knownOrigins.has(origin))
      context.addIssue({ code: "custom", path: ["coverage"], message: "站点来源必须列入已知来源" });
  }
  for (const origin of missingOrigins) {
    if (!knownOrigins.has(origin))
      context.addIssue({ code: "custom", path: ["coverage"], message: "缺失来源必须列入已知来源" });
  }
  for (const origin of knownOrigins) {
    if (siteOrigins.has(origin) === missingOrigins.has(origin))
      context.addIssue({
        code: "custom",
        path: ["coverage"],
        message: "每个已知来源必须恰好为已归档或缺失",
      });
  }
}

export const ArchiveManifestV5Schema = ArchiveManifestFieldsSchema.extend({
  version: z.literal(5),
})
  .strict()
  .superRefine((manifest, context) => {
    validateArchiveCoverage(manifest, context);
    for (const [index, site] of manifest.sites.entries()) {
      const historyIds = new Set(site.history.conversations.map((conversation) => conversation.id));
      if (historyIds.size !== site.history.conversations.length) {
        context.addIssue({
          code: "custom",
          path: ["sites", index, "history", "conversations"],
          message: "归档历史索引不能包含重复会话标识",
        });
      }
      if (historyIds.size !== site.counts.conversations) {
        context.addIssue({
          code: "custom",
          path: ["sites", index, "history", "conversations"],
          message: "归档历史索引必须覆盖站点中的全部会话",
        });
      }
      try {
        const url = new URL(site.history.url);
        if (url.origin !== site.origin || !["http:", "https:"].includes(url.protocol)) {
          context.addIssue({
            code: "custom",
            path: ["sites", index, "history", "url"],
            message: "归档历史索引页面地址必须属于站点来源",
          });
        }
      } catch {
        context.addIssue({
          code: "custom",
          path: ["sites", index, "history", "url"],
          message: "归档历史索引页面地址无效",
        });
      }
    }
  });

export const ArchiveManifestSchema = ArchiveManifestV5Schema;

export type ArchiveManifest = z.infer<typeof ArchiveManifestSchema>;
export type ArchiveManifestV5 = z.infer<typeof ArchiveManifestV5Schema>;
export type ArchiveFileSystemCatalog = z.infer<typeof ArchiveFileSystemCatalogSchema>;
export type ArchiveFileSystem = z.infer<typeof ArchiveFileSystemSchema>;
export type ArchiveFilePayload = z.infer<typeof ArchiveFilePayloadSchema>;

export const ArchiveChunkCheckBodySchema = z
  .object({ hashes: z.array(ArchiveChunkHashSchema).max(10_000) })
  .strict();
export const ArchiveChunkParamsSchema = z.object({ hash: ArchiveChunkHashSchema }).strict();
export const ArchiveChunkPutBodySchema = z
  .object({
    data: z
      .string()
      .describe(
        "原始 UTF-8 文本明文（不是 base64）。chunk hash 是该字符串 UTF-8 编码字节的 SHA-256。",
      )
      .refine((value) => Buffer.byteLength(value, "utf8") <= MAX_ARCHIVE_CHUNK_BYTES, {
        message: "归档块 UTF-8 字节数不能超过 512 KiB",
      }),
  })
  .strict();
export const ArchiveSnapshotParamsSchema = z.object({ id: ArchiveSnapshotIdSchema }).strict();
export const ArchiveSnapshotPutBodySchema = z.object({ manifest: ArchiveManifestSchema }).strict();
export const ArchiveSnapshotListQuerySchema = z
  .object({
    cursor: ArchiveSnapshotIdSchema.optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    detail: z.enum(["summary", "full"]).optional().default("summary"),
  })
  .strict();

export const ArchiveChunkCheckResponseSchema = z.object({
  ok: z.literal(true),
  missing: z.array(ArchiveChunkHashSchema),
});
export const ArchiveChunkPutResponseSchema = z.object({
  ok: z.literal(true),
  hash: ArchiveChunkHashSchema,
  bytes: z.number().int().nonnegative(),
});
export const ArchiveChunkGetResponseSchema = z.object({
  ok: z.literal(true),
  data: z.string().describe("上传时的同一份原始 UTF-8 文本明文（不是 base64）。"),
});
export const ArchiveSnapshotPutResponseSchema = z.object({
  ok: z.literal(true),
  id: ArchiveSnapshotIdSchema,
});
export const ArchiveSnapshotSummarySchema = z
  .object({
    app: z.literal("web-assist-archive"),
    version: z.literal(5),
    id: ArchiveSnapshotIdSchema,
    createdAt: z.number().int().nonnegative(),
    device: ArchiveDeviceSchema,
    siteCount: z.number().int().nonnegative(),
    knownOriginCount: z.number().int().nonnegative(),
    missingOriginCount: z.number().int().nonnegative(),
    totalChunks: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    fileSystemBytes: z.number().int().nonnegative(),
    fileCount: z.number().int().nonnegative(),
  })
  .strict();
export const ArchiveSnapshotListResponseSchema = z.object({
  ok: z.literal(true),
  snapshots: z.array(z.union([ArchiveSnapshotSummarySchema, ArchiveManifestSchema])),
  nextCursor: ArchiveSnapshotIdSchema.nullable(),
});
export const ArchiveSnapshotGetResponseSchema = z.object({
  ok: z.literal(true),
  manifest: ArchiveManifestSchema,
});
export const ArchiveSnapshotDeleteResponseSchema = z.object({
  ok: z.literal(true),
  id: ArchiveSnapshotIdSchema,
  deleted: z.boolean(),
});
