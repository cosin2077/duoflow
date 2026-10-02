import { domainError } from "@web-assist/contracts";
import { z } from "zod";
import type { RpcRouter } from "../../platform/messaging/router";

import {
  SharedMemoActionSchema,
  SharedStoreActionSchema,
  type SharedStoreService,
} from "./shared-store";

const page = {
  offset: z.number().int().nonnegative().safe().optional(),
  limit: z.number().int().min(1).max(100).safe().optional(),
};
const readPage = {
  offset: z.number().int().nonnegative().safe().optional(),
  limit: z.number().int().min(1).max(20_000).safe().optional(),
};

export const SharedStoreManagerActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("info"), namespace: z.string().max(256).optional() }).strict(),
  z
    .object({
      action: z.literal("list"),
      kind: z.enum(["data", "memo"]),
      namespace: z.string().max(256).optional(),
      query: z.string().trim().min(1).max(160).optional(),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal("get"),
      kind: z.enum(["data", "memo"]),
      namespace: z.string().max(256).optional(),
      name: z.string().min(1).max(160),
      ...readPage,
    })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      kind: z.enum(["data", "memo"]),
      namespace: z.string().max(256).optional(),
      name: z.string().min(1).max(160),
      expectedRevision: z.string().regex(/^shared_[A-Za-z0-9_-]{1,100}$/u),
    })
    .strict(),
]);

export type SharedStoreManagerAction = z.infer<typeof SharedStoreManagerActionSchema>;
type ManagerAction = SharedStoreManagerAction;

function sliceText(text: string, offset: number, limit: number) {
  let start = Math.min(offset, text.length);
  let end = Math.min(start + limit, text.length);
  if (
    start > 0 &&
    /[\uDC00-\uDFFF]/u.test(text[start] ?? "") &&
    /[\uD800-\uDBFF]/u.test(text[start - 1] ?? "")
  )
    start -= 1;
  if (
    end < text.length &&
    /[\uD800-\uDBFF]/u.test(text[end - 1] ?? "") &&
    /[\uDC00-\uDFFF]/u.test(text[end] ?? "")
  )
    end += 1;
  return {
    content: text.slice(start, end),
    offset: start,
    totalChars: text.length,
    nextOffset: end < text.length ? end : null,
  };
}

async function executeManagerAction(service: SharedStoreService, input: ManagerAction) {
  if (input.action === "info") {
    return service.executeData(
      SharedStoreActionSchema.parse({ action: "info", namespace: input.namespace }),
    );
  }
  if (input.action === "list") {
    if (input.kind === "data") {
      const action = input.query
        ? {
            action: "search" as const,
            ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
            query: input.query,
            offset: input.offset,
            limit: input.limit,
          }
        : {
            action: "list" as const,
            ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
            offset: input.offset,
            limit: input.limit,
          };
      return service.executeData(SharedStoreActionSchema.parse(action));
    }
    const action = input.query
      ? {
          action: "search" as const,
          ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
          query: input.query,
          offset: input.offset,
          limit: input.limit,
        }
      : {
          action: "list" as const,
          ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
          offset: input.offset,
          limit: input.limit,
        };
    return service.executeMemo(SharedMemoActionSchema.parse(action));
  }

  const namespace = input.namespace ?? "global";
  if (input.action === "get") {
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 8_000;
    if (input.kind === "data") {
      const result = await service.executeData(
        SharedStoreActionSchema.parse({ action: "get", namespace, key: input.name }),
      );
      if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true)
        return result;
      if (!("found" in result) || result.found !== true) return result;
      const record = result as unknown as Record<string, unknown>;
      const content = JSON.stringify(record.value, null, 2);
      if (typeof content !== "string")
        throw domainError("INVALID_CONFIGURATION", "共享资料无法序列化");
      return { ...record, ...sliceText(content, offset, limit) };
    }
    const result = await service.executeMemo(
      SharedMemoActionSchema.parse({ action: "get", namespace, title: input.name, offset, limit }),
    );
    if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true)
      return result;
    return {
      ...(result as Record<string, unknown>),
      totalChars: "total" in result ? result.total : undefined,
    };
  }

  if (input.kind === "data") {
    return service.executeData(
      SharedStoreActionSchema.parse({
        action: "delete",
        namespace,
        key: input.name,
        expectedRevision: input.expectedRevision,
        confirmed: true,
      }),
      {
        surface: "agent",
        approvalGranted: true,
      },
    );
  }
  return service.executeMemo(
    SharedMemoActionSchema.parse({
      action: "delete",
      namespace,
      title: input.name,
      expectedRevision: input.expectedRevision,
      confirmed: true,
    }),
    {
      surface: "agent",
      approvalGranted: true,
    },
  );
}

export function registerSharedStoreManagerRoutes<T extends RpcRouter>(
  router: T,
  service: SharedStoreService,
): T {
  router.register("settings.shared-store.execute", SharedStoreManagerActionSchema, (input) =>
    executeManagerAction(service, input),
  );
  return router;
}
