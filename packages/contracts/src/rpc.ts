import { z } from "zod";

import { DomainErrorSchema } from "./errors";
import { RequestIdSchema } from "./ids";

export const RpcRequestSchema = z
  .object({
    version: z.literal(1),
    id: RequestIdSchema,
    // RPC method segments are namespaced with dots. Feature names use kebab
    // case (for example `page.lifecycle-hooks.load`) and a few legacy routes
    // use underscores, so keep both forms valid while rejecting empty or
    // punctuation-only segments.
    method: z.string().regex(/^[a-z](?:[a-z0-9_-]*[a-z0-9])?(?:\.[a-z](?:[a-z0-9_-]*[a-z0-9])?)+$/),
    params: z.unknown(),
  })
  .strict();

const RpcSuccessSchema = z
  .object({
    version: z.literal(1),
    id: RequestIdSchema,
    ok: z.literal(true),
    value: z.unknown(),
  })
  .strict();

const RpcFailureSchema = z
  .object({
    version: z.literal(1),
    id: RequestIdSchema,
    ok: z.literal(false),
    error: DomainErrorSchema,
  })
  .strict();

export const RpcResponseSchema = z.discriminatedUnion("ok", [RpcSuccessSchema, RpcFailureSchema]);

export type RpcRequest = z.infer<typeof RpcRequestSchema>;
export type RpcResponse = z.infer<typeof RpcResponseSchema>;
