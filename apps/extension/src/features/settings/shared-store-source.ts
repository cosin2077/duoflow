import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";
import type { SharedStoreManagerAction } from "../agent/shared-store-routes";

const InfoSchema = z
  .object({
    ok: z.literal(true),
    bytes: z.number().int().nonnegative(),
    maxBytes: z.number().int().positive(),
    maxItemBytes: z.number().int().positive(),
    dataCount: z.number().int().nonnegative(),
    memoCount: z.number().int().nonnegative(),
  })
  .passthrough();

const DataItemSchema = z
  .object({
    kind: z.literal("data"),
    namespace: z.string(),
    key: z.string(),
    description: z.string(),
    revision: z.string(),
    updatedAt: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
  })
  .passthrough();
const MemoItemSchema = z
  .object({
    kind: z.literal("memo"),
    namespace: z.string(),
    title: z.string(),
    description: z.string(),
    revision: z.string(),
    updatedAt: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    snippet: z.string().optional(),
  })
  .passthrough();
const PageSchema = z
  .object({
    ok: z.literal(true),
    total: z.number().int().nonnegative(),
    items: z.array(z.union([DataItemSchema, MemoItemSchema])),
    nextOffset: z.number().int().nonnegative().nullable(),
  })
  .passthrough();
const ReadSchema = z
  .object({
    ok: z.literal(true),
    found: z.literal(true),
    revision: z.string(),
    content: z.string(),
    offset: z.number().int().nonnegative(),
    totalChars: z.number().int().nonnegative(),
    nextOffset: z.number().int().nonnegative().nullable(),
  })
  .passthrough();
const DeleteSchema = z.object({ ok: z.literal(true), deleted: z.literal(true) }).passthrough();
const ErrorSchema = z
  .object({ ok: z.literal(false), error: z.string().optional(), code: z.string().optional() })
  .passthrough();

export type SharedStoreItem = z.infer<typeof DataItemSchema> | z.infer<typeof MemoItemSchema>;
export type SharedStorePage = z.infer<typeof PageSchema>;
export type SharedStoreRead = z.infer<typeof ReadSchema>;
export type SharedStoreInfo = z.infer<typeof InfoSchema>;

export interface SharedStoreManagerSource {
  info(): Promise<SharedStoreInfo>;
  list(
    kind: "data" | "memo",
    query: string | undefined,
    offset: number,
    limit: number,
  ): Promise<SharedStorePage>;
  read(item: SharedStoreItem, offset: number, limit: number): Promise<SharedStoreRead>;
  remove(item: SharedStoreItem): Promise<void>;
}

async function execute<T>(action: SharedStoreManagerAction, schema: z.ZodType<T>): Promise<T> {
  const response: unknown = await createChromeRpcClient().call(
    "settings.shared-store.execute",
    action,
  );
  const error = ErrorSchema.safeParse(response);
  if (error.success) throw new Error(error.data.error || "共享资料操作失败");
  return schema.parse(response);
}

export const chromeSharedStoreManagerSource: SharedStoreManagerSource = {
  info: () => execute({ action: "info" }, InfoSchema),
  list: (kind, query, offset, limit) =>
    execute(
      {
        action: "list",
        kind,
        ...(query ? { query } : {}),
        offset,
        limit,
      },
      PageSchema,
    ),
  read: (item, offset, limit) =>
    execute(
      {
        action: "get",
        kind: item.kind,
        namespace: item.namespace,
        name: item.kind === "data" ? item.key : item.title,
        offset,
        limit,
      },
      ReadSchema,
    ),
  remove: async (item) => {
    await execute(
      {
        action: "delete",
        kind: item.kind,
        namespace: item.namespace,
        name: item.kind === "data" ? item.key : item.title,
        expectedRevision: item.revision,
      },
      DeleteSchema,
    );
  },
};
