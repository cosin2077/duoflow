import { PRODUCT_NAME } from "@duoflow/brand";
import {
  domainError,
  type ServerSettings,
  type ToolApprovalContext,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@duoflow/contracts";
import { SERVER_TTS_TIMEOUT_MS, type ServerClient } from "../server/client";
import type {
  ServerConnection,
  ServerToolEnvelope,
  ServerToolRuntimeMetadata,
} from "../server/types";
import {
  normalizeServerUrl,
  SERVER_TOOL_METADATA_BY_NAME,
  VpsApprovalActionResponseSchema,
  VpsExecResultSchema,
} from "../server/types";
import type { RegisteredTool } from "../tools/registry";

const MAX_OBSERVATION_CHARS = 200_000;

export interface ServerToolClient {
  json(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
    options?: { timeoutMs?: number },
  ): Promise<unknown>;
  binary(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
    options?: { timeoutMs?: number },
  ): Promise<ArrayBuffer>;
}

const networkReadCapability: ToolDefinition["capability"] = {
  scope: "network",
  effect: "read",
  risk: "medium",
  executor: "server",
  replay: "safe",
  permissions: ["server"],
};
const localReadCapability: ToolDefinition["capability"] = {
  ...networkReadCapability,
  scope: "local",
};
const writeCapability: ToolDefinition["capability"] = {
  scope: "local",
  effect: "external-write",
  risk: "high",
  executor: "server",
  replay: "never",
  permissions: ["server"],
};
const shellCapability: ToolDefinition["capability"] = {
  scope: "local",
  effect: "external-write",
  risk: "critical",
  executor: "server",
  replay: "never",
  permissions: ["server"],
};

const serverToolPolicies = {
  server_info: {
    metadata: SERVER_TOOL_METADATA_BY_NAME.server_info,
    capability: networkReadCapability,
    runtime: { outputTrust: "server", timeoutMs: 8_000, surfaces: ["agent"] },
    enabled: true,
  },
  server_fetch: {
    metadata: SERVER_TOOL_METADATA_BY_NAME.server_fetch,
    capability: networkReadCapability,
    runtime: { outputTrust: "server", timeoutMs: 60_000, surfaces: ["agent"] },
    enabled: true,
  },
  server_fetch_batch: {
    metadata: SERVER_TOOL_METADATA_BY_NAME.server_fetch_batch,
    capability: networkReadCapability,
    runtime: { outputTrust: "server", timeoutMs: 120_000, surfaces: ["agent"] },
    enabled: true,
  },
  server_fs_read: {
    metadata: SERVER_TOOL_METADATA_BY_NAME.server_fs_read,
    capability: localReadCapability,
    runtime: { outputTrust: "server", timeoutMs: 60_000, surfaces: ["agent"] },
    enabled: true,
  },
  server_fs_write: {
    metadata: SERVER_TOOL_METADATA_BY_NAME.server_fs_write,
    capability: writeCapability,
    runtime: { outputTrust: "server", timeoutMs: 60_000, surfaces: ["agent"] },
    enabled: true,
  },
  tts: {
    metadata: SERVER_TOOL_METADATA_BY_NAME.tts,
    capability: networkReadCapability,
    runtime: { outputTrust: "trusted-status", timeoutMs: 30_000, surfaces: ["agent"] },
    enabled: true,
  },
  server_shell: {
    metadata: SERVER_TOOL_METADATA_BY_NAME.server_shell,
    capability: shellCapability,
    runtime: { outputTrust: "web", timeoutMs: 120_000, surfaces: ["agent"] },
    enabled: true,
  },
} as const satisfies Record<
  string,
  {
    metadata: ServerToolRuntimeMetadata;
    capability: ToolDefinition["capability"];
    runtime: ToolDefinition["runtime"];
    enabled: boolean;
  }
>;

function observation(value: unknown): { observation: string } {
  const serialized = JSON.stringify(value) ?? "null";
  if (serialized.length <= MAX_OBSERVATION_CHARS) return { observation: serialized };

  const receipt = (previewLength: number) =>
    JSON.stringify({
      truncated: true,
      preview: serialized.slice(0, previewLength),
      serializedLength: serialized.length,
    });
  let low = 0;
  let high = serialized.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (receipt(middle).length <= MAX_OBSERVATION_CHARS) low = middle;
    else high = middle - 1;
  }
  return { observation: receipt(low) };
}

