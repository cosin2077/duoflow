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
    totalBytes: z.number().int().nonnegative().optional(),
    offset: z.number().int().nonnegative().optional(),
    nextOffset: z.number().int().nonnegative().nullable().optional(),
    truncated: z.boolean().optional(),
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
const COMPANION_SAFE_CHAR_CAP = 180_000;
const COMPANION_SAFE_BASE64_BYTES = Math.floor(COMPANION_SAFE_CHAR_CAP / 4) * 3;

function trimUtf16CodePointPrefix(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let cut = maxChars;
  const prev = text.charCodeAt(cut - 1);
  const curr = text.charCodeAt(cut);
  if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
    cut = cut > 1 ? cut - 1 : Math.min(text.length, 2);
  }
  return text.slice(0, cut);
}

function decodeBase64Bytes(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function parseSemver(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function supportsFilesystemRangeRead(health: CompanionHealth): boolean {
  const fsCap = health.capabilities.filesystem ?? 0;
  if (fsCap >= 2) return true;
  if (fsCap < 1) return false;
  const parsed = parseSemver(health.hostVersion);
  if (!parsed) return false;
  const [major, minor, patch] = parsed;
  if (major > 0) return true;
  if (minor > 1) return true;
  return minor === 1 && patch >= 1;
}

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

export function createCompanionTools(
  client: CompanionToolClient,
  options: { supportsRangeRead?: boolean } = {},
): RegisteredTool[] {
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
        "读取 Native Companion 已授权根目录内的文件；offset 为 UTF-8 字节偏移（续读时直接传入上一次返回的 nextOffset），可选 maxBytes 或 maxChars 限制单次返回长度",
        objectParameters(
          {
            rootId: { type: "string" },
            path: { type: "string" },
            encoding: { type: "string", enum: ["utf8", "base64"], default: "utf8" },
            offset: {
              type: "integer",
              minimum: 0,
              description: "可选起始 UTF-8 字节偏移量（默认 0；续读直接传上一次的 nextOffset）",
            },
            maxBytes: {
              type: "integer",
              minimum: 1,
              maximum: 32 * 1024 * 1024,
              description: "可选单次读取最大字节数",
            },
            maxChars: {
              type: "integer",
              minimum: 1,
              maximum: MAX_OBSERVATION_CHARS,
              description: "可选单次读取最大字符数（默认 180000，上限 200000）",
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
        if (next.max_bytes !== undefined) {
          if (next.maxBytes === undefined) next.maxBytes = next.max_bytes;
          delete next.max_bytes;
        }
        if (typeof next.maxChars === "number" && next.maxChars > MAX_OBSERVATION_CHARS) {
          next.maxChars = MAX_OBSERVATION_CHARS;
        }
        return next;
      },
      execute: async (call, context) => {
        const rawArgs = call.arguments as Record<string, unknown>;
        const rawOffset =
          typeof rawArgs.offset === "number" &&
          Number.isInteger(rawArgs.offset) &&
          rawArgs.offset >= 0
            ? rawArgs.offset
            : undefined;
        const rawMaxBytes =
          typeof rawArgs.maxBytes === "number" &&
          Number.isInteger(rawArgs.maxBytes) &&
          rawArgs.maxBytes >= 1
            ? rawArgs.maxBytes
            : typeof rawArgs.max_bytes === "number" &&
                Number.isInteger(rawArgs.max_bytes) &&
                rawArgs.max_bytes >= 1
              ? rawArgs.max_bytes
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
        const {
          offset: _offset,
          maxBytes: _maxBytes,
          max_bytes: _snakeMaxBytes,
          maxChars: _maxChars,
          max_chars: _snakeMaxChars,
          ...baseProtocolArgs
        } = rawArgs;
        const hasExplicitPagination =
          rawOffset !== undefined || rawMaxBytes !== undefined || rawMaxChars !== undefined;
        const encoding = baseProtocolArgs.encoding === "base64" ? "base64" : "utf8";
        const safeCharCap = Math.min(
          rawMaxChars ?? COMPANION_SAFE_CHAR_CAP,
          COMPANION_SAFE_CHAR_CAP,
        );
        const safeBase64Bytes = Math.max(
          1,
          Math.min(
            COMPANION_SAFE_BASE64_BYTES,
            rawMaxChars !== undefined
              ? Math.max(1, Math.floor(safeCharCap / 4) * 3)
              : COMPANION_SAFE_BASE64_BYTES,
          ),
        );
        const supportsHostRange = options.supportsRangeRead !== false;
        const hostMaxBytes =
          encoding === "base64"
            ? rawMaxBytes !== undefined || rawMaxChars !== undefined || rawOffset !== undefined
              ? Math.min(rawMaxBytes ?? safeBase64Bytes, safeBase64Bytes)
              : options.supportsRangeRead === true
                ? safeBase64Bytes
                : undefined
            : rawMaxBytes;
        const hostMaxChars =
          encoding === "utf8"
            ? rawMaxChars !== undefined
              ? safeCharCap
              : options.supportsRangeRead === true && hasExplicitPagination
                ? safeCharCap
                : undefined
            : undefined;
        const input = NativeFilesystemReadParamsSchema.parse(
          supportsHostRange
            ? {
                ...baseProtocolArgs,
                ...(rawOffset === undefined ? {} : { offset: rawOffset }),
                ...(hostMaxBytes === undefined ? {} : { maxBytes: hostMaxBytes }),
                ...(hostMaxChars === undefined ? {} : { maxChars: hostMaxChars }),
              }
            : baseProtocolArgs,
        );
        const result = FilesystemReadResultSchema.parse(
          await client.call(
            "filesystem.read",
            input,
            callOptions(context.signal, companionRead.runtime.timeoutMs),
          ),
        );
        if (result.offset !== undefined || result.nextOffset !== undefined) {
          let data = result.data;
          let nextOffset = result.nextOffset ?? null;
          let bytes = result.bytes;
          let truncated = result.truncated ?? nextOffset !== null;
          const startOffset = result.offset ?? rawOffset ?? 0;
          const total = result.totalBytes ?? startOffset + result.bytes;
          if (data.length > safeCharCap) {
            if (result.encoding === "base64") {
              const rawBytes = decodeBase64Bytes(data);
              const deliveredBytes = rawBytes.subarray(
                0,
                Math.min(rawBytes.byteLength, safeBase64Bytes),
              );
              data = encodeBase64Bytes(deliveredBytes);
              bytes = deliveredBytes.byteLength;
              nextOffset = startOffset + bytes < total ? startOffset + bytes : null;
              truncated = startOffset > 0 || nextOffset !== null;
            } else {
              data = trimUtf16CodePointPrefix(data, safeCharCap);
              bytes = new TextEncoder().encode(data).byteLength;
              nextOffset = startOffset + bytes < total ? startOffset + bytes : null;
              truncated = startOffset > 0 || nextOffset !== null;
            }
          }
          return {
            observation: JSON.stringify({
              ...result,
              data,
              bytes,
              offset: startOffset,
              nextOffset,
              truncated,
            }),
          };
        }
        // Fallback when talking to an older Companion host (e.g. 0.1.0) that returned the full file without range fields:
        if (result.encoding === "base64") {
          if (hasExplicitPagination || result.data.length > safeCharCap) {
            const fullBytes = decodeBase64Bytes(result.data);
            const startByte = Math.min(rawOffset ?? 0, fullBytes.byteLength);
            const byteLimit = Math.min(rawMaxBytes ?? safeBase64Bytes, safeBase64Bytes);
            const slice = fullBytes.subarray(
              startByte,
              Math.min(fullBytes.byteLength, startByte + byteLimit),
            );
            const nextOffset =
              startByte + slice.byteLength < fullBytes.byteLength
                ? startByte + slice.byteLength
                : null;
            return {
              observation: JSON.stringify({
                ...result,
                data: encodeBase64Bytes(slice),
                bytes: slice.byteLength,
                totalBytes: fullBytes.byteLength,
                offset: startByte,
                nextOffset,
                truncated: startByte > 0 || nextOffset !== null,
              }),
            };
          }
          return {
            observation: JSON.stringify({
              ...result,
              truncated: result.truncated ?? false,
            }),
          };
        }
        const fullBytes = new TextEncoder().encode(result.data);
        if (hasExplicitPagination || result.data.length > safeCharCap) {
          const startByte = Math.min(rawOffset ?? 0, fullBytes.byteLength);
          const byteEnd = Math.min(
            fullBytes.byteLength,
            startByte + (rawMaxBytes ?? fullBytes.byteLength - startByte),
          );
          let decoded = new TextDecoder("utf8", { fatal: false }).decode(
            fullBytes.subarray(startByte, byteEnd),
          );
          if (decoded.endsWith("\uFFFD") && byteEnd < fullBytes.byteLength) {
            decoded = decoded.slice(0, -1);
          }
          if (decoded === "" && startByte < fullBytes.byteLength) {
            let width = 1;
            const maxProbe = Math.min(4, fullBytes.byteLength - startByte);
            while (
              width < maxProbe &&
              ((fullBytes[startByte + width] ?? 0) & 0b1100_0000) === 0b1000_0000
            ) {
              width += 1;
            }
            decoded = new TextDecoder("utf8", { fatal: false }).decode(
              fullBytes.subarray(startByte, startByte + width),
            );
          }
          decoded = trimUtf16CodePointPrefix(decoded, safeCharCap);
          const consumed = new TextEncoder().encode(decoded).byteLength;
          const nextOffset =
            startByte + consumed < fullBytes.byteLength ? startByte + consumed : null;
          return {
            observation: JSON.stringify({
              ...result,
              data: decoded,
              bytes: consumed,
              totalBytes: fullBytes.byteLength,
              offset: startByte,
              nextOffset,
              truncated: startByte > 0 || nextOffset !== null,
            }),
          };
        }
        return {
          observation: JSON.stringify({
            ...result,
            truncated: result.truncated ?? false,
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
          effect: "reversible-write",
          replay: "never",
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
  const fixed = createCompanionTools(client, {
    supportsRangeRead: supportsFilesystemRangeRead(health),
  }).filter(({ definition }) => {
    if (definition.name === "companion_info") return true;
    if (definition.name.startsWith("filesystem_"))
      return (health.capabilities.filesystem ?? 0) >= 1;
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
