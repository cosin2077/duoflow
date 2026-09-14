import { z } from "zod";

export const AgentStorageProviderSchema = z.enum(["default", "drive", "server"]);
export const AgentStorageContentTypeSchema = z.enum(["text/plain", "application/json"]);
export const AgentStorageActionSchema = z.enum(["list", "get", "put", "delete"]);
export const AgentStoragePathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !Array.from(value, (char) => char.charCodeAt(0)).some((code) => code <= 31 || code === 127),
    "path 必须是相对路径且不能包含控制字符",
  )
  .refine(
    (value) =>
      !value
        .split("/")
        .some(
          (part) =>
            !part || part === "." || part === ".." || part.toLowerCase().endsWith(".wa-meta.json"),
        ),
    "path 含有非法段",
  );

export const AgentStorageListPathSchema = z
  .string()
  .max(1024)
  .refine((value) => {
    const normalized = value.replace(/\/+$/u, "");
    if (normalized === "") return true;
    return AgentStoragePathSchema.safeParse(normalized).success;
  }, "list path 必须是 Agent Home 内的相对目录路径");

export const AgentStorageInputSchema = z
  .object({
    action: AgentStorageActionSchema,
    provider: AgentStorageProviderSchema.default("default"),
    path: z.string().max(1024).optional(),
    recursive: z.boolean().default(false),
    limit: z.number().int().min(1).max(65_536).optional(),
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    cursor: z.string().max(16_384).optional(),
    content: z.string().optional(),
    contentType: AgentStorageContentTypeSchema.optional(),
    ifMatch: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    ifNoneMatch: z.literal(true).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.action === "list" && value.limit !== undefined && value.limit > 100)
      context.addIssue({ code: "custom", path: ["limit"], message: "list limit 最大 100" });
    if (
      value.action === "list" &&
      value.path !== undefined &&
      !AgentStorageListPathSchema.safeParse(value.path).success
    )
      context.addIssue({ code: "custom", path: ["path"], message: "list path 无效" });
    if (
      value.action !== "list" &&
      value.path !== undefined &&
      !AgentStoragePathSchema.safeParse(value.path).success
    )
      context.addIssue({ code: "custom", path: ["path"], message: "path 无效" });
    if (["get", "put", "delete"].includes(value.action) && !value.path)
      context.addIssue({ code: "custom", path: ["path"], message: "此操作需要 path" });
    if (value.action === "put" && (value.content === undefined || value.contentType === undefined))
      context.addIssue({
        code: "custom",
        path: ["content"],
        message: "put 需要 content 与 contentType",
      });
    if (value.ifMatch !== undefined && value.ifNoneMatch === true)
      context.addIssue({ code: "custom", message: "ifMatch 与 ifNoneMatch 不能同时使用" });
  });

export type AgentStorageInput = z.infer<typeof AgentStorageInputSchema>;

const AgentStorageEtagSchema = z.string().regex(/^[a-f0-9]{64}$/u);

export const AgentStorageFileSchema = z
  .object({
    type: z.literal("file").optional(),
    path: AgentStoragePathSchema,
    content: z.string(),
    contentType: AgentStorageContentTypeSchema,
    bytes: z.number().int().nonnegative(),
    etag: AgentStorageEtagSchema,
    updatedAt: z.number().finite().nonnegative(),
  })
  .strict();

export const AgentStorageFileMetadataSchema = AgentStorageFileSchema.omit({ content: true });

export const AgentStorageDirectorySchema = z
  .object({
    type: z.literal("directory"),
    path: AgentStorageListPathSchema,
    updatedAt: z.number().finite().nonnegative(),
  })
  .strict();

export const AgentStorageListEntrySchema = z.union([
  AgentStorageDirectorySchema,
  AgentStorageFileMetadataSchema,
]);

export const AgentStorageListResultSchema = z
  .object({
    ok: z.literal(true),
    entries: z.array(AgentStorageListEntrySchema),
    truncated: z.boolean(),
    nextCursor: z.string().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.truncated && value.nextCursor === undefined) {
      context.addIssue({
        code: "custom",
        path: ["nextCursor"],
        message: "截断列表必须返回 nextCursor",
      });
    }
    if (!value.truncated && value.nextCursor !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["nextCursor"],
        message: "完整列表不能返回 nextCursor",
      });
    }
  });

export const AgentStorageGetResultSchema = z
  .object({ ok: z.literal(true), file: AgentStorageFileSchema })
  .strict();

export const AgentStoragePutResultSchema = z
  .object({ ok: z.literal(true), file: AgentStorageFileMetadataSchema })
  .strict();

export const AgentStorageDeleteResultSchema = z
  .object({ ok: z.literal(true), path: AgentStoragePathSchema, deleted: z.literal(true) })
  .strict();

export const AgentStorageCatalogFileSchema = z
  .object({
    provider: AgentStorageProviderSchema,
    path: AgentStoragePathSchema,
    contentType: AgentStorageContentTypeSchema,
    content: z.string(),
  })
  .strict();

export const AgentStorageCatalogSchema = z
  .object({ version: z.literal(1), files: z.array(AgentStorageCatalogFileSchema) })
  .strict();

export const AgentStorageAdapterInputSchema = z
  .object({
    path: z.string().optional(),
    recursive: z.boolean().optional(),
    limit: z.number().int().min(1).max(65_536).optional(),
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    cursor: z.string().max(16_384).optional(),
    content: z.string().optional(),
    contentType: AgentStorageContentTypeSchema.optional(),
    ifMatch: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    ifNoneMatch: z.literal(true).optional(),
  })
  .superRefine((value, context) => {
    if (value.ifMatch !== undefined && value.ifNoneMatch === true) {
      context.addIssue({ code: "custom", message: "ifMatch 与 ifNoneMatch 不能同时使用" });
    }
  })
  .strict();

export type AgentStorageFile = z.infer<typeof AgentStorageFileSchema>;
export type AgentStorageFileMetadata = z.infer<typeof AgentStorageFileMetadataSchema>;
export type AgentStorageListEntry = z.infer<typeof AgentStorageListEntrySchema>;
export type AgentStorageListResult = z.infer<typeof AgentStorageListResultSchema>;
export type AgentStorageGetResult = z.infer<typeof AgentStorageGetResultSchema>;
export type AgentStoragePutResult = z.infer<typeof AgentStoragePutResultSchema>;
export type AgentStorageDeleteResult = z.infer<typeof AgentStorageDeleteResultSchema>;
export type AgentStorageCatalogFile = z.infer<typeof AgentStorageCatalogFileSchema>;
export type AgentStorageCatalog = z.infer<typeof AgentStorageCatalogSchema>;
export type AgentStorageAdapterInput = z.infer<typeof AgentStorageAdapterInputSchema>;

export interface AgentStorageAdapter {
  list(input: AgentStorageAdapterInput): Promise<AgentStorageListResult>;
  get(input: AgentStorageAdapterInput): Promise<AgentStorageGetResult>;
  put(input: AgentStorageAdapterInput): Promise<AgentStoragePutResult>;
  delete(input: AgentStorageAdapterInput): Promise<AgentStorageDeleteResult>;
}
