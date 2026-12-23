import { createServer, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";

interface FixtureWebSocket {
  on(event: "message", listener: (data: { toString(): string }) => void): void;
  send(data: string): void;
  terminate(): void;
}
const { WebSocketServer } = createRequire(new URL("../../../server/package.json", import.meta.url))(
  "ws",
) as {
  WebSocketServer: new (options: {
    noServer: boolean;
  }) => {
    clients: Set<FixtureWebSocket>;
    handleUpgrade(
      request: import("node:http").IncomingMessage,
      socket: import("node:stream").Duplex,
      head: Buffer,
      callback: (socket: FixtureWebSocket) => void,
    ): void;
    close(): void;
  };
};

export interface ProviderMessage {
  role?: string;
  content?: unknown;
}

interface ProviderRequest {
  messages?: ProviderMessage[];
  max_completion_tokens?: number;
  max_tokens?: number;
}

function latestTaskPrompt(messages: ProviderMessage[]): string {
  const normalized = messages.map((message) => ({
    ...message,
    content: Array.isArray(message.content)
      ? message.content
          .map((part: unknown) =>
            part &&
            typeof part === "object" &&
            "type" in part &&
            part.type === "text" &&
            "text" in part &&
            typeof part.text === "string"
              ? part.text
              : "",
          )
          .join("")
      : message.content,
  }));
  return [...normalized].reverse().find(isPromptUserMessage)?.content ?? "";
}

function isPromptUserMessage(
  message: ProviderMessage,
): message is ProviderMessage & { content: string } {
  return (
    message.role === "user" &&
    typeof message.content === "string" &&
    message.content !== "查看上一条消息关联的页面截图。" &&
    !message.content.startsWith("<system-reminder>") &&
    !isRuntimeEnvelope(message.content)
  );
}

function isRuntimeEnvelope(content: string): boolean {
  try {
    const parsed = JSON.parse(content) as {
      __wa_message?: { source?: unknown };
    };
    return typeof parsed.__wa_message?.source === "string";
  } catch {
    return false;
  }
}

/**
 * 超过 8 KiB 的 page_snapshot 会被外置成
 * `{resultType:"file", fileRef, preview:"{\"title\":...,\"nodes\":[...`，
 * 节点 JSON 只在 preview 里以截断前缀存在。测试只关心节点，不必关心完整性，
 * 因此这里从 preview 中逐字符扫出完整的节点对象，跳过未闭合的末尾片段。
 */
function snapshotNodesFromPreview(preview: string): Array<Record<string, unknown>> {
  const marker = /"nodes"\s*:\s*\[/u.exec(preview);
  if (!marker) return [];
  const nodes: Array<Record<string, unknown>> = [];
  let index = marker.index + marker[0].length;
  while (index < preview.length) {
    while (index < preview.length && /[\s,]/u.test(preview[index] as string)) index += 1;
    if (preview[index] !== "{") break;
    const start = index;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let closed = false;
    for (; index < preview.length; index += 1) {
      const character = preview[index] as string;
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') {
        inString = true;
        continue;
      }
      if (character === "{") depth += 1;
      else if (character === "}" && --depth === 0) {
        index += 1;
        closed = true;
        break;
      }
    }
    if (!closed) break;
    const slice = preview.slice(start, index);
    try {
      const value: unknown = JSON.parse(slice);
      if (value && typeof value === "object" && !Array.isArray(value))
        nodes.push(value as Record<string, unknown>);
    } catch {
      break;
    }
  }
  return nodes;
}

/**
 * 把一条 tool 消息的正文还原成测试可直接读的 snapshot 对象：
 * 内联结果直接取 payload，被外置的文件结果从 preview 前缀里还原 nodes。
 */
function snapshotEnvelope(content: unknown):
  | {
      truncated?: boolean;
      nodes?: Array<Record<string, unknown>>;
    }
  | undefined {
  if (typeof content !== "string") return undefined;
  let envelope: unknown;
  try {
    envelope = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!envelope || typeof envelope !== "object") return undefined;
  const payloadRaw = (envelope as { payload?: unknown }).payload;
  let payload: unknown = payloadRaw;
  if (typeof payloadRaw === "string") {
    try {
      payload = JSON.parse(payloadRaw);
    } catch {
      return undefined;
    }
  }
  if (!payload || typeof payload !== "object") return undefined;
  const value = payload as { resultType?: unknown; preview?: unknown; nodes?: unknown };
  if (value.resultType === "file") {
    const preview = typeof value.preview === "string" ? value.preview : "";
    return { truncated: true, nodes: snapshotNodesFromPreview(preview) };
  }
  return value as { truncated?: boolean; nodes?: Array<Record<string, unknown>> };
}

function html(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

function jsonChunk(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function sendText(response: ServerResponse, content: string): void {
  response.write(
    jsonChunk({
      choices: [{ delta: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
    }),
  );
  response.end("data: [DONE]\n\n");
}

async function sendStreamedText(
  response: ServerResponse,
  first: string,
  second: string,
  delayMs = 500,
): Promise<void> {
  response.write(jsonChunk({ choices: [{ delta: { content: first }, finish_reason: null }] }));
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  response.write(
    jsonChunk({
      choices: [{ delta: { content: second }, finish_reason: "stop" }],
      usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
    }),
  );
  response.end("data: [DONE]\n\n");
}

function sendTool(
  response: ServerResponse,
  id: string,
  name: string,
  args: Record<string, unknown>,
): void {
  response.write(
    jsonChunk({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    }),
  );
  response.end("data: [DONE]\n\n");
}

async function readJson(request: import("node:http").IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

async function listen(server: Server, host = "127.0.0.1"): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server has no TCP port");
  return address.port;
}

export class ProviderFixtureServer {
  agentResponder?: (input: {
    prompt: string;
    messages: ProviderMessage[];
  }) =>
    | { name: string; args: Record<string, unknown>; progress?: string }
    | { content: string }
    | { error: string }
    | { hold: true; progress?: string; wait?: Promise<string> }
    | undefined;
  readonly requests = new Map<string, number>();
  readonly modelRequestBodies: Array<{ path: string; body: unknown }> = [];
  readonly taskPrompts: string[] = [];
  readonly requestBudgets: Array<{ prompt: string; maxOutputTokens?: number }> = [];
  readonly outputParameterAttempts: Array<{
    prompt: string;
    parameter: string;
    value?: number;
    session?: string;
  }> = [];
  readonly capturedPageSnapshots: unknown[] = [];
  readonly capturedFileSystemResults: string[] = [];
  readonly customToolFetchRequests: Array<{ cookie?: string; marker?: string }> = [];
  pageToolSlowFetchRequests = 0;
  pageToolSlowFetchAborts = 0;
  sandboxPingRequests = 0;
  earlyStreamCloses = 0;
  readonly streamCloses = new Map<string, number>();
  holdNextSummary = false;
  heldSummaries = 0;
  summaryDelayMs = 0;
  readonly contextRecoveryRequests: Array<{
    prompt: string;
    summarized: boolean;
    contentChars: number;
  }> = [];
  private primary?: Server;
  private networkSockets?: InstanceType<typeof WebSocketServer>;
  private secondary?: Server;
  private pending = new Set<ServerResponse>();
  readonly barrierRequests = new Map<string, number>();
  readonly networkDataRequests = new Map<string, number>();
  readonly passiveRequests = new Map<
    string,
    { count: number; method: string; body: string; header?: string }
  >();
  readonly observedSocketSends: Array<{ marker: string | null; body: string }> = [];
  private barrierResponses = new Map<string, ServerResponse>();
  readonly metricRequests = new Map<
    string,
    { count: number; requestBytes: number; responseBytes: number }
  >();
  private metricResponses = new Map<string, ServerResponse>();
  readonly reconnectRequests = new Map<string, number>();
  private reconnectResponses = new Map<string, ServerResponse>();
  primaryUrl = "";
  secondaryUrl = "";
  private serverConfig?: unknown;
  readonly storageFiles = new Map<
    string,
    { content: string; contentType: "text/plain" | "application/json"; updatedAt: number }
  >();
  readonly archiveChunks = new Map<string, string>();
  readonly archiveSnapshots = new Map<string, unknown>();

  async start(): Promise<void> {
    this.secondary = createServer((request, response) => {
      if (request.url !== "/lifecycle-hook-data") {
        response.setHeader("access-control-allow-origin", "*");
      }
      if (request.url === "/lifecycle-hook-data") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ source: "extension-broker" }));
        return;
      }
      if (request.url === "/custom-tool-data") {
        this.customToolFetchRequests.push({
          ...(request.headers.cookie === undefined ? {} : { cookie: request.headers.cookie }),
          ...(request.headers["x-web-assist-tool"] === undefined
            ? {}
            : { marker: String(request.headers["x-web-assist-tool"]) }),
        });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ fixture: "privileged-network" }));
        return;
      }
      if (request.url === "/frame") {
        response.end(html("E2E Frame", '<button id="frame-button">Frame action</button>'));
        return;
      }
      if (request.url === "/next") {
        response.end(html("E2E Next", "<main><h1>跨域导航后的页面</h1></main>"));
        return;
      }
      response.statusCode = 404;
      response.end("not found");
    });
    const secondaryPort = await listen(this.secondary);
    this.secondaryUrl = `http://localhost:${secondaryPort}`;

    this.primary = createServer(async (request, response) => {
      response.setHeader("access-control-allow-origin", "*");
      if (request.url === "/slow-download") {
        // Keep a real Chrome download in progress long enough for the MV3 restart scenario.
        const totalBytes = 4 * 1024 * 1024;
        const chunk = Buffer.alloc(64 * 1024, 0x78);
        let sentBytes = 0;
        const sendChunk = () => {
          if (response.destroyed) {
            clearInterval(timer);
            return;
          }
          if (sentBytes >= totalBytes) {
            clearInterval(timer);
            response.end();
            return;
          }
          const size = Math.min(chunk.byteLength, totalBytes - sentBytes);
          sentBytes += size;
          response.write(chunk.subarray(0, size));
        };
        response.writeHead(200, {
          "content-length": String(totalBytes),
          "content-type": "text/plain",
        });
        const timer = setInterval(sendChunk, 50);
        response.on("close", () => clearInterval(timer));
        sendChunk();
        return;
      }
      if (request.url === "/page-tool-slow") {
        this.pageToolSlowFetchRequests += 1;
        response.writeHead(200, { "content-type": "application/json" });
        response.flushHeaders();
        const timer = setTimeout(() => {
          response.end(JSON.stringify({ source: "page-tool-late" }));
        }, 15_000);
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          clearTimeout(timer);
          if (!response.writableEnded) this.pageToolSlowFetchAborts += 1;
        });
        return;
      }
      if (request.url === "/page-tool-fast") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ source: "page-tool-fast" }));
        return;
      }
      if (request.url?.startsWith("/network-passive?")) {
        const marker = new URL(request.url, "http://fixture.test").searchParams.get("marker");
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const payload = {
          method: request.method ?? "",
          body: Buffer.concat(chunks).toString("utf8"),
          ...(request.headers["x-fixture"] === undefined
            ? {}
            : { header: String(request.headers["x-fixture"]) }),
        };
        if (marker)
          this.passiveRequests.set(marker, {
            count: (this.passiveRequests.get(marker)?.count ?? 0) + 1,
            ...payload,
          });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(payload));
        return;
      }
      if (request.url?.startsWith("/network-data")) {
        const marker = new URL(request.url, "http://fixture.test").searchParams.get("marker");
        if (marker)
          this.networkDataRequests.set(marker, (this.networkDataRequests.get(marker) ?? 0) + 1);
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            result: "network-fixture-response",
            password: "fixture-response-secret",
          }),
        );
        return;
      }
      if (request.url?.startsWith("/network-no-body")) {
        const marker = new URL(request.url, "http://fixture.test").searchParams.get("marker");
        if (marker)
          this.networkDataRequests.set(marker, (this.networkDataRequests.get(marker) ?? 0) + 1);
        response.statusCode = 204;
        response.end();
        return;
      }
      if (request.url === "/network-xhr-binary") {
        response.statusCode = 206;
        response.setHeader("content-type", "application/octet-stream");
        response.end(Buffer.from([0, 1, 2, 3]));
        return;
      }
      if (request.url === "/network-cache-page") {
        response.setHeader("cache-control", "public, max-age=60");
        response.end(
          html(
            "Network cache lifecycle",
            '<script src="/network-cache-state.js"></script><main><a href="/network-cache-next">Leave lifecycle page</a></main>',
          ),
        );
        return;
      }
      if (request.url === "/network-cache-state.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(
          `window.networkCacheNonce = crypto.randomUUID(); window.networkCacheShows = []; addEventListener('pageshow', event => window.networkCacheShows.push({ persisted: event.persisted, nonce: window.networkCacheNonce }));`,
        );
        return;
      }
      if (request.url === "/network-cache-next") {
        response.setHeader("cache-control", "public, max-age=60");
        response.end(html("Network cache destination", "<main>Lifecycle destination</main>"));
        return;
      }
      if (request.url?.startsWith("/network-reconnect-release/")) {
        const marker = request.url.slice("/network-reconnect-release/".length),
          held = this.reconnectResponses.get(marker);
        if (!held) {
          response.writeHead(409);
          response.end("not ready");
          return;
        }
        held.write("data: stage-two\n\n");
        response.end("released");
        return;
      }
      if (request.url?.startsWith("/network-reconnect/")) {
        const marker = request.url.slice("/network-reconnect/".length),
          count = (this.reconnectRequests.get(marker) ?? 0) + 1;
        this.reconnectRequests.set(marker, count);
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        response.flushHeaders();
        if (count === 1) {
          response.end("retry: 10\ndata: stage-one\n\n");
          return;
        }
        this.reconnectResponses.set(marker, response);
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.reconnectResponses.delete(marker);
        });
        return;
      }
      if (request.url?.startsWith("/network-metrics-hold/")) {
        const marker = request.url.slice("/network-metrics-hold/".length);
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks),
          reply = Buffer.from("响应😀");
        const count = (this.metricRequests.get(marker)?.count ?? 0) + 1;
        this.metricRequests.set(marker, {
          count,
          requestBytes: body.byteLength,
          responseBytes: reply.byteLength,
        });
        this.metricResponses.set(marker, response);
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.metricResponses.delete(marker);
        });
        response.writeHead(201, {
          "content-type": "text/plain; charset=utf-8",
          "content-length": reply.byteLength,
        });
        response.flushHeaders();
        response.write(Buffer.from("响"));
        return;
      }
      if (request.url?.startsWith("/network-barrier-hold/")) {
        const marker = request.url.slice("/network-barrier-hold/".length);
        this.barrierRequests.set(marker, (this.barrierRequests.get(marker) ?? 0) + 1);
        this.barrierResponses.set(marker, response);
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.barrierResponses.delete(marker);
        });
        return;
      }
      if (request.url === "/network-malformed") {
        response.setHeader("content-type", "application/json");
        response.end('{"api_key":"fixture-incomplete-secret","items":[1');
        return;
      }
      if (request.url === "/network-open") {
        response.setHeader("content-type", "text/plain");
        this.pending.add(response);
        response.once("close", () => this.pending.delete(response));
        response.write("kept-open network fixture");
        return;
      }
      if (request.url === "/network-events") {
        response.setHeader("content-type", "text/event-stream");
        this.pending.add(response);
        response.once("close", () => this.pending.delete(response));
        response.write('data: {"result":"network-sse-message","token":"fixture-sse-secret"}\n\n');
        return;
      }
      if (request.url === "/network-start.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(`
          window.networkFixture = { earlyDone: false, fetchReturned: false, socketDone: false, sseDone: false, timeoutDone: false };
          const fetchStart = fetch('/network-data?token=fixture-query-secret', { method: 'POST', headers: { authorization: 'Bearer fixture-header-secret' }, body: JSON.stringify({ password: 'fixture-body-secret' }) }).then(response => response.text());
          const xhr = new XMLHttpRequest(); XMLHttpRequest.prototype.open.call(xhr, 'POST', '/network-data?stage=xhr', true); XMLHttpRequest.prototype.setRequestHeader.call(xhr, 'x-trace-id', 'network-xhr-trace'); XMLHttpRequest.prototype.send.call(xhr, 'fixture-xhr-body');
          const timed = new XMLHttpRequest(); timed.open('GET', '/network-open'); timed.timeout = 100; timed.ontimeout = () => { window.networkFixture.timeoutDone = true; }; timed.send();
          fetch('/network-malformed').then(response => response.text());
          const socket = new WebSocket(location.origin.replace('http', 'ws') + '/network-socket');
          socket.onopen = () => socket.send('network-ws-out'); socket.onmessage = () => { window.networkFixture.socketDone = true; socket.close(); };
          const events = new EventSource('/network-events'); events.onmessage = () => { window.networkFixture.sseDone = true; events.close(); };
          fetchStart.then(() => { window.networkFixture.earlyDone = true; });
          document.addEventListener('DOMContentLoaded', () => document.querySelector('#network-trigger').addEventListener('click', () => {
            const article = document.createElement('article'); article.textContent = 'network-dom-result'; document.body.append(article);
            fetch('/network-open').then(response => { window.networkFixture.fetchReturned = true; return response.body.cancel(); });
          }));
        `);
        return;
      }
      if (request.url === "/network-early") {
        response.setHeader(
          "content-security-policy",
          "default-src 'self'; script-src 'self'; connect-src 'self'",
        );
        response.end(
          html(
            "Early network fixture",
            '<script src="/network-start.js"></script><button id="network-trigger">Trigger network and DOM</button>',
          ),
        );
        return;
      }
      if (request.url?.startsWith("/remote/assist/api/")) {
        const authorization = request.headers.authorization;
        if (authorization !== "Bearer e2e-server-token") {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ ok: false, error: "unauthorized" }));
          return;
        }
        const route = request.url.slice("/remote/assist/api".length);
        if (request.method === "GET" && route === "/health") {
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              ok: true,
              name: "web-assist-e2e-server",
              version: "0.5.0",
              capabilities: ["fetch", "fetch_batch", "fs", "config", "tts", "archive_v5"],
              root: "/tmp/web-assist-e2e",
            }),
          );
          return;
        }
        if (request.method === "GET" && route === "/tools") {
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              ok: true,
              tools: [
                {
                  type: "function",
                  function: {
                    name: "server_info",
                    description: "Server info",
                    parameters: { type: "object", properties: {}, required: [] },
                  },
                },
                {
                  type: "function",
                  function: {
                    name: "server_fetch",
                    description: "Server fetch",
                    parameters: { type: "object", properties: {}, required: ["url"] },
                  },
                },
                {
                  type: "function",
                  function: {
                    name: "server_fetch_batch",
                    description: "Server batch fetch",
                    parameters: { type: "object", properties: {}, required: ["urls"] },
                  },
                },
                {
                  type: "function",
                  function: {
                    name: "server_fs_read",
                    description: "Server file read",
                    parameters: { type: "object", properties: {}, required: ["path"] },
                  },
                },
                {
                  type: "function",
                  function: {
                    name: "server_fs_write",
                    description: "Server file write",
                    parameters: { type: "object", properties: {}, required: ["path", "content"] },
                  },
                },
                {
                  type: "function",
                  function: {
                    name: "tts",
                    description: "Server TTS",
                    parameters: { type: "object", properties: {}, required: ["text"] },
                  },
                },
              ],
            }),
          );
          return;
        }
        const archiveUrl = new URL(route, "http://web-assist-fixture");
        if (archiveUrl.pathname === "/storage/files" && request.method === "GET") {
          const path = archiveUrl.searchParams.get("path") ?? "";
          const recursive = archiveUrl.searchParams.get("recursive") === "true";
          const entries = [...this.storageFiles.entries()]
            .filter(
              ([entryPath]) => !path || entryPath === path || entryPath.startsWith(`${path}/`),
            )
            .filter(
              ([entryPath]) =>
                recursive || !entryPath.slice(path ? path.length + 1 : 0).includes("/"),
            )
            .map(([entryPath, file]) => ({
              type: "file" as const,
              path: entryPath,
              contentType: file.contentType,
              bytes: new TextEncoder().encode(file.content).byteLength,
              updatedAt: file.updatedAt,
            }));
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ ok: true, entries, truncated: false }));
          return;
        }
        if (archiveUrl.pathname === "/storage/file" && request.method === "GET") {
          const path = archiveUrl.searchParams.get("path") ?? "";
          const file = this.storageFiles.get(path);
          if (file === undefined) {
            response.writeHead(404, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, error: "not found" }));
            return;
          }
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ ok: true, file: { path, ...file, etag: "fixture" } }));
          return;
        }
        if (archiveUrl.pathname === "/storage/file" && request.method === "PUT") {
          const body = (await readJson(request)) as {
            content?: unknown;
            contentType?: unknown;
            path?: unknown;
          };
          if (
            typeof body.path !== "string" ||
            typeof body.content !== "string" ||
            (body.contentType !== "text/plain" && body.contentType !== "application/json")
          ) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, error: "invalid file" }));
            return;
          }
          const file = {
            content: body.content,
            contentType: body.contentType,
            updatedAt: Date.now(),
          } as const;
          this.storageFiles.set(body.path, file);
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ ok: true, path: body.path, etag: "fixture" }));
          return;
        }
        if (archiveUrl.pathname === "/storage/file" && request.method === "DELETE") {
          const body = (await readJson(request)) as { path?: unknown };
          if (typeof body.path !== "string") {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, error: "invalid path" }));
            return;
          }
          this.storageFiles.delete(body.path);
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ ok: true, deleted: true, path: body.path }));
          return;
        }
        if (archiveUrl.pathname === "/backups/chunks/check" && request.method === "POST") {
          const body = (await readJson(request)) as { hashes?: unknown };
          const hashes = Array.isArray(body.hashes)
            ? body.hashes.filter((hash): hash is string => typeof hash === "string")
            : [];
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              ok: true,
              missing: hashes.filter((hash) => !this.archiveChunks.has(hash)),
            }),
          );
          return;
        }
        const chunkMatch = /^\/backups\/chunks\/([a-f0-9]{64})$/u.exec(archiveUrl.pathname);
        if (chunkMatch) {
          const hash = chunkMatch[1];
          if (hash === undefined) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, error: "invalid chunk hash" }));
            return;
          }
          if (request.method === "POST") {
            const body = (await readJson(request)) as { data?: unknown };
            if (typeof body.data !== "string") {
              response.writeHead(400, { "content-type": "application/json" });
              response.end(JSON.stringify({ ok: false, error: "invalid data" }));
              return;
            }
            this.archiveChunks.set(hash, body.data);
            response.setHeader("content-type", "application/json");
            response.end(
              JSON.stringify({
                ok: true,
                hash,
                bytes: new TextEncoder().encode(body.data).byteLength,
              }),
            );
            return;
          }
          if (request.method === "GET") {
            const data = this.archiveChunks.get(hash);
            if (data === undefined) {
              response.writeHead(404, { "content-type": "application/json" });
              response.end(JSON.stringify({ ok: false, error: "missing" }));
              return;
            }
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ ok: true, data }));
            return;
          }
        }
        if (archiveUrl.pathname === "/backups/snapshots" && request.method === "POST") {
          const body = (await readJson(request)) as { manifest?: { id?: string } };
          const id = body.manifest?.id;
          if (typeof id !== "string") {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, error: "invalid manifest" }));
            return;
          }
          this.archiveSnapshots.set(id, body.manifest);
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ ok: true, id }));
          return;
        }
        const snapshotMatch = /^\/backups\/snapshots\/(snapshot_[a-f0-9]{32})$/u.exec(
          archiveUrl.pathname,
        );
        if (snapshotMatch && request.method === "GET") {
          const snapshotId = snapshotMatch[1];
          if (snapshotId === undefined) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, error: "invalid snapshot id" }));
            return;
          }
          const manifest = this.archiveSnapshots.get(snapshotId);
          if (manifest === undefined) {
            response.writeHead(404, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, error: "missing" }));
            return;
          }
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ ok: true, manifest }));
          return;
        }
        if (archiveUrl.pathname === "/backups/snapshots" && request.method === "GET") {
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              ok: true,
              snapshots: [...this.archiveSnapshots.values()],
              nextCursor: null,
            }),
          );
          return;
        }
        if (request.method === "POST" && route === "/config/dump") {
          const body = (await readJson(request)) as { payload?: Record<string, unknown> };
          this.serverConfig = body.payload;
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ ok: true, saved: true }));
          return;
        }
        if (request.method === "POST" && route === "/config/load") {
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify(
              this.serverConfig === undefined
                ? { ok: true, found: false }
                : { ok: true, found: true, payload: this.serverConfig },
            ),
          );
          return;
        }
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: false, error: "not found" }));
        return;
      }
      if (request.url === "/sandbox-blocked") {
        response.setHeader("content-security-policy", "script-src 'none'");
        response.end(
          html("Blocked Sandbox Fixture", "<main><h1>Blocked Sandbox Fixture</h1></main>"),
        );
        return;
      }
      if (request.url === "/basic") {
        response.end(
          html(
            "E2E Basic",
            `<main><h1>Web Assist E2E</h1><button id="primary-button">Primary action</button><input aria-label="E2E input"><iframe src="${this.secondaryUrl}/frame"></iframe></main>`,
          ),
        );
        return;
      }
      if (request.url === "/reading-aid-cancel") {
        response.end(html("Reading Aid Cancel E2E", "<main><h1>CANCEL_READING_AID</h1></main>"));
        return;
      }
      if (request.url === "/annotation-retry") {
        response.end(
          html(
            "Annotation Retry E2E",
            "<main><article><p>RETRY_PASSAGE_ONE</p><p>RETRY_FAIL_SECOND</p><p>RETRY_PASSAGE_THREE</p></article></main>",
          ),
        );
        return;
      }
      if (request.url === "/bootstrap-service-worker.js") {
        response.setHeader("content-type", "text/javascript; charset=utf-8");
        response.end(
          'self.addEventListener("install", event => event.waitUntil(self.skipWaiting())); self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));',
        );
        return;
      }
      if (request.url === "/trusted-types") {
        response.setHeader(
          "content-security-policy",
          "require-trusted-types-for 'script'; trusted-types default",
        );
        response.end(
          html(
            "Trusted Types Fixture",
            '<main><h1>Trusted Types Fixture</h1><div id="trusted-types-sink"></div><script>window.__trustedTypesEnforced = false; try { document.querySelector("#trusted-types-sink").innerHTML = "<span>blocked</span>"; } catch (error) { window.__trustedTypesEnforced = error instanceof TypeError; }</script></main>',
          ),
        );
        return;
      }
      if (request.url === "/coordinate") {
        response.end(
          html(
            "Coordinate Fixture",
            '<button id="coordinate-target" style="position:fixed;left:300px;top:220px;width:100px;height:60px" onclick="document.body.dataset.coordinateClick=event.clientX+\',\'+event.clientY+\',\'+event.ctrlKey">Coordinate action</button>',
          ),
        );
        return;
      }
      if (request.url === "/wide") {
        response.end(
          html(
            "Wide Screenshot Fixture",
            '<main style="width:3000px;height:1400px;background:#fff"><h1 style="color:#0f766e">Wide screenshot</h1></main>',
          ),
        );
        return;
      }
      if (request.url === "/pixel.png") {
        response.setHeader("content-type", "image/png");
        response.end(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          ),
        );
        return;
      }
      if (request.url === "/page-source.css") {
        response.setHeader("content-type", "text/css; charset=utf-8");
        response.end(
          ":root { --page-source-accent: rgb(15, 118, 110); } #page-source-target { color: var(--page-source-accent); }",
        );
        return;
      }
      if (request.url === "/page-source.js.map") {
        response.setHeader("content-type", "application/json; charset=utf-8");
        response.end(
          JSON.stringify({
            version: 3,
            sourceRoot: "/src",
            sources: ["page-source.ts"],
            sourcesContent: [null],
            names: [],
            mappings: "AAAA",
          }),
        );
        return;
      }
      if (request.url === "/src/page-source.ts") {
        response.setHeader("content-type", "text/plain; charset=utf-8");
        response.end('window.RESTORED_SOURCE_MAP_FIXTURE = "original source";');
        return;
      }
      if (request.url === "/page-source.js") {
        response.setHeader("content-type", "text/javascript; charset=utf-8");
        response.end(
          'window.PAGE_SOURCE_FIXTURE = "indexed JavaScript source";window.RESTORED_SOURCE_MAP_FIXTURE = "generated source";/*# sourceMappingURL=/page-source.js.map */',
        );
        return;
      }
      if (request.url === "/page-source") {
        response.end(
          '<!doctype html><html><head><meta charset="utf-8"><title>Page Source Fixture</title><link rel="stylesheet" href="/page-source.css"><script src="/page-source.js"></script></head><body><main><h1>Page Source Fixture</h1><button id="page-source-target">Overlay target</button></main></body></html>',
        );
        return;
      }
      if (request.url === "/tall") {
        response.end(
          html(
            "E2E Tall",
            '<main style="height:2600px;background:linear-gradient(#fff,#789)"><h1>Full page capture</h1></main>',
          ),
        );
        return;
      }
      if (request.url === "/trusted-input") {
        response.end(
          html(
            "Trusted Input Fixture",
            `<main><h1>Trusted Input Fixture</h1><button id="trusted-button">Trusted button</button><input id="trusted-input" aria-label="Trusted input"><script>window.__webAssistTrustedEvents=[];const record=e=>window.__webAssistTrustedEvents.push({type:e.type,isTrusted:e.isTrusted,key:e.key||"",value:e.target&&"value" in e.target?e.target.value:""});for(const type of ["click","input","keydown","keyup"])document.addEventListener(type,record,true);</script></main>`,
          ),
        );
        return;
      }
      if (request.url === "/trusted-navigate") {
        response.end(
          html(
            "Trusted Navigation Fixture",
            `<main><button id="trusted-navigation" onclick='location.href=${JSON.stringify(`${this.secondaryUrl}/next`)}'>Navigate with trusted input</button></main>`,
          ),
        );
        return;
      }
      if (request.url === "/trusted-overlay") {
        response.end(
          html(
            "Trusted Overlay Fixture",
            `<main><button id="covered-button" onclick="document.body.dataset.covered='button'">Covered button</button><div id="input-overlay" style="position:fixed;left:0;top:0;width:100%;height:100%;z-index:100;background:transparent" onclick="document.body.dataset.covered='overlay'"></div></main>`,
          ),
        );
        return;
      }
      if (request.url === "/oracle-stream") {
        response.writeHead(200, {
          "content-type": "text/plain",
          "access-control-allow-origin": "*",
        });
        this.pending.add(response);
        response.write("first");
        const timer = setTimeout(() => response.end("second"), 100);
        response.once("close", () => {
          clearTimeout(timer);
          this.pending.delete(response);
        });
        return;
      }
      if (request.url === "/sandbox-ping") {
        this.sandboxPingRequests += 1;
        response.end("unexpected sandbox network access");
        return;
      }
      if (request.url === "/v1/models" && request.method === "GET") {
        response.writeHead(200, {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        });
        response.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "gpt-5" },
              { id: "claude-sonnet-4" },
              { id: "gemini-2.5-pro" },
              { id: "deepseek-reasoner" },
              { id: "o3-mini" },
            ],
          }),
        );
        return;
      }
      const nativeProvider =
        request.url === "/v1/messages"
          ? "anthropic"
          : request.url?.startsWith("/v1/models/")
            ? "gemini"
            : undefined;
      if (nativeProvider && request.method === "POST") {
        const payload = (await readJson(request)) as {
          messages?: ProviderMessage[];
          contents?: Array<{ role?: string; parts?: Array<{ text?: string }> }>;
        };
        const prompt =
          nativeProvider === "anthropic"
            ? latestTaskPrompt(payload.messages ?? [])
            : latestTaskPrompt(
                (payload.contents ?? []).map((content) => ({
                  role: content.role === "model" ? "assistant" : "user",
                  content: content.parts?.map((part) => part.text ?? "").join("") ?? "",
                })),
              );
        this.requests.set(prompt, (this.requests.get(prompt) ?? 0) + 1);
        this.taskPrompts.push(prompt);
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "access-control-allow-origin": "*",
        });
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.earlyStreamCloses += 1;
          this.streamCloses.set(prompt, (this.streamCloses.get(prompt) ?? 0) + 1);
        });
        if (nativeProvider === "anthropic") {
          response.write(
            jsonChunk({ type: "message_start", message: { usage: { input_tokens: 2 } } }),
          );
          response.write(
            jsonChunk({
              type: "content_block_delta",
              index: 0,
              delta: {
                type: "text_delta",
                text: prompt === "STREAM_ANTHROPIC_STOP" ? "原生流正常结束" : "原生流失败前正文",
              },
            }),
          );
          response.write(
            jsonChunk({
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 4 },
            }),
          );
          response.write(
            jsonChunk(
              prompt === "STREAM_ANTHROPIC_STOP"
                ? { type: "message_stop" }
                : {
                    type: "error",
                    error: { type: "overloaded_error", message: "native provider unavailable" },
                  },
            ),
          );
        } else {
          response.write(
            jsonChunk({ candidates: [{ content: { parts: [{ text: "原生流失败前正文" }] } }] }),
          );
          response.write(
            jsonChunk({
              error: {
                code: 429,
                status: "RESOURCE_EXHAUSTED",
                message: "native provider rate limit",
              },
            }),
          );
        }
        // Leave the actual HTTP body open; provider completion/error must cancel it.
        return;
      }
      if (request.url !== "/v1/chat/completions" || request.method !== "POST") {
        response.statusCode = 404;
        response.end("not found");
        return;
      }
      const parsed = (await readJson(request)) as ProviderRequest;
      this.modelRequestBodies.push({ path: request.url ?? "", body: structuredClone(parsed) });
      const messages = parsed.messages ?? [];
      this.requestBudgets.push({
        prompt: latestTaskPrompt(messages),
        ...(parsed.max_completion_tokens === undefined
          ? {}
          : { maxOutputTokens: parsed.max_completion_tokens }),
      });
      const prompt = latestTaskPrompt(messages);
      this.taskPrompts.push(prompt);
      if (prompt === "FORK_FILE_READ") {
        this.capturedFileSystemResults.push(
          ...messages
            .filter((message) => message.role === "tool" && typeof message.content === "string")
            .map((message) => message.content as string),
        );
      }
      if (prompt === "DOM_SNAPSHOT_STATE") {
        for (const message of messages) {
          if (message.role !== "tool") continue;
          const snapshot = snapshotEnvelope(message.content);
          if (snapshot) this.capturedPageSnapshots.push(snapshot);
        }
      }
      const count = (this.requests.get(prompt) ?? 0) + 1;
      this.requests.set(prompt, count);
      if (
        prompt === "AUTO_CONTEXT_RECOVER" ||
        prompt === "AUTO_CONTEXT_FAIL" ||
        prompt === "AUTO_CONTEXT_WORKER"
      ) {
        const summarized = JSON.stringify(messages).includes("conversation-summary");
        this.contextRecoveryRequests.push({
          prompt,
          summarized,
          contentChars: JSON.stringify(messages).length,
        });
        if (!summarized) {
          response.writeHead(400, {
            "content-type": "application/json",
            "access-control-allow-origin": "*",
          });
          response.end(JSON.stringify({ error: { message: "Prompt exceeds max length" } }));
          return;
        }
      }
      if (prompt === "OUTPUT_LEGACY_PARAMETER") {
        const outputLimit = parsed.max_completion_tokens ?? parsed.max_tokens;
        this.outputParameterAttempts.push({
          prompt,
          parameter:
            parsed.max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens",
          ...(outputLimit === undefined ? {} : { value: outputLimit }),
          session: String(request.headers["x-session-id"] ?? ""),
        });
        if (parsed.max_completion_tokens !== undefined) {
          response.writeHead(400, {
            "content-type": "application/json",
            "access-control-allow-origin": "*",
          });
          response.end(
            JSON.stringify({
              error: {
                message: "Unsupported parameter: max_completion_tokens. Use max_tokens instead.",
              },
            }),
          );
          return;
        }
      }
      if (prompt === "HTTP_ERROR_KEEP_OPEN") {
        response.writeHead(401, {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        });
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.streamCloses.set(prompt, (this.streamCloses.get(prompt) ?? 0) + 1);
        });
        response.write(
          JSON.stringify({
            code: "fixture_http_rejected",
            message: `fixture HTTP error: ${String(request.headers["x-fixture-secret"] ?? "")}`,
            padding: "x".repeat(4096),
          }),
        );
        // The capped error reader must settle and cancel this unfinished HTTP response.
        return;
      }
      if (prompt.includes("RETRY_FAIL_SECOND")) {
        response.writeHead(400, {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        });
        response.end(JSON.stringify({ error: { message: "deterministic provider failure" } }));
        return;
      }
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "access-control-allow-origin": "*",
      });
      if (prompt.includes("CANCEL_READING_AID")) {
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.streamCloses.set(
            "CANCEL_READING_AID",
            (this.streamCloses.get("CANCEL_READING_AID") ?? 0) + 1,
          );
        });
        response.write(
          jsonChunk({ choices: [{ delta: { content: '{"kind":"explanation","explanation":"' } }] }),
        );
        // Hold the reading-aid request open until the UI cancels its runtime stream.
        return;
      }
      if (prompt === "OUTPUT_LEGACY_PARAMETER") {
        sendText(response, "旧协议输出预算已保留");
        return;
      }
      if (prompt === "CONTEXT_AFTER_TOOL_FRAGMENT") {
        response.write(
          jsonChunk({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "partial-call",
                      function: { name: "page_snapshot", arguments: "{" },
                    },
                  ],
                },
              },
            ],
          }),
        );
        response.end(
          jsonChunk({
            code: "context_length_exceeded",
            error: { message: "Prompt exceeds max length" },
          }),
        );
        return;
      }
      if (prompt === "STREAM_EOF_FINAL") {
        response.end(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "最终正文🙂已保留" }, finish_reason: "stop" }] })}`,
        );
        return;
      }
      if (prompt === "STREAM_TOOL_INTERRUPTED") {
        response.end(
          jsonChunk({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "interrupted-call",
                      function: { name: "page_snapshot", arguments: "{" },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          }),
        );
        return;
      }
      if (prompt === "STREAM_PADDED_DONE") {
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.earlyStreamCloses += 1;
        });
        response.write(": heartbeat\nretry: invalid\nx-proxy: metadata\n");
        response.write(
          jsonChunk({
            choices: [{ delta: { content: "带空白结束标记已处理" }, finish_reason: "stop" }],
          }),
        );
        response.write("data:   [DONE]  \n\n");
        return;
      }
      if (prompt === "STREAM_NATIVE_ERROR") {
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.earlyStreamCloses += 1;
        });
        response.write(
          jsonChunk({
            choices: [{ delta: { content: "连接失败前的正文已保留" }, finish_reason: null }],
          }),
        );
        response.write(
          jsonChunk({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "failed-snapshot",
                      type: "function",
                      function: { name: "page_snapshot", arguments: "{}" },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          }),
        );
        response.write(
          jsonChunk({ choices: [{ delta: {}, native_finish_reason: "network_error" }] }),
        );
        response.write("data: [DONE]\n\n");
        // A failed native terminal must cancel the live body without dispatching buffered tools.
        return;
      }
      if (prompt === "STREAM_DONE_KEEP_OPEN") {
        this.pending.add(response);
        response.once("close", () => {
          this.pending.delete(response);
          this.earlyStreamCloses += 1;
        });
        response.write(
          jsonChunk({
            choices: [{ delta: { content: "流结束文本已保留" }, finish_reason: "stop" }],
          }),
        );
        response.write("data: [DONE]\n\n");
        // Keep the actual HTTP body open; only consumer cancellation ends it.
        return;
      }
      if (this.holdNextSummary && String(messages[0]?.content).startsWith("你是对话摘要助手")) {
        this.holdNextSummary = false;
        this.heldSummaries++;
        this.pending.add(response);
        response.once("close", () => this.pending.delete(response));
        response.write(": summary waiting\n\n");
        return;
      }
      const planned = this.agentResponder?.({ prompt, messages });
      if (this.summaryDelayMs && String(messages[0]?.content).startsWith("你是对话摘要助手"))
        await new Promise((done) => setTimeout(done, this.summaryDelayMs));
      if (planned) {
        if ("hold" in planned) {
          this.pending.add(response);
          response.once("close", () => {
            this.pending.delete(response);
            this.streamCloses.set(prompt, (this.streamCloses.get(prompt) ?? 0) + 1);
          });
          response.write(
            planned.progress
              ? jsonChunk({
                  choices: [{ delta: { content: planned.progress }, finish_reason: null }],
                })
              : ": pointer fixture waiting\n\n",
          );
          if (planned.wait) {
            void planned.wait.then((content) => {
              if (response.destroyed || response.writableEnded) return;
              sendText(response, content);
            });
          }
          return;
        }
        if ("error" in planned)
          response.end(
            jsonChunk({ error: { message: planned.error, code: "invalid_tool_schema" } }),
          );
        else if ("content" in planned) sendText(response, planned.content);
        else {
          if (planned.progress) {
            response.write(
              jsonChunk({
                choices: [{ delta: { content: planned.progress }, finish_reason: null }],
              }),
            );
          }
          sendTool(response, `evaluation-${count}`, planned.name, planned.args);
        }
        return;
      }
      if (prompt === "MONITOR_PRICE") {
        if (!messages.some((message) => message.role === "tool"))
          sendTool(response, "monitor-price", "monitor", {
            action: "create",
            title: "价格提醒",
            selector: "#monitor-price",
            condition: { kind: "number", op: "lte", value: 90 },
            intervalMs: 5000,
            timeoutMs: 60000,
          });
        else sendText(response, "监控已登记，等待不占用Agent运行；命中后可在任务中查看。");
        return;
      }
      if (prompt === "MARKDOWN_WIDE_TABLE") {
        sendText(
          response,
          "| 一 | 二 | 三 | 四 | 五 | 六 | 七 | 八 | 九 | 十 |\n" +
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n" +
            "| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |",
        );
        return;
      }
      if (prompt === "MARKDOWN_TABLE") {
        sendText(
          response,
          "| 名称 | 内容 | 成本 |\n| :--- | :---: | ---: |\n| A\\|B | `x|y` | 12 |\n| wide | " +
            "verylongcell".repeat(25) +
            " | 24 |",
        );
        return;
      }
      const latestUserIndex = messages.findLastIndex(isPromptUserMessage);
      const hasToolResult =
        messages.findLastIndex((message) => message.role === "tool") > latestUserIndex;
      const toolResultCount = messages
        .slice(latestUserIndex + 1)
        .filter((message) => message.role === "tool").length;
      if (prompt === "DOM_SNAPSHOT_STATE" && toolResultCount === 0) {
        sendTool(response, "provider-dom-snapshot", "page_snapshot", {});
        return;
      }
      if (prompt === "DOM_SNAPSHOT_STATE" && toolResultCount === 1) {
        sendText(response, "快照语义已采集");
        return;
      }
      if (prompt === "FORK_FILE_CREATE" && toolResultCount === 0) {
        sendTool(response, "provider-fork-file-create", "file_system", {
          action: "write",
          path: "notes/fork.txt",
          content: "分支复制内容",
        });
        return;
      }
      if (prompt === "FORK_FILE_READ" && toolResultCount === 0) {
        sendTool(response, "provider-fork-file-read", "file_system", {
          action: "read",
          path: "notes/fork.txt",
        });
        return;
      }
      if (
        prompt === "NOTIFICATION_ACTIVE" ||
        prompt === "STOP_FREEZE_ACTIVE" ||
        (prompt === "RECOVER_WORKER" && count === 1)
      ) {
        this.pending.add(response);
        response.once("close", () => this.pending.delete(response));
        response.write(": waiting for extension restart\n\n");
        return;
      }
      if (prompt === "SANDBOX_HTML_VISUAL") {
        if (count === 1) {
          sendTool(response, "provider-create-html", "create_file", {
            filename: "sandbox-fixture.html",
            content: `<!doctype html><html><body style="margin:0;background:#fff"><main style="width:100%;height:100vh;background:#16a34a;color:#fff;font:700 32px sans-serif;display:grid;place-items:center">VISIBLE SANDBOX</main><script>fetch(${JSON.stringify(`${this.primaryUrl}/sandbox-ping`)}).catch(() => console.error("sandbox network blocked"))</script></body></html>`,
          });
          return;
        }
        if (count === 2) {
          sendTool(response, "provider-verify-html", "verify_html", {
            html: `<!doctype html><html><body style="margin:0;background:#fff"><main style="width:100%;height:100vh;background:#16a34a;color:#fff;font:700 32px sans-serif;display:grid;place-items:center">VISIBLE SANDBOX</main><script>fetch(${JSON.stringify(`${this.primaryUrl}/sandbox-ping`)}).catch(() => console.error("sandbox network blocked"));setTimeout(()=>{throw new Error("sandbox html runtime boom")},0);setTimeout(()=>{throw new Error("sandbox html delayed runtime boom")},600)</script></body></html>`,
            timeout: 2_000,
            visual: true,
          });
          return;
        }
        sendText(response, "HTML sandbox 验证完成");
        return;
      }
      if (prompt === "SANDBOX_JS_ERROR") {
        if (count === 1) {
          sendTool(response, "provider-create-js", "create_file", {
            filename: "sandbox-fixture.js",
            content: 'throw new Error("sandbox runtime boom")',
          });
          return;
        }
        if (count === 2) {
          sendTool(response, "provider-verify-js", "verify_js", {
            code: 'setTimeout(()=>{throw new Error("sandbox runtime boom")},0);setTimeout(()=>console.error("sandbox delayed console boom"),180)',
            timeout: 2_000,
          });
          return;
        }
        sendText(response, "JavaScript sandbox 捕获完成");
        return;
      }
      if (prompt === "TRUSTED_CLICK" || prompt === "TRUSTED_INPUT" || prompt === "TRUSTED_KEY") {
        if (toolResultCount === 0) {
          sendTool(response, `provider-${prompt.toLowerCase()}-snapshot`, "page_snapshot", {});
          return;
        }
        if (toolResultCount === 1) {
          if (prompt === "TRUSTED_CLICK") {
            sendTool(response, "provider-trusted-click", "click_element", { idx: 1 });
          } else if (prompt === "TRUSTED_INPUT") {
            sendTool(response, "provider-trusted-input", "input_text", {
              idx: 2,
              text: "trusted input",
            });
          } else {
            sendTool(response, "provider-trusted-key", "press_key", { idx: 2, key: "Enter" });
          }
          return;
        }
        sendText(response, "可信输入已完成");
        return;
      }
      if (prompt === "TRUSTED_NAVIGATION" || prompt === "TRUSTED_OVERLAY") {
        if (toolResultCount === 0) {
          sendTool(response, `provider-${prompt.toLowerCase()}-snapshot`, "page_snapshot", {});
          return;
        }
        if (toolResultCount === 1) {
          sendTool(response, `provider-${prompt.toLowerCase()}`, "click_element", { idx: 1 });
          return;
        }
        sendText(response, prompt === "TRUSTED_NAVIGATION" ? "可信导航已完成" : "遮挡目标已拒绝");
        return;
      }
      if (hasToolResult) {
        const finalText =
          prompt === "READ_TITLE"
            ? "标题为 E2E Basic"
            : prompt === "NAVIGATE_NEXT"
              ? "跨页面导航已完成"
              : prompt === "GO_BACK"
                ? "返回上一页已完成"
                : prompt === "OPEN_TAB"
                  ? "新标签页任务已完成"
                  : prompt === "OPEN_TAB_CHILD"
                    ? "新标签页子任务已完成"
                    : prompt === "ENHANCED_MAIN"
                      ? "增强脚本已完成"
                      : prompt === "CDP_SCREENSHOT"
                        ? "全页截图已保存"
                        : prompt === "CLICK_AT"
                          ? "坐标点击已完成"
                          : prompt === "PAGE_RUNTIME_TOOL"
                            ? "页面动态工具已完成"
                            : prompt === "PRIVILEGED_CUSTOM_FETCH"
                              ? "特权自定义工具已完成"
                              : prompt === "BROWSER_TAB_LIST"
                                ? "浏览器标签页已列出"
                                : prompt === "HOT_REPLACE_TOOL"
                                  ? "页面动态工具身份已重新校验"
                                  : prompt === "MOUSE_ACTIVITY" || prompt === "MOUSE_ACTIVITY_RESET"
                                    ? "鼠标活动已读取"
                                    : prompt === "TOOL_REATTACH"
                                      ? "工具重挂完成"
                                      : prompt === "FORK_FILE_CREATE"
                                        ? "分支文件已写入"
                                        : prompt === "FORK_FILE_READ"
                                          ? "分支文件读取完成"
                                          : "工具调用已完成";
        sendText(response, finalText);
        return;
      }
      const activateTab = /^BROWSER_TAB_ACTIVATE:(\d+)$/.exec(prompt);
      if (activateTab) {
        sendTool(response, "provider-browser-activate", "browser_tab_update", {
          action: "activate",
          tab_id: Number(activateTab[1]),
        });
        return;
      }
      switch (prompt) {
        case "STREAM_VISUAL":
          await sendStreamedText(response, "第一段", "第二段", 3_000);
          return;
        case "STREAM_REATTACH":
          await sendStreamedText(response, "第一段", "第二段");
          return;
        case "TOOL_REATTACH":
          sendTool(response, "provider-tool-reattach", "wait", { ms: 500 });
          return;
        case "READ_TITLE":
          sendTool(response, "provider-read-title", "page_snapshot", {});
          return;
        case "NAVIGATE_NEXT":
          sendTool(response, "provider-navigate", "navigate", {
            url: `${this.secondaryUrl}/next`,
          });
          return;
        case "GO_BACK":
          sendTool(response, "provider-go-back", "go_back", {});
          return;
        case "OPEN_TAB":
          sendTool(response, "provider-open-tab", "open_tab", {
            url: `${this.secondaryUrl}/next`,
            instruction: "OPEN_TAB_CHILD",
            wait: false,
          });
          return;
        case "OPEN_TAB_CHILD":
          sendTool(response, "provider-open-tab-child", "page_snapshot", {});
          return;
        case "ENHANCED_MAIN":
          sendTool(response, "provider-enhanced", "run_js", {
            world: "MAIN",
            code: 'document.body.dataset.enhancedByWebAssist = "true"',
            persistAcrossNavigation: false,
          });
          return;
        case "CDP_SCREENSHOT":
          sendTool(response, "provider-cdp", "take_screenshot", { area: "fullpage" });
          return;
        case "CONSOLE_LOG_CAPTURE":
          sendTool(response, "provider-console-capture", "console_logs", { limit: 20 });
          return;
        case "CONSOLE_LOG_CLEAR":
          sendTool(response, "provider-console-clear", "console_logs", { clear: true });
          return;
        case "CLICK_AT":
          sendTool(response, "provider-click-at", "click_at", {
            x: 350,
            y: 250,
            modifiers: [],
          });
          return;
        case "PAGE_RUNTIME_TOOL":
          sendTool(response, "provider-page-runtime", "site_runtime_marker", {
            value: "registered",
          });
          return;
        case "PRIVILEGED_CUSTOM_FETCH":
          sendTool(response, "provider-privileged-custom-fetch", "fetch_fixture", {
            url: `${this.secondaryUrl}/custom-tool-data`,
          });
          return;
        case "BROWSER_TAB_LIST":
          sendTool(response, "provider-browser-tabs", "browser_tabs_list", {});
          return;
        case "HOT_REPLACE_TOOL":
          sendTool(response, "provider-hot-replace", "site_runtime_marker", { value: "approved" });
          return;
        case "MOUSE_ACTIVITY":
          sendTool(response, "provider-mouse-activity", "get_mouse_activity", { limit: 40 });
          return;
        case "MOUSE_ACTIVITY_RESET":
          sendTool(response, "provider-mouse-activity-reset", "get_mouse_activity", { limit: 40 });
          return;
        case "MARKDOWN_IMAGES":
          sendText(
            response,
            `![远程图](${this.primaryUrl}/pixel.png)\n\n![内联图](data:image/png;base64,iVBORw0KGgo=)\n\n![危险图](data:text/html;base64,PHNjcmlwdD4=)`,
          );
          return;
        default:
          sendText(
            response,
            prompt.startsWith("请将外语选区翻译成") ||
              prompt.startsWith("请将选区内容翻译成") ||
              prompt.startsWith("把以下网页选中文本翻译为")
              ? "译文：网页助手端到端"
              : prompt.startsWith("基于网页选中文本回答问题")
                ? "这是选区回答"
                : prompt === "RECOVER_WORKER"
                  ? "后台恢复完成"
                  : prompt === "TTS_BROWSER"
                    ? `浏览器语音回退测试。${"正在验证浏览器语音合成。".repeat(6)}`
                    : "E2E fixture ready",
          );
      }
    });
    this.networkSockets = new WebSocketServer({ noServer: true });
    this.primary.on("upgrade", (request, socket, head) => {
      if (!request.url?.startsWith("/network-socket") || !this.networkSockets) {
        socket.destroy();
        return;
      }
      this.networkSockets.handleUpgrade(request, socket, head, (client) => {
        client.on("message", (data) => {
          this.observedSocketSends.push({
            marker: new URL(request.url ?? "", "http://fixture.test").searchParams.get("marker"),
            body: data.toString(),
          });
          client.send('{"result":"network-ws-in","token":"fixture-ws-secret"}');
        });
      });
    });
    const primaryPort = await listen(this.primary);
    this.primaryUrl = `http://127.0.0.1:${primaryPort}`;
  }

  requestCount(prompt: string): number {
    return this.requests.get(prompt) ?? 0;
  }

  metricsHeld(marker: string): boolean {
    return this.metricResponses.has(marker);
  }
  releaseMetrics(marker: string): void {
    const response = this.metricResponses.get(marker);
    if (!response) throw Error("Held metrics response unavailable");
    response.end(Buffer.from("应😀"));
  }

  releaseBarrier(marker: string): void {
    const response = this.barrierResponses.get(marker);
    if (!response) throw new Error("Held network fixture response is unavailable");
    response.setHeader("content-type", "text/plain");
    response.end(`barrier-response-${marker}`);
  }

  async stop(): Promise<void> {
    for (const socket of this.networkSockets?.clients ?? []) socket.terminate();
    this.networkSockets?.close();
    for (const response of this.pending) response.destroy();
    this.pending.clear();
    await Promise.all(
      [this.primary, this.secondary].map(
        (server) =>
          new Promise<void>((resolve) => {
            if (!server) return resolve();
            server.close(() => resolve());
            server.closeAllConnections?.();
          }),
      ),
    );
  }
}
