import type { ServerSettings } from "@web-assist/contracts";
import { z } from "zod";

export const ServerHealthSchema = z
  .object({
    ok: z.literal(true),
    name: z.string().optional(),
    version: z.string().min(1),
    basePath: z.string().optional(),
    capabilities: z.array(z.string()).default([]),
    root: z.string().optional(),
    uptime: z.number().nonnegative().optional(),
  })
  .passthrough();

export const ServerToolRuntimeMetadataSchema = z
  .object({
    risk: z.enum(["READ", "PRIVILEGED_IO", "PERSISTENT_WRITE", "PAGE_REVERSIBLE"]),
    outputTrust: z.enum(["trusted-status", "server"]),
    timeoutMs: z.number().int().min(100).max(300_000),
  })
  .strict();

export const ServerToolEnvelopeSchema = z
  .object({
    type: z.literal("function"),
    xWebAssist: ServerToolRuntimeMetadataSchema,
    function: z
      .object({
        name: z.string().regex(/^[a-z][a-z0-9_]*$/),
        description: z.string().min(1),
        parameters: z.record(z.string(), z.unknown()),
      })
      .strict(),
  })
  .strict();

export const ServerToolsResponseSchema = z
  .object({
    ok: z.literal(true),
    version: z.string().optional(),
    tools: ServerToolEnvelopeSchema.array(),
  })
  .strict();

export type ServerHealth = z.infer<typeof ServerHealthSchema>;
export type ServerToolRuntimeMetadata = z.infer<typeof ServerToolRuntimeMetadataSchema>;
export type ServerToolEnvelope = z.infer<typeof ServerToolEnvelopeSchema>;
export type ServerConnection = {
  settings: ServerSettings;
  health: ServerHealth;
  tools: ServerToolEnvelope[];
  generation: number;
};

export class ServerHttpError extends Error {
  readonly status: number;

  constructor(status: number, message = `Server HTTP ${status}`) {
    super(message);
    this.name = "ServerHttpError";
    this.status = status;
  }
}

export function normalizeServerUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function serverApiUrl(baseUrl: string, endpoint: string): string {
  const base = normalizeServerUrl(baseUrl);
  const route = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  return `${base}/api${route}`;
}