function fixedDefinition(envelope: ServerToolEnvelope): ToolDefinition | undefined {
  const policy = serverToolPolicies[envelope.function.name as keyof typeof serverToolPolicies];
  if (
    policy === undefined ||
    !policy.enabled ||
    policy.metadata.risk !== envelope.xDuoFlow.risk ||
    policy.metadata.outputTrust !== envelope.xDuoFlow.outputTrust ||
    policy.metadata.timeoutMs !== envelope.xDuoFlow.timeoutMs
  ) {
    return undefined;
  }
  const parameters =
    envelope.function.name === "server_fs_read" &&
    envelope.function.parameters &&
    typeof envelope.function.parameters === "object"
      ? {
          ...envelope.function.parameters,
          properties: {
            ...((envelope.function.parameters.properties &&
            typeof envelope.function.parameters.properties === "object"
              ? envelope.function.parameters.properties
              : {}) as Record<string, unknown>),
            offset: { type: "integer", minimum: 0, description: "可选字符起始偏移量（默认 0）" },
            maxChars: {
              type: "integer",
              minimum: 1,
              maximum: MAX_OBSERVATION_CHARS,
              description: "可选单次读取最大字符数（默认 200000）",
            },
          },
        }
      : envelope.function.parameters;
  return ToolDefinitionSchema.parse({
    name: envelope.function.name,
    description: envelope.function.description,
    parameters,
    capability: policy.capability,
    runtime: policy.runtime,
  });
}

function canExpose(name: string, capabilities: readonly string[]): boolean {
  if (name === "server_info") return true;
  if (name === "server_fetch") return capabilities.includes("fetch");
  if (name === "server_fetch_batch") return capabilities.includes("fetch_batch");
  if (name === "server_fs_read" || name === "server_fs_write") return capabilities.includes("fs");
  if (name === "tts") return capabilities.includes("tts");
  if (name === "server_shell") return capabilities.includes("vps");
  return false;
}

