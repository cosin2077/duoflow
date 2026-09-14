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
