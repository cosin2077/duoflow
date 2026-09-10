import {
  type ServerSettings,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import type { ServerClient } from "../server/client";
import type {
  ServerConnection,
  ServerToolEnvelope,
  ServerToolRuntimeMetadata,
} from "../server/types";
import { SERVER_TOOL_METADATA_BY_NAME, ServerHttpError } from "../server/types";
import type { RegisteredTool } from "../tools/registry";

const MAX_OBSERVATION_CHARS = 200_000;

export interface ServerToolClient {
  json(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown>;
  binary(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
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
    enabled: false,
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
  return { observation: JSON.stringify(value).slice(0, MAX_OBSERVATION_CHARS) };
}

function fixedDefinition(envelope: ServerToolEnvelope): ToolDefinition | undefined {
  const policy = serverToolPolicies[envelope.function.name as keyof typeof serverToolPolicies];
  if (
    policy === undefined ||
    !policy.enabled ||
    policy.metadata.risk !== envelope.xWebAssist.risk ||
    policy.metadata.outputTrust !== envelope.xWebAssist.outputTrust ||
    policy.metadata.timeoutMs !== envelope.xWebAssist.timeoutMs
  ) {
    return undefined;
  }
  return ToolDefinitionSchema.parse({
    name: envelope.function.name,
    description: envelope.function.description,
    parameters: envelope.function.parameters,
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
        case "server_fs_read":
          return observation(
            await client.json(
              settings,
              "/fs/read",
              { path: String(args.path ?? "") },
              context.signal,
            ),
          );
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
            );
            const serverError = parseBinaryServerError(bytes);
            if (serverError) throw new Error(serverError);
            if (context.target === undefined || playAudio === undefined) {
              throw new Error("当前页面无法播放 Server TTS");
            }
            await playAudio(context.target.tabId, `data:audio/mpeg;base64,${bytesToBase64(bytes)}`);
          }
          return { observation: JSON.stringify({ ok: true, message: "已请求 Server Edge TTS" }) };
        default:
          throw new Error(`Unsupported Web Assist Server tool: ${definition.name}`);
      }
    };
    built.push({ definition, execute });
  }
  return built;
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
  } catch (error) {
    if (
      (error instanceof ServerHttpError && error.status === 401) ||
      (error instanceof Error && error.message === "Server connection changed; retry")
    ) {
      throw error;
    }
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
