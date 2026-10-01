import type { RpcRouter } from "../../platform/messaging/router";
import { z } from "zod";

import { GlobalJsonFileSystem } from "./global-json";

const pageOptions = {
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.number().int().min(1).max(100).optional(),
};

export const GlobalJsonManagerActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("info") }).strict(),
  z
    .object({ action: z.literal("list"), namespace: z.string().max(256).optional(), ...pageOptions })
    .strict(),
  z
    .object({
      action: z.literal("search"),
      namespace: z.string().max(256).optional(),
      query: z.string().trim().min(1).max(8_192),
      ...pageOptions,
    })
    .strict(),
  z
    .object({
      action: z.literal("read"),
      namespace: z.string().min(1).max(256),
      key: z.string().min(1).max(120),
      offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
      maxChars: z.number().int().min(1).max(20_000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("remove"),
      namespace: z.string().min(1).max(256),
      key: z.string().min(1).max(120),
      expectedRevision: z.string().regex(/^(?:0|[1-9][0-9]*)$/u),
    })
    .strict(),
]);

export type GlobalJsonManagerAction = z.infer<typeof GlobalJsonManagerActionSchema>;

export function registerGlobalJsonManagerRoutes<T extends RpcRouter>(
  router: T,
  service: GlobalJsonFileSystem,
): T {
  router.register("settings.global-json.execute", GlobalJsonManagerActionSchema, (input) =>
    service.execute(input, { site: "chrome-extension://settings", surface: "agent" }),
  );
  return router;
}
