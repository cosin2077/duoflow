import { z } from "zod";

import { DomainErrorSchema } from "./errors";
import { ToolDefinitionSchema } from "./tools";

const NativeRequestBase = {
  version: z.literal(1),
  id: z.string().min(1).max(128),
};

export const NativeFilesystemReadParamsSchema = z
  .object({
    rootId: z.string().min(1),
    path: z.string().min(1),
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
    offset: z.number().int().min(0).optional(),
    maxBytes: z
      .number()
      .int()
      .positive()
      .max(32 * 1024 * 1024)
      .optional(),
    maxChars: z.number().int().positive().max(200_000).optional(),
  })
  .strict();
export const NativeFilesystemWriteParamsSchema = z
  .object({
    rootId: z.string().min(1),
    path: z.string().min(1),
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
    data: z.string(),
    overwrite: z.boolean().default(false),
  })
  .strict();
export const NativeFilesystemListParamsSchema = z
  .object({ rootId: z.string().min(1), path: z.string().default(".") })
  .strict();
export const NativeTtsSpeakParamsSchema = z
  .object({
    text: z.string().min(1).max(20_000),
    voice: z
      .string()
      .regex(/^[\p{L}\p{N}_. -]{1,80}$/u)
      .optional(),
    rate: z.number().int().min(90).max(500).optional(),
  })
  .strict();
export const NativeBackupSaveParamsSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
    data: z.string().min(1),
    overwrite: z.boolean().default(false),
  })
  .strict();
export const NativeBackupLoadParamsSchema = z
  .object({ name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/) })
  .strict();
export const NativeToolsCallParamsSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
const HttpUrlSchema = z.string().url().max(8_000);
export const NativeHttpFetchParamsSchema = z
  .object({
    url: HttpUrlSchema,
    maxBytes: z
      .number()
      .int()
      .positive()
      .max(10 * 1024 * 1024)
      .default(2 * 1024 * 1024),
  })
  .strict();
export const NativeHttpFetchBatchParamsSchema = z
  .object({
    urls: z.array(HttpUrlSchema).min(1).max(20),
    maxBytes: z
      .number()
      .int()
      .positive()
      .max(10 * 1024 * 1024)
      .default(2 * 1024 * 1024),
  })
  .strict();
export const NativeDynamicToolDefinitionsSchema = ToolDefinitionSchema.array().max(64);

export const NativeRequestSchema = z.discriminatedUnion("method", [
  z.object({ ...NativeRequestBase, method: z.literal("health"), params: z.object({}).strict() }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("cancel"),
    params: z.object({ requestId: z.string().min(1).max(128) }).strict(),
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("filesystem.read"),
    params: NativeFilesystemReadParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("filesystem.write"),
    params: NativeFilesystemWriteParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("filesystem.list"),
    params: NativeFilesystemListParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("tts.speak"),
    params: NativeTtsSpeakParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("backup.save"),
    params: NativeBackupSaveParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("backup.load"),
    params: NativeBackupLoadParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("tools.list"),
    params: z.object({}).strict(),
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("tools.call"),
    params: NativeToolsCallParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("http.fetch"),
    params: NativeHttpFetchParamsSchema,
  }),
  z.object({
    ...NativeRequestBase,
    method: z.literal("http.fetch_batch"),
    params: NativeHttpFetchBatchParamsSchema,
  }),
]);

const NativeSuccessSchema = z
  .object({
    version: z.literal(1),
    id: z.string().min(1).max(128),
    ok: z.literal(true),
    value: z.unknown(),
  })
  .strict();

const NativeFailureSchema = z
  .object({
    version: z.literal(1),
    id: z.string().min(1).max(128),
    ok: z.literal(false),
    error: DomainErrorSchema,
  })
  .strict();

export const NativeResponseSchema = z.discriminatedUnion("ok", [
  NativeSuccessSchema,
  NativeFailureSchema,
]);

export const NativeChunkSchema = z
  .object({
    version: z.literal(1),
    id: z.string().min(1).max(128),
    kind: z.literal("chunk"),
    index: z.number().int().nonnegative(),
    total: z.number().int().positive().max(128),
    data: z.string().min(1).max(800_000),
  })
  .strict()
  .refine((chunk) => chunk.index < chunk.total, { path: ["index"] });

export const NativeCapabilityVersionsSchema = z
  .object({
    filesystem: z.number().int().positive().optional(),
    tts: z.number().int().positive().optional(),
    backup: z.number().int().positive().optional(),
    tools: z.number().int().positive().optional(),
    http: z.number().int().positive().optional(),
  })
  .strict();

export const CompanionHealthSchema = z
  .object({
    protocolVersion: z.literal(1),
    hostVersion: z.string().min(1),
    capabilities: NativeCapabilityVersionsSchema,
  })
  .strict();

export type NativeCapabilityVersions = z.infer<typeof NativeCapabilityVersionsSchema>;
export type NativeCapability = keyof NativeCapabilityVersions;
export type CompanionHealth = z.infer<typeof CompanionHealthSchema>;
export type NativeRequest = z.infer<typeof NativeRequestSchema>;
export type NativeMethod = NativeRequest["method"];
export type NativeResponse = z.infer<typeof NativeResponseSchema>;
export type NativeChunk = z.infer<typeof NativeChunkSchema>;

export function nativeCapabilityForMethod(method: NativeMethod): NativeCapability | undefined {
  if (method.startsWith("filesystem.")) return "filesystem";
  if (method.startsWith("tts.")) return "tts";
  if (method.startsWith("backup.")) return "backup";
  if (method.startsWith("tools.")) return "tools";
  if (method.startsWith("http.")) return "http";
  return undefined;
}
