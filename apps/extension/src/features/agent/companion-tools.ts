import {
  type CompanionHealth,
  NativeDynamicToolDefinitionsSchema,
  NativeFilesystemListParamsSchema,
  NativeFilesystemReadParamsSchema,
  NativeFilesystemWriteParamsSchema,
  NativeHttpFetchBatchParamsSchema,
  NativeHttpFetchParamsSchema,
  type NativeMethod,
  NativeTtsSpeakParamsSchema,
  type ToolCapability,
} from "@duoflow/contracts";
import { z } from "zod";

import type { RegisteredTool } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const FilesystemReadResultSchema = z
  .object({
    data: z.string(),
    encoding: z.enum(["utf8", "base64"]),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
const FilesystemWriteResultSchema = z.object({ bytes: z.number().int().nonnegative() }).strict();
const FilesystemListResultSchema = z.array(
  z
    .object({
      name: z.string(),
      kind: z.enum(["file", "directory", "other"]),
    })
    .strict(),
);
const TtsResultSchema = z.object({ spoken: z.literal(true) }).strict();
const DynamicToolResultSchema = z.object({ observation: z.string() }).strict();
const HttpFetchResultSchema = z
  .object({
    ok: z.boolean(),
    status: z.number().int().nonnegative(),
    url: z.string().url(),
    contentType: z.string(),
    text: z.string(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
const HttpBatchResultSchema = z
  .object({
    results: z.array(
      z.union([
        HttpFetchResultSchema,
        z.object({ ok: z.literal(false), error: z.string() }).strict(),
      ]),
    ),
  })
  .strict();
const MAX_OBSERVATION_CHARS = 200_000;

function callOptions(signal: AbortSignal | undefined, timeoutMs: number) {
  return { ...(signal === undefined ? {} : { signal }), timeoutMs };
}

export interface CompanionToolClient {
  health(): Promise<CompanionHealth>;
  call(
    method: Exclude<NativeMethod, "cancel" | "health">,
    params: unknown,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<unknown>;
}

const companionRead = {
  scope: "local",
  effect: "read",
  risk: "medium",
  executor: "companion",
  replay: "safe",
  permissions: ["nativeMessaging"],
  runtime: { outputTrust: "local-file", timeoutMs: 60_000, surfaces: ["agent"] },
} as const;
const companionWrite = {
  ...companionRead,
  effect: "external-write",
  risk: "high",
  replay: "never",
  runtime: { outputTrust: "local-file", timeoutMs: 120_000, surfaces: ["agent"] },
} as const;
const networkRead = {
  scope: "network",
  effect: "read",
  risk: "medium",
  executor: "companion",
  replay: "safe",
  permissions: ["nativeMessaging"],
  runtime: { outputTrust: "web", timeoutMs: 120_000, surfaces: ["agent"] },
} as const;

export function createCompanionTools(client: CompanionToolClient): RegisteredTool[] {
  return [
    {
      definition: defineTool(
        "companion_info",
        "查看 Native Companion 版本和当前可用能力",
        objectParameters({}),
        companionRead,
      ),
      execute: async () => ({ observation: JSON.stringify(await client.health()) }),
    },
    {
      definition: defineTool(
        "filesystem_list",
        "列出 Native Companion 已授权根目录内的文件和子目录",
        objectParameters(
          {
            rootId: { type: "string" },
            path: { type: "string", default: "." },
          },
          ["rootId"],
        ),
        companionRead,
      ),
      execute: async (call, context) => {
        const input = NativeFilesystemListParamsSchema.parse(call.arguments);
        const result = FilesystemListResultSchema.parse(
          await client.call(
            "filesystem.list",
            input,
            callOptions(context.signal, companionRead.runtime.timeoutMs),
          ),
        );
        return { observation: JSON.stringify(result) };
      },
    },
    {
      definition: defineTool(
        "filesystem_read",
        "读取 Native Companion 已授权根目录内的文件；可选 offset 与 maxChars 分段读取（单次最多返回 200000 字符）",
        objectParameters(
          {
            rootId: { type: "string" },
            path: { type: "string" },
            encoding: { type: "string", enum: ["utf8", "base64"], default: "utf8" },
            offset: { type: "integer", minimum: 0, description: "可选字符起始偏移量（默认 0）" },
            maxChars: {
              type: "integer",
              minimum: 1,
              maximum: MAX_OBSERVATION_CHARS,
              description: "可选单次读取最大字符数（默认 200000）",
            },
          },
          ["rootId", "path"],
        ),
        companionRead,
      ),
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
      execute: async (call, context) => {
        const rawArgs = call.arguments as Record<string, unknown>;
        const rawOffset =
          typeof rawArgs.offset === "number" && Number.isInteger(rawArgs.offset) && rawArgs.offset >= 0
            ? rawArgs.offset
            : undefined;
        const rawMaxChars =
          typeof rawArgs.maxChars === "number" &&
          Number.isInteger(rawArgs.maxChars) &&
          rawArgs.maxChars >= 1
            ? Math.min(MAX_OBSERVATION_CHARS, rawArgs.maxChars)
            : typeof rawArgs.max_chars === "number" &&
                Number.isInteger(rawArgs.max_chars) &&
                rawArgs.max_chars >= 1
              ? Math.min(MAX_OBSERVATION_CHARS, rawArgs.max_chars)
              : undefined;
        const { offset: _offset, maxChars: _maxChars, max_chars: _snakeMaxChars, ...protocolArgs } =
          rawArgs;
        const input = NativeFilesystemReadParamsSchema.parse(protocolArgs);
        const result = FilesystemReadResultSchema.parse(
          await client.call(
            "filesystem.read",
            input,
            callOptions(context.signal, companionRead.runtime.timeoutMs),
          ),
        );
        const start = Math.min(rawOffset ?? 0, result.data.length);
        const limit = rawMaxChars ?? MAX_OBSERVATION_CHARS;
        const end = Math.min(start + limit, result.data.length);
        const truncated = start > 0 || end < result.data.length;
        return {
          observation: JSON.stringify({
            ...result,
            data: result.data.slice(start, end),
            truncated,
            ...(rawOffset !== undefined || rawMaxChars !== undefined
              ? {
                  offset: start,
                  nextOffset: end < result.data.length ? end : null,
                }
              : {}),
          }),
        };
      },
    },
    {
      definition: defineTool(
        "filesystem_write",
        "写入 Native Companion 已授权根目录内的相对路径",
        objectParameters(
          {
            rootId: { type: "string" },
            path: { type: "string" },
            data: { type: "string", maxLength: 2_000_000 },
            encoding: { type: "string", enum: ["utf8", "base64"], default: "utf8" },
            overwrite: { type: "boolean", default: false },
          },
          ["rootId", "path", "data"],
        ),
        companionWrite,
      ),
      execute: async (call, context) => {
        const input = NativeFilesystemWriteParamsSchema.parse(call.arguments);
        const result = FilesystemWriteResultSchema.parse(
          await client.call(
            "filesystem.write",
            input,
            callOptions(context.signal, companionWrite.runtime.timeoutMs),
          ),
        );
        return { observation: JSON.stringify(result) };
      },
    },
    {
      definition: defineTool(
        "tts",
        "通过 Native Companion 使用系统语音朗读文本",
        objectParameters(
          {
            text: { type: "string", maxLength: 20_000 },
            voice: { type: "string" },
            rate: { type: "integer", minimum: 90, maximum: 500 },
          },
          ["text"],
        ),
        {
          ...companionRead,
          runtime: { outputTrust: "trusted-status", timeoutMs: 60_000, surfaces: ["agent"] },
        },
      ),
      execute: async (call, context) => {
        const input = NativeTtsSpeakParamsSchema.parse(call.arguments);
        const result = TtsResultSchema.parse(
          await client.call(
            "tts.speak",
            input,
            callOptions(context.signal, companionWrite.runtime.timeoutMs),
          ),
        );
        return { observation: JSON.stringify(result) };
      },
    },
    {
      definition: defineTool(
        "http_fetch",
        "通过 Native Companion 抓取公开 HTTP(S) 文本；拒绝私网、凭据、重定向并限制响应大小",
        objectParameters(
          {
            url: { type: "string" },
            maxBytes: { type: "integer", minimum: 1, maximum: 10_485_760, default: 2_097_152 },
          },
          ["url"],
        ),
        networkRead,
      ),
      execute: async (call, context) => {
        const input = NativeHttpFetchParamsSchema.parse(call.arguments);
        const result = HttpFetchResultSchema.parse(
          await client.call(
            "http.fetch",
            input,
            callOptions(context.signal, networkRead.runtime.timeoutMs),
          ),
        );
        return { observation: JSON.stringify(result) };
      },
    },
    {
      definition: defineTool(
        "http_fetch_batch",
        "通过 Native Companion 并行抓取最多 20 个公开 HTTP(S) 文本",
        objectParameters(
          {
            urls: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
              maxItems: 20,
            },
            maxBytes: { type: "integer", minimum: 1, maximum: 10_485_760, default: 2_097_152 },
          },
          ["urls"],
        ),
        networkRead,
      ),
      execute: async (call, context) => {
        const input = NativeHttpFetchBatchParamsSchema.parse(call.arguments);
        const result = HttpBatchResultSchema.parse(
          await client.call(
            "http.fetch_batch",
            input,
            callOptions(context.signal, networkRead.runtime.timeoutMs),
          ),
        );
        return { observation: JSON.stringify(result) };
      },
    },
  ];
}

function isCompanionCapability(capability: ToolCapability): boolean {
  return (
    capability.scope === "local" &&
    capability.executor === "companion" &&
    capability.permissions.length === 1 &&
    capability.permissions[0] === "nativeMessaging"
  );
}

export async function loadCompanionTools(
  client: CompanionToolClient,
  reservedNames: ReadonlySet<string>,
): Promise<RegisteredTool[]> {
  let health: CompanionHealth;
  try {
    health = await client.health();
  } catch {
    return [];
  }
  const fixed = createCompanionTools(client).filter(({ definition }) => {
    if (definition.name === "companion_info") return true;
    if (definition.name.startsWith("filesystem_")) return health.capabilities.filesystem === 1;
    if (definition.name === "tts") return health.capabilities.tts === 1;
    if (definition.name.startsWith("http_")) return health.capabilities.http === 1;
    return false;
  });
  if (health.capabilities.tools !== 1) return fixed;

  try {
    const seen = new Set([...reservedNames, ...fixed.map(({ definition }) => definition.name)]);
    const definitions = NativeDynamicToolDefinitionsSchema.parse(
      await client.call("tools.list", {}),
    );
    const dynamic: RegisteredTool[] = [];
    for (const definition of definitions) {
      if (seen.has(definition.name) || !isCompanionCapability(definition.capability)) continue;
      seen.add(definition.name);
      dynamic.push({
        definition,
        execute: async (call, context) => {
          const result = DynamicToolResultSchema.parse(
            await client.call(
              "tools.call",
              { name: definition.name, arguments: call.arguments },
              callOptions(context.signal, definition.runtime.timeoutMs),
            ),
          );
          return {
            observation: result.observation.slice(0, MAX_OBSERVATION_CHARS),
          };
        },
      });
    }
    return [...fixed, ...dynamic];
  } catch {
    return fixed;
  }
}
