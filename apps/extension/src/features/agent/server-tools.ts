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
const SERVER_FS_MAX_PAGE_BYTES = 500 * 1024;
const SERVER_FS_TRUNCATION_SUFFIX = "\n…(已截断，可分段读取)";
const SERVER_FS_SAFE_JSON_CONTENT_CHARS = 160_000;

function trimToCodePointPrefix(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let cut = maxChars;
  const prev = text.charCodeAt(cut - 1);
  const curr = text.charCodeAt(cut);
  if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
    cut = cut > 1 ? cut - 1 : Math.min(text.length, 2);
  }
  return text.slice(0, cut);
}

function formatServerFsReadObservation(
  payload: unknown,
  options: { requestedOffset?: number; requestedLength?: number; requestedMaxChars?: number },
): { observation: string } {
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    typeof (payload as { content?: unknown }).content !== "string"
  ) {
    return observation(payload);
  }
  const record = payload as Record<string, unknown> & { content: string };
  const serverTruncated = record.truncated === true;
  let rawContent = record.content;
  let serverNote: string | undefined;
  if (serverTruncated && rawContent.endsWith(SERVER_FS_TRUNCATION_SUFFIX)) {
    rawContent = rawContent.slice(0, -SERVER_FS_TRUNCATION_SUFFIX.length);
    serverNote = "已截断，可传入 nextOffset 继续分段读取";
  }
  const startByte =
    typeof record.offset === "number" && Number.isSafeInteger(record.offset) && record.offset >= 0
      ? record.offset
      : (options.requestedOffset ?? 0);
  const encoder = new TextEncoder();
  const rawBytes = encoder.encode(rawContent).byteLength;
  const totalBytes =
    typeof record.size === "number" && Number.isSafeInteger(record.size) && record.size >= 0
      ? record.size
      : typeof record.nextOffset === "number" &&
          Number.isSafeInteger(record.nextOffset) &&
          !serverTruncated
        ? record.nextOffset
        : startByte + rawBytes + (serverTruncated ? 1 : 0);

  const initialCap = Math.min(
    options.requestedMaxChars ?? SERVER_FS_SAFE_JSON_CONTENT_CHARS,
    SERVER_FS_SAFE_JSON_CONTENT_CHARS,
  );
  let content = trimToCodePointPrefix(rawContent, initialCap);

  const buildEnvelope = (slice: string) => {
    const consumedBytes = encoder.encode(slice).byteLength;
    const endByte = startByte + consumedBytes;
    const hasMore = endByte < totalBytes || (serverTruncated && slice.length < rawContent.length);
    const nextOffset = hasMore ? endByte : null;
    const truncated = startByte > 0 || hasMore;
    const note = hasMore
      ? (serverNote ?? "已按单次返回上限分段，可传入 nextOffset（UTF-8 字节偏移）继续读取")
      : undefined;
    return {
      ...record,
      content: slice,
      offset: startByte,
      offsetUnit: "utf8_bytes" as const,
      returnedBytes: consumedBytes,
      returnedChars: slice.length,
      nextOffset,
      truncated,
      ...(note === undefined ? {} : { truncationNote: note }),
    };
  };

  let envelope = buildEnvelope(content);
  let serialized = JSON.stringify(envelope);
  if (serialized.length > MAX_OBSERVATION_CHARS) {
    let low = 1;
    let high = content.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = trimToCodePointPrefix(rawContent, mid);
      if (JSON.stringify(buildEnvelope(candidate)).length <= MAX_OBSERVATION_CHARS) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    content = trimToCodePointPrefix(rawContent, low);
    envelope = buildEnvelope(content);
    serialized = JSON.stringify(envelope);
  }
  return { observation: serialized };
}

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
const ttsPlayCapability: ToolDefinition["capability"] = {
  scope: "page",
  effect: "reversible-write",
  risk: "low",
  executor: "server",
  replay: "never",
  permissions: ["server"],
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
    capability: ttsPlayCapability,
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
            offset: {
              type: "integer",
              minimum: 0,
              description:
                "可选起始 UTF-8 字节偏移量（默认 0；续读时直接传入上一次返回的 nextOffset）",
            },
            length: {
              type: "integer",
              minimum: 1,
              maximum: SERVER_FS_MAX_PAGE_BYTES,
              description: "可选单次读取最大 UTF-8 字节数（上限 512000）",
            },
            maxChars: {
              type: "integer",
              minimum: 1,
              maximum: MAX_OBSERVATION_CHARS,
              description:
                "可选单次返回最大字符数（默认不超过单条观测上限，与字节游标 nextOffset 配合续读）",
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
          const explicitLength =
            typeof args.length === "number" && Number.isInteger(args.length) && args.length >= 1
              ? Math.min(SERVER_FS_MAX_PAGE_BYTES, args.length)
              : undefined;
          // Bound server byte read so multi-byte characters have enough headroom for maxChars
          // without pulling a redundant 500 KiB chunk when only a small slice was requested.
          const derivedByteLength =
            explicitLength ??
            (rawMaxChars !== undefined
              ? Math.min(SERVER_FS_MAX_PAGE_BYTES, Math.max(4, rawMaxChars * 4))
              : SERVER_FS_MAX_PAGE_BYTES);
          const payload = await client.json(
            settings,
            "/fs/read",
            {
              path: String(args.path ?? ""),
              ...(rawOffset === undefined ? {} : { offset: rawOffset }),
              ...(explicitLength !== undefined || rawMaxChars !== undefined
                ? { length: derivedByteLength }
                : {}),
            },
            context.signal,
          );
          return formatServerFsReadObservation(payload, {
            ...(rawOffset === undefined ? {} : { requestedOffset: rawOffset }),
            ...(explicitLength === undefined ? {} : { requestedLength: explicitLength }),
            ...(rawMaxChars === undefined ? {} : { requestedMaxChars: rawMaxChars }),
          });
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
              if (next.byte_offset !== undefined) {
                if (next.offset === undefined) next.offset = next.byte_offset;
                delete next.byte_offset;
              }
              if (next.byteOffset !== undefined) {
                if (next.offset === undefined) next.offset = next.byteOffset;
                delete next.byteOffset;
              }
              if (next.max_bytes !== undefined) {
                if (next.length === undefined) next.length = next.max_bytes;
                delete next.max_bytes;
              }
              if (next.maxBytes !== undefined) {
                if (next.length === undefined) next.length = next.maxBytes;
                delete next.maxBytes;
              }
              if (typeof next.maxChars === "number" && next.maxChars > MAX_OBSERVATION_CHARS) {
                next.maxChars = MAX_OBSERVATION_CHARS;
              }
              if (typeof next.length === "number" && next.length > SERVER_FS_MAX_PAGE_BYTES) {
                next.length = SERVER_FS_MAX_PAGE_BYTES;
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
