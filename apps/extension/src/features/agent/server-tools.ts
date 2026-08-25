import {
  type ServerSettings,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import type { ServerClient } from "../server/client";
import type { ServerConnection, ServerToolEnvelope } from "../server/types";
import type { RegisteredTool } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const MAX_OBSERVATION_CHARS = 200_000;

export interface ServerToolClient {
  json(settings: ServerSettings, endpoint: string, body: unknown): Promise<unknown>;
  binary(settings: ServerSettings, endpoint: string, body: unknown): Promise<ArrayBuffer>;
}

const readCapability = {
  scope: "network",
  effect: "read",
  risk: "medium",
  executor: "server",
  replay: "safe",
  permissions: ["server"],
} as const;
const writeCapability = {
  scope: "local",
  effect: "external-write",
  risk: "high",
  executor: "server",
  replay: "never",
  permissions: ["server"],
} as const;

function observation(value: unknown): { observation: string } {
  return { observation: JSON.stringify(value).slice(0, MAX_OBSERVATION_CHARS) };
}

function fixedDefinition(envelope: ServerToolEnvelope["function"], write = false): ToolDefinition {
  return ToolDefinitionSchema.parse({
    name: envelope.name,
    description: envelope.description,
    parameters: envelope.parameters,
    capability: write ? writeCapability : readCapability,
  });
}

function fallbackDefinitions(): ToolDefinition[] {
  return [
    defineTool(
      "server_info",
      "查看本地 Web Assist Server 的连接状态与能力",
      objectParameters({}),
      readCapability,
    ),
    defineTool(
      "server_fetch",
      "通过 Web Assist Server 抓取单个 HTTP(S) URL",
      objectParameters({ url: { type: "string" }, max_bytes: { type: "integer" } }, ["url"]),
      readCapability,
    ),
    defineTool(
      "server_fetch_batch",
      "通过 Web Assist Server 并发抓取多个 URL",
      objectParameters(
        { urls: { type: "array", items: { type: "string" } }, max_bytes: { type: "integer" } },
        ["urls"],
      ),
      readCapability,
    ),
    defineTool(
      "server_fs_read",
      "读取 Web Assist Server root 内的文本文件",
      objectParameters({ path: { type: "string" } }, ["path"]),
      { ...readCapability, scope: "local" },
    ),
    defineTool(
      "server_fs_write",
      "写入 Web Assist Server root 内的文本文件",
      objectParameters({ path: { type: "string" }, content: { type: "string" } }, [
        "path",
        "content",
      ]),
      writeCapability,
    ),
    defineTool(
      "tts",
      "通过 Web Assist Server 的 Edge TTS 播放文本",
      objectParameters({ text: { type: "string" }, voice: { type: "string" } }, ["text"]),
      readCapability,
    ),
  ];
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
  const envelopes = connection.tools.length
    ? connection.tools
    : fallbackDefinitions().map((definition) => ({
        type: "function" as const,
        function: {
          name: definition.name,
          description: definition.description,
          parameters: definition.parameters,
        },
      }));
  const definitions = envelopes
    .filter(({ function: tool }) => canExpose(tool.name, connection.health.capabilities))
    .filter(({ function: tool }) => !reservedNames.has(tool.name))
    .map(({ function: tool }) => fixedDefinition(tool, tool.name === "server_fs_write"));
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
            await client.json(settings, "/fetch", {
              url: String(args.url ?? ""),
              ...(args.max_bytes === undefined ? {} : { max_bytes: Number(args.max_bytes) }),
            }),
          );
        case "server_fetch_batch":
          return observation(
            await client.json(settings, "/fetch-batch", {
              urls: Array.isArray(args.urls) ? args.urls.map(String) : [],
              ...(args.max_bytes === undefined ? {} : { max_bytes: Number(args.max_bytes) }),
            }),
          );
        case "server_fs_read":
          return observation(
            await client.json(settings, "/fs/read", { path: String(args.path ?? "") }),
          );
        case "server_fs_write":
          return observation(
            await client.json(settings, "/fs/write", {
              path: String(args.path ?? ""),
              content: String(args.content ?? ""),
              confirmed: context.approvalGranted === true,
            }),
          );
        case "tts":
          {
            const bytes = await client.binary(settings, "/tts/edge", {
              text: String(args.text ?? ""),
              ...(args.voice === undefined ? {} : { voice: String(args.voice) }),
            });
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
