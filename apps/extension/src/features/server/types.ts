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

export const ServerToolNameSchema = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9_]*$/);

export const ServerToolRuntimeMetadataSchema = z
  .object({
    risk: z.enum(["READ", "PRIVILEGED_IO", "PERSISTENT_WRITE", "PAGE_REVERSIBLE", "CODE_EXEC"]),
    outputTrust: z.enum(["trusted-status", "server", "web"]),
    timeoutMs: z.number().int().min(100).max(300_000),
  })
  .strict();

export const ServerToolEnvelopeSchema = z
  .object({
    type: z.literal("function"),
    xWebAssist: ServerToolRuntimeMetadataSchema,
    function: z
      .object({
        name: ServerToolNameSchema,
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
    tools: ServerToolEnvelopeSchema.array().max(64),
  })
  .strict();

export const ServerToolDiagnosticCodeSchema = z.enum([
  "invalid_response",
  "invalid_tool",
  "unsupported_metadata",
  "metadata_mismatch",
  "unsupported_tool",
  "duplicate_tool",
  "request_failed",
]);

export const ServerToolDiagnosticSchema = z
  .object({
    code: ServerToolDiagnosticCodeSchema,
    toolName: ServerToolNameSchema.optional(),
  })
  .strict();

export const ServerConnectionStatusSchema = z
  .object({
    health: ServerHealthSchema,
    toolCount: z.number().int().nonnegative(),
    toolDiagnostics: ServerToolDiagnosticSchema.array().max(64),
    generation: z.number().int().positive(),
  })
  .strict();

export const VpsApprovalSchema = z
  .object({
    id: z.string().min(1).max(128),
    commandPreview: z.string().max(5_000),
    cwdPreview: z.string().max(512),
    risk: z.enum(["low", "medium", "high"]),
    reason: z.string().max(2_000),
    commandHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    expiresAt: z.number().int().positive(),
  })
  .strict();

export const VpsExecResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      exit: z.number().int(),
      stdout: z.string(),
      stderr: z.string(),
      durationMs: z.number().int().nonnegative(),
      truncated: z.boolean(),
      cwd: z.string(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.string(),
      layer: z.enum(["hard", "judge"]),
      decision: z.enum(["confirm", "deny"]).optional(),
      reason: z.string().optional(),
      need_confirmation: z.boolean().optional(),
      message: z.string().optional(),
      approval: VpsApprovalSchema.optional(),
    })
    .strict(),
]);

export const VpsApprovalErrorSchema = z
  .object({
    ok: z.literal(false),
    code: z.enum([
      "approval_not_found",
      "approval_expired",
      "approval_consumed",
      "approval_hash_mismatch",
    ]),
    error: z.string(),
  })
  .strict();

export const VpsApprovalDenyResponseSchema = z
  .object({ ok: z.literal(true), denied: z.literal(true) })
  .strict();

export const VpsApprovalActionResponseSchema = z.union([
  VpsExecResultSchema,
  VpsApprovalErrorSchema,
]);

export type ServerHealth = z.infer<typeof ServerHealthSchema>;
export type ServerToolName = z.infer<typeof ServerToolNameSchema>;
export type ServerToolRuntimeMetadata = z.infer<typeof ServerToolRuntimeMetadataSchema>;
export type ServerToolEnvelope = z.infer<typeof ServerToolEnvelopeSchema>;
export type ServerToolDiagnostic = z.infer<typeof ServerToolDiagnosticSchema>;
export type ServerConnectionStatus = z.infer<typeof ServerConnectionStatusSchema>;
export type ServerToolNegotiation = {
  tools: ServerToolEnvelope[];
  diagnostics: ServerToolDiagnostic[];
};

export const SERVER_TOOL_METADATA_BY_NAME = {
  server_info: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 8_000 },
  server_fetch: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
  server_fetch_batch: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 120_000 },
  server_fs_read: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
  server_fs_write: { risk: "PERSISTENT_WRITE", outputTrust: "server", timeoutMs: 60_000 },
  tts: { risk: "PAGE_REVERSIBLE", outputTrust: "trusted-status", timeoutMs: 30_000 },
  server_shell: { risk: "CODE_EXEC", outputTrust: "web", timeoutMs: 120_000 },
} as const satisfies Record<string, ServerToolRuntimeMetadata>;

export const SERVER_TOOL_EXECUTION_ALLOWLIST = [
  "server_info",
  "server_fetch",
  "server_fetch_batch",
  "server_fs_read",
  "server_fs_write",
  "tts",
  "server_shell",
] as const;

export type ServerToolExecutionName = (typeof SERVER_TOOL_EXECUTION_ALLOWLIST)[number];

export function isSupportedServerToolName(name: string): name is ServerToolExecutionName {
  return (SERVER_TOOL_EXECUTION_ALLOWLIST as readonly string[]).includes(name);
}

export function safeServerToolName(value: unknown): ServerToolName | undefined {
  const parsed = ServerToolNameSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export type ServerConnection = {
  settings: ServerSettings;
  health: ServerHealth;
  tools: ServerToolEnvelope[];
  toolDiagnostics?: ServerToolDiagnostic[];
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

export class ServerCapabilityError extends Error {
  readonly code = "SERVER_CAPABILITY_UNAVAILABLE" as const;

  constructor(readonly missing: readonly string[]) {
    super(`Server 不支持所需能力：${missing.join(", ")}`);
    this.name = "ServerCapabilityError";
  }
}

export function normalizeServerUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function serverSettingsIdentity(settings: ServerSettings): string {
  return JSON.stringify([
    normalizeServerUrl(settings.url),
    settings.authMode,
    settings.username,
    settings.password,
    settings.token,
  ]);
}

export function serverApiUrl(baseUrl: string, endpoint: string): string {
  const base = normalizeServerUrl(baseUrl);
  const route = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  return `${base}/api${route}`;
}
