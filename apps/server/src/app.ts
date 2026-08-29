import { open, realpath } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";

import { ZodError } from "zod";

import { authenticate } from "./auth";
import type { ServerConfig } from "./config";
import { synthesizeEdgeSpeech } from "./edge-tts";
import { publicErrorMessage, ServerError } from "./errors";
import { ServerHttpFetcher } from "./http-fetch";
import {
  dumpConversations,
  dumpState,
  getConversation,
  loadState,
  searchConversations,
} from "./records";
import { handleRemoteControlRoute } from "./remote-control/routes";
import {
  attachRemoteControlSocket,
  type RemoteControlSocketNotifier,
} from "./remote-control/socket";
import {
  atomicWriteJson,
  atomicWriteText,
  readJson,
  resolveExistingInRoot,
  resolveWriteInRoot,
  storagePaths,
} from "./storage";

const VERSION = "0.7.0";
const API_MOUNT = "/remote/assist/api";
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 500 * 1024;
const SERVER_SETTING_KEYS = new Set([
  "serverurl",
  "serverauthmode",
  "serverusername",
  "serverpassword",
  "servertoken",
]);
const SENSITIVE_CONFIG_KEYS = new Set([
  ...SERVER_SETTING_KEYS,
  "apikey",
  "searchapikey",
  "anysearchapikey",
  "customheaders",
  "authorization",
  "cookie",
  "password",
  "token",
  "secret",
  "credential",
  "credentials",
]);
const SENSITIVE_CONFIG_KEY_SUFFIXES = [
  "apikey",
  "password",
  "token",
  "secret",
  "authorization",
  "cookie",
  "credential",
  "credentials",
] as const;

const TOOL_DEFINITIONS = [
  {
    type: "function",
    xWebAssist: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 8_000 },
    function: {
      name: "server_info",
      description: "查看 Web Assist Server 的连接状态与能力",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
    function: {
      name: "server_fetch",
      description: "通过 Web Assist Server 抓取单个 HTTP(S) URL",
      parameters: {
        type: "object",
        properties: { url: { type: "string" }, max_bytes: { type: "integer" } },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 120_000 },
    function: {
      name: "server_fetch_batch",
      description: "通过 Web Assist Server 并发抓取多个 HTTP(S) URL",
      parameters: {
        type: "object",
        properties: {
          urls: { type: "array", items: { type: "string" } },
          max_bytes: { type: "integer" },
        },
        required: ["urls"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
    function: {
      name: "server_fs_read",
      description: "读取 Web Assist Server root 内的文本文件",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PERSISTENT_WRITE", outputTrust: "server", timeoutMs: 60_000 },
    function: {
      name: "server_fs_write",
      description: "经用户确认后写入 Web Assist Server root 内的文本文件",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PAGE_REVERSIBLE", outputTrust: "trusted-status", timeoutMs: 30_000 },
    function: {
      name: "tts",
      description: "通过 Web Assist Server 合成 Edge TTS 音频",
      parameters: {
        type: "object",
        properties: { text: { type: "string" }, voice: { type: "string" } },
        required: ["text"],
      },
    },
  },
] as const;

export interface ServerDependencies {
  httpFetcher?: ServerHttpFetcher;
  synthesizeSpeech?: (text: string, voice?: string) => Promise<Buffer>;
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "cache-control": "no-store",
  });
  response.end(body);
}

async function readBody(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const rawChunk of request) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    total += chunk.byteLength;
    if (total > maxBytes) throw new ServerError(413, "请求体过大");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ServerError(400, "请求 JSON 格式无效");
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ServerError(400, "请求对象格式无效");
  }
  return value as Record<string, unknown>;
}

async function assertNotSensitiveFile(
  root: string,
  requestedPath: string,
  authFile: string,
): Promise<void> {
  const sensitive = path.resolve(authFile);
  const lexical = path.resolve(root, requestedPath);
  if (lexical === sensitive) throw new ServerError(403, "拒绝访问 Server 敏感文件");
  try {
    if ((await realpath(lexical)) === sensitive) {
      throw new ServerError(403, "拒绝访问 Server 敏感文件");
    }
  } catch (error) {
    if (error instanceof ServerError) throw error;
  }
}

function stripConfigSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripConfigSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      const normalizedKey = key.replace(/[^a-z0-9]/giu, "").toLowerCase();
      const sensitive =
        SENSITIVE_CONFIG_KEYS.has(normalizedKey) ||
        SENSITIVE_CONFIG_KEY_SUFFIXES.some((suffix) => normalizedKey.endsWith(suffix));
      return sensitive ? [] : [[key, stripConfigSecrets(item)]];
    }),
  );
}

