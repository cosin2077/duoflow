import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";
import type { GlobalJsonManagerAction } from "../agent/global-json-routes";

const GlobalJsonInfoSchema = z
  .object({
    ok: z.literal(true),
    scope: z.literal("global"),
    namespaceCount: z.number().int().nonnegative(),
    itemCount: z.number().int().nonnegative(),
    maxItemChars: z.number().int().positive(),
    maxTotalChars: z.number().int().positive(),
  })
  .strict();

const NamespaceSchema = z
  .object({ namespace: z.string(), count: z.number().int().nonnegative(), description: z.string() })
  .strict();

const EntrySchema = z
  .object({
    namespace: z.string(),
    key: z.string(),
    description: z.string(),
    size: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    revision: z.string(),
  })
  .strict();

const PageSchema = z
  .object({
    ok: z.literal(true),
    total: z.number().int().nonnegative(),
    items: z.array(z.union([NamespaceSchema, EntrySchema])),
    nextOffset: z.number().int().nonnegative().nullable(),
  })
  .passthrough();

const ReadSchema = z
  .object({
    ok: z.literal(true),
    namespace: z.string(),
    key: z.string(),
    description: z.string(),
    size: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    revision: z.string(),
    totalChars: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    content: z.string(),
    truncated: z.boolean(),
    nextOffset: z.number().int().nonnegative().nullable(),
  })
  .strict();

const RemoveSchema = z
  .object({
    ok: z.literal(true),
    namespace: z.string(),
    key: z.string(),
    removed: z.literal(true),
  })
  .strict();

const ErrorSchema = z
  .object({ ok: z.literal(false), error: z.string().optional(), code: z.string().optional() })
  .passthrough();

export type GlobalJsonNamespace = z.infer<typeof NamespaceSchema>;
export type GlobalJsonEntry = z.infer<typeof EntrySchema>;
export type GlobalJsonPageItem = GlobalJsonNamespace | GlobalJsonEntry;
export type GlobalJsonPage = z.infer<typeof PageSchema>;
export type GlobalJsonInfo = z.infer<typeof GlobalJsonInfoSchema>;
export type GlobalJsonRead = z.infer<typeof ReadSchema>;

export interface GlobalJsonManagerSource {
  info(): Promise<GlobalJsonInfo>;
  listNamespaces(offset: number, limit: number): Promise<GlobalJsonPage>;
  listEntries(namespace: string, offset: number, limit: number): Promise<GlobalJsonPage>;
  search(
    query: string,
    namespace: string | undefined,
    offset: number,
    limit: number,
  ): Promise<GlobalJsonPage>;
  read(namespace: string, key: string, offset: number, maxChars: number): Promise<GlobalJsonRead>;
  remove(namespace: string, key: string, expectedRevision: string): Promise<void>;
}

async function execute<T>(
  action: GlobalJsonManagerAction,
  schema: z.ZodType<T>,
): Promise<T> {
  const response: unknown = await createChromeRpcClient().call("settings.global-json.execute", action);
  const error = ErrorSchema.safeParse(response);
  if (error.success) throw new Error(error.data.error || "全局 JSON 操作失败");
  return schema.parse(response);
}

export const chromeGlobalJsonManagerSource: GlobalJsonManagerSource = {
  info: () => execute({ action: "info" }, GlobalJsonInfoSchema),
  listNamespaces: (offset, limit) =>
    execute({ action: "list", offset, limit }, PageSchema),
  listEntries: (namespace, offset, limit) =>
    execute({ action: "list", namespace, offset, limit }, PageSchema),
  search: (query, namespace, offset, limit) =>
    execute(
      { action: "search", query, ...(namespace === undefined ? {} : { namespace }), offset, limit },
      PageSchema,
    ),
  read: (namespace, key, offset, maxChars) =>
    execute({ action: "read", namespace, key, offset, maxChars }, ReadSchema),
  remove: async (namespace, key, expectedRevision) => {
    await execute({ action: "remove", namespace, key, expectedRevision }, RemoveSchema);
  },
};