export function createServerTools(
  client: ServerToolClient,
  settings: ServerSettings,
  connection: ServerConnection,
  reservedNames: ReadonlySet<string>,
  playAudio?: (tabId: number, dataUrl: string) => Promise<void>,
): RegisteredTool[] {
  const definitions = connection.tools
    .filter(({ function: tool }) => canExpose(tool.name, connection.health.capabilities))
    .filter(({ function: tool }) => !reservedNames.has(tool.name))
    .flatMap((envelope) => {
      const definition = fixedDefinition(envelope);
      return definition === undefined ? [] : [definition];
    });
  const built: RegisteredTool[] = [];
  for (const definition of definitions) {
    const execute = async (
      call: Parameters<RegisteredTool["execute"]>[0],
      context: Parameters<RegisteredTool["execute"]>[1],
    ) => {
      const args = { ...call.arguments };
      switch (definition.name) {
        case "server_info":
          return observation({
            ok: true,
            url: settings.url,
            version: connection.health.version,
            capabilities: connection.health.capabilities,
            root: connection.health.root,
            message: `已连接 ${settings.url}`,
          });
        case "server_fetch":
          return observation(
            await client.json(
              settings,
              "/fetch",
              {
                url: String(args.url ?? ""),
                ...(args.max_bytes === undefined ? {} : { max_bytes: Number(args.max_bytes) }),
              },
              context.signal,
            ),
          );
        case "server_fetch_batch":
          return observation(
            await client.json(
              settings,
              "/fetch-batch",
              {
                urls: Array.isArray(args.urls) ? args.urls.map(String) : [],
                ...(args.max_bytes === undefined ? {} : { max_bytes: Number(args.max_bytes) }),
              },
              context.signal,
            ),
          );
        case "server_fs_read": {
          const payload = await client.json(
            settings,
            "/fs/read",
            { path: String(args.path ?? "") },
            context.signal,
          );
          const rawOffset =
            typeof args.offset === "number" && Number.isInteger(args.offset) && args.offset >= 0
              ? args.offset
              : undefined;
          const rawMaxChars =
            typeof args.maxChars === "number" &&
            Number.isInteger(args.maxChars) &&
            args.maxChars >= 1
              ? Math.min(MAX_OBSERVATION_CHARS, args.maxChars)
              : typeof args.max_chars === "number" &&
                  Number.isInteger(args.max_chars) &&
                  args.max_chars >= 1
                ? Math.min(MAX_OBSERVATION_CHARS, args.max_chars)
                : undefined;
          if (
            (rawOffset !== undefined || rawMaxChars !== undefined) &&
            payload &&
            typeof payload === "object" &&
            !Array.isArray(payload) &&
            typeof (payload as { content?: unknown }).content === "string"
          ) {
            const full = (payload as { content: string }).content;
            const start = Math.min(rawOffset ?? 0, full.length);
            const end = Math.min(start + (rawMaxChars ?? MAX_OBSERVATION_CHARS), full.length);
            return observation({
              ...(payload as Record<string, unknown>),
              content: full.slice(start, end),
              offset: start,
              nextOffset: end < full.length ? end : null,
              truncated: start > 0 || end < full.length,
            });
          }
          return observation(payload);
        }
        case "server_fs_write":
          return observation(
            await client.json(
              settings,
              "/fs/write",
              {
                path: String(args.path ?? ""),
                content: String(args.content ?? ""),
              },
              context.signal,
            ),
          );
        case "tts":
          {
            const bytes = await client.binary(
              settings,
              "/tts/edge",
              {
                text: String(args.text ?? ""),
                ...(args.voice === undefined ? {} : { voice: String(args.voice) }),
              },
              context.signal,
              { timeoutMs: SERVER_TTS_TIMEOUT_MS },
            );
            const serverError = parseBinaryServerError(bytes);
            if (serverError) throw new Error(serverError);
            if (context.target === undefined || playAudio === undefined) {
              throw new Error("当前页面无法播放 Server TTS");
            }
            await playAudio(context.target.tabId, `data:audio/mpeg;base64,${bytesToBase64(bytes)}`);
          }
          return { observation: JSON.stringify({ ok: true, message: "已请求 Server Edge TTS" }) };
        case "server_shell": {
          const command = String(args.command ?? "").trim();
          if (!command) throw domainError("INVALID_MESSAGE", "Server Shell 缺少 command");
          const cwd = String(args.cwd ?? "").trim();
          const approval = context.approvalContext;
          if (approval?.kind === "server_shell") {
            // Pending approvals outlive this Worker; the persisted generation is
            // diagnostic only. The Server validates ownership and commandHash.
            if (
              approval.serverUrl !== normalizeServerUrl(settings.url) ||
              approval.expiresAt <= Date.now()
            ) {
              throw domainError(
                "APPROVAL_REQUIRED",
                "Server Shell 审批已过期或连接、命令已变化",
                false,
                { serverShellApproval: approval },
              );
            }
            const approved = VpsApprovalActionResponseSchema.parse(
              await client.json(
                settings,
                `/vps/approvals/${encodeURIComponent(approval.approvalId)}/approve`,
                { commandHash: approval.commandHash },
                context.signal,
                { timeoutMs: 120_000 },
              ),
            );
            if ("code" in approved) {
              throw domainError("APPROVAL_REQUIRED", approved.error, false, {
                serverShellApproval: approval,
                serverResponse: approved,
              });
            }
            if (!approved.ok) {
              throw domainError("PROVIDER_ERROR", approved.error, true, {
                serverShellApproval: approval,
                serverResponse: approved,
              });
            }
            return { observation: JSON.stringify(approved) };
          }
          const result = VpsExecResultSchema.parse(
            await client.json(
              settings,
              "/vps/exec",
              cwd ? { command, cwd } : { command },
              context.signal,
              { timeoutMs: 120_000 },
            ),
          );
          if (!result.ok && result.need_confirmation === true && result.approval) {
            throw domainError(
              "APPROVAL_REQUIRED",
              result.message ?? result.reason ?? "Server Shell 需要人工确认",
              false,
              {
                serverShellApproval: {
                  kind: "server_shell",
                  serverUrl: normalizeServerUrl(settings.url),
                  serverGeneration: connection.generation,
                  approvalId: result.approval.id,
                  commandHash: result.approval.commandHash,
                  commandPreview: result.approval.commandPreview,
                  cwdPreview: result.approval.cwdPreview,
                  risk: result.approval.risk,
                  reason: result.approval.reason,
                  expiresAt: result.approval.expiresAt,
                },
              },
            );
          }
          if (!result.ok) {
            throw domainError(
              result.decision === "deny" ? "PERMISSION_DENIED" : "PROVIDER_ERROR",
              result.error,
              result.decision !== "deny",
            );
          }
          return { observation: JSON.stringify(result) };
        }
        default:
          throw new Error(`Unsupported ${PRODUCT_NAME} Server tool: ${definition.name}`);
      }
    };
    built.push({
      definition,
      execute,
      ...(definition.name === "server_fs_read"
        ? {
            normalizeArguments: (raw) => {
              const next = { ...raw };
              if (next.max_chars !== undefined) {
                if (next.maxChars === undefined) next.maxChars = next.max_chars;
                delete next.max_chars;
              }
              if (typeof next.maxChars === "number" && next.maxChars > MAX_OBSERVATION_CHARS) {
                next.maxChars = MAX_OBSERVATION_CHARS;
              }
              return next;
            },
          }
        : {}),
      ...(definition.name === "server_shell"
        ? {
            requiresApproval: (_call, context) =>
              (context as { fullAccessEnabled?: boolean } | undefined)?.fullAccessEnabled !== true,
          }
        : {}),
    });
  }
  return built;
}