function sanitizeConfigPayload(input: unknown): Record<string, unknown> {
  const payload = record(input);
  const chatSettings = record(payload.chatSettings);
  const siteData = record(payload.siteData);
  const sanitizedChat = record(stripConfigSecrets(chatSettings));
  const sanitizedSiteData = record(stripConfigSecrets(siteData));
  return {
    app: "web-assist",
    version: typeof payload.version === "number" ? payload.version : 3,
    ts: typeof payload.ts === "number" ? payload.ts : Date.now(),
    chatSettings: sanitizedChat,
    siteData: sanitizedSiteData,
  };
}

async function handleApi(
  request: IncomingMessage,
  response: ServerResponse,
  config: ServerConfig,
  dependencies: Required<ServerDependencies>,
  remoteSocket: RemoteControlSocketNotifier,
  signal: AbortSignal,
): Promise<void> {
  if (request.method === "OPTIONS") {
    sendJson(response, 204, {});
    return;
  }
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (!pathname.startsWith(API_MOUNT)) throw new ServerError(404, "未知 Server 路径");
  const user = authenticate(request.headers.authorization, config.authUsers);
  if (!user) {
    response.setHeader(
      "www-authenticate",
      'Bearer realm="web-assist", Basic realm="web-assist", charset="UTF-8"',
    );
    throw new ServerError(401, "Server 鉴权失败");
  }
  const route = pathname.slice(API_MOUNT.length) || "/";
  const paths = storagePaths(config.root, user.username);

  if (route.startsWith("/remote-control")) {
    const result = await handleRemoteControlRoute({
      method: request.method,
      route,
      request,
      body: request.method === "GET" ? {} : await readBody(request),
      paths,
      signal,
    });
    if (result) {
      sendJson(response, result.status, result.body);
      if (result.notify) remoteSocket.notify(user.username, result.notify.taskId);
      return;
    }
  }

  if (request.method === "GET" && route === "/health") {
    sendJson(response, 200, {
      ok: true,
      name: "web-assist-server",
      version: VERSION,
      basePath: API_MOUNT,
      capabilities: [
        "fetch",
        "fetch_batch",
        "fs",
        "config",
        "state",
        "conversations",
        "tts",
        "remote_control",
      ],
      root: paths.base,
      uptime: Math.round(process.uptime()),
    });
    return;
  }
  if (request.method === "GET" && route === "/tools") {
    sendJson(response, 200, { ok: true, version: VERSION, tools: TOOL_DEFINITIONS });
    return;
  }
  if (request.method === "POST" && route === "/config/dump") {
    const body = record(await readBody(request));
    const payload = sanitizeConfigPayload(body.payload);
    const bytes = await atomicWriteJson(paths.configFile, payload);
    sendJson(response, 200, { ok: true, ts: payload.ts, bytes });
    return;
  }
  if (request.method === "POST" && route === "/config/load") {
    await readBody(request);
    const payload = await readJson(paths.configFile);
    if (payload === undefined) {
      sendJson(response, 200, { ok: true, found: false });
      return;
    }
    sendJson(response, 200, { ok: true, found: true, payload: sanitizeConfigPayload(payload) });
    return;
  }
  if (request.method === "POST" && route === "/fetch") {
    const body = record(await readBody(request));
    const result = await dependencies.httpFetcher.fetch({
      url: body.url,
      ...(body.max_bytes === undefined ? {} : { maxBytes: Number(body.max_bytes) }),
    });
    sendJson(response, result.ok ? 200 : 400, result);
    return;
  }
  if (request.method === "POST" && route === "/fetch-batch") {
    const body = record(await readBody(request));
    const result = await dependencies.httpFetcher.fetchBatch({
      urls: body.urls,
      ...(body.max_bytes === undefined ? {} : { maxBytes: Number(body.max_bytes) }),
    });
    sendJson(response, 200, result);
    return;
  }
  if (request.method === "POST" && route === "/fs/read") {
    const body = record(await readBody(request));
    const relativePath = typeof body.path === "string" ? body.path : "";
    await assertNotSensitiveFile(paths.base, relativePath, config.authFile);
    const file = await resolveExistingInRoot(paths.base, relativePath);
    const handle = await open(file, "r");
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) throw new ServerError(400, "仅允许读取普通文件");
      const buffer = Buffer.alloc(Math.min(stats.size, MAX_FILE_BYTES + 1));
      const bytesRead =
        buffer.byteLength === 0
          ? 0
          : (await handle.read(buffer, 0, buffer.byteLength, 0)).bytesRead;
      const truncated = stats.size > MAX_FILE_BYTES || bytesRead > MAX_FILE_BYTES;
      sendJson(response, 200, {
        ok: true,
        path: relativePath,
        size: stats.size,
        truncated,
        content: buffer.subarray(0, Math.min(bytesRead, MAX_FILE_BYTES)).toString("utf8"),
      });
    } finally {
      await handle.close();
    }
    return;
  }
  if (request.method === "POST" && route === "/fs/write") {
    const body = record(await readBody(request));
    const relativePath = typeof body.path === "string" ? body.path : "";
    const content = typeof body.content === "string" ? body.content : "";
    await assertNotSensitiveFile(paths.base, relativePath, config.authFile);
    const file = await resolveWriteInRoot(paths.base, relativePath);
    await atomicWriteText(file, content);
    sendJson(response, 200, {
      ok: true,
      path: relativePath,
      bytes: Buffer.byteLength(content),
    });
    return;
  }
  if (request.method === "POST" && route === "/state/dump") {
    const body = record(await readBody(request, 128 * 1024 * 1024));
    sendJson(
      response,
      200,
      await dumpState(paths, typeof body.origin === "string" ? body.origin : "", body.payload),
    );
    return;
  }
  if (request.method === "POST" && route === "/state/load") {
    const body = record(await readBody(request));
    sendJson(
      response,
      200,
      await loadState(paths, typeof body.origin === "string" ? body.origin : ""),
    );
    return;
  }
  if (request.method === "POST" && route === "/conversations/dump") {
    const body = record(await readBody(request, 64 * 1024 * 1024));
    sendJson(
      response,
      200,
      await dumpConversations(
        paths,
        typeof body.origin === "string" ? body.origin : "",
        body.conversations,
        typeof body.ts === "string" ? body.ts : new Date().toISOString(),
      ),
    );
    return;
  }
  if (request.method === "POST" && route === "/conversations/get") {
    const body = record(await readBody(request));
    sendJson(
      response,
      200,
      await getConversation(
        paths,
        typeof body.convId === "string" ? body.convId : "",
        typeof body.origin === "string" ? body.origin : undefined,
      ),
    );
    return;
  }
  if (request.method === "POST" && route === "/conversations/search") {
    const body = record(await readBody(request));
    sendJson(
      response,
      200,
      await searchConversations(
        paths,
        typeof body.query === "string" ? body.query : "",
        typeof body.origin === "string" ? body.origin : undefined,
        typeof body.limit === "number" ? body.limit : 10,
      ),
    );
    return;
  }
  if (request.method === "POST" && route === "/tts/edge") {
    const body = record(await readBody(request, 4 * 1024 * 1024));
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) throw new ServerError(400, "缺少 TTS text");
    const voice =
      typeof body.voice === "string" && body.voice.trim() ? body.voice.trim() : undefined;
    const audio = await dependencies.synthesizeSpeech(text, voice);
    response.writeHead(200, {
      "content-type": "audio/mpeg",
      "content-length": audio.byteLength,
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    });
    response.end(audio);
    return;
  }
  throw new ServerError(404, "未知 Server API");
}

export function createWebAssistServer(
  config: ServerConfig,
  dependencies: ServerDependencies = {},
): http.Server {
  const resolvedDependencies: Required<ServerDependencies> = {
    httpFetcher: dependencies.httpFetcher ?? new ServerHttpFetcher(),
    synthesizeSpeech: dependencies.synthesizeSpeech ?? synthesizeEdgeSpeech,
  };
  const server = http.createServer((request, response) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.once("aborted", abort);
    response.once("close", abort);
    void handleApi(request, response, config, resolvedDependencies, remoteSocket, controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted || response.destroyed) return;
        const status =
          error instanceof ServerError ? error.status : error instanceof ZodError ? 400 : 500;
        sendJson(response, status, { ok: false, error: publicErrorMessage(error) });
      })
      .finally(() => {
        request.off("aborted", abort);
        response.off("close", abort);
      });
  });
  const remoteSocket = attachRemoteControlSocket(server, config);
  return server;
}
