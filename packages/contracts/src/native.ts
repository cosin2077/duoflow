import { z } from "zod";

import { DomainErrorSchema } from "./errors";

export const NativeRequestSchema = z
  .object({
    version: z.literal(1),
    id: z.string().min(1).max(128),
    method: z.string().regex(/^(?:health|[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+)$/),
    params: z.unknown(),
  })
  .strict();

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
export type CompanionHealth = z.infer<typeof CompanionHealthSchema>;
export type NativeRequest = z.infer<typeof NativeRequestSchema>;
export type NativeResponse = z.infer<typeof NativeResponseSchema>;
export type NativeChunk = z.infer<typeof NativeChunkSchema>;