export async function denyServerShellApproval(
  client: ServerToolClient,
  settings: ServerSettings,
  context: Extract<ToolApprovalContext, { kind: "server_shell" }>,
): Promise<void> {
  if (normalizeServerUrl(settings.url) !== context.serverUrl) return;
  await client.json(
    settings,
    `/vps/approvals/${encodeURIComponent(context.approvalId)}/deny`,
    {},
    undefined,
    { timeoutMs: 10_000 },
  );
}

export async function loadServerTools(
  client: ServerClient,
  settings: ServerSettings,
  reservedNames: ReadonlySet<string>,
  playAudio?: (tabId: number, dataUrl: string) => Promise<void>,
): Promise<RegisteredTool[]> {
  if (!settings.url.trim()) return [];
  try {
    const connection = await client.probe(settings);
    return createServerTools(client, settings, connection, reservedNames, playAudio);
  } catch {
    return [];
  }
}

function parseBinaryServerError(bytes: ArrayBuffer): string | undefined {
  if (bytes.byteLength === 0) return "Server TTS 未返回音频";
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const response = value as { ok?: unknown; error?: unknown };
    return response.ok === false && typeof response.error === "string" ? response.error : undefined;
  } catch {
    return undefined;
  }
}

function bytesToBase64(bytes: ArrayBuffer): string {
  const value = new Uint8Array(bytes);
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}
