import { canonicalSha256Digest, type ServerSettings } from "@duoflow/contracts";
import { z } from "zod";

import {
  isSupportedServerToolName,
  SERVER_TOOL_METADATA_BY_NAME,
  ServerCapabilityError,
  type ServerConnection,
  ServerHealthSchema,
  ServerHttpError,
  type ServerToolDiagnostic,
  type ServerToolEnvelope,
  ServerToolEnvelopeSchema,
  type ServerToolNegotiation,
  ServerToolRuntimeMetadataSchema,
  safeServerToolName,
  serverApiUrl,
  serverSettingsIdentity,
} from "./types";

export interface ServerFetchResponse {
  ok: boolean;
  status: number;
  headers: Headers;
  body?: { cancel(): Promise<void> } | null;
  arrayBuffer(): Promise<ArrayBuffer>;
  json(): Promise<unknown>;
}

export type ServerFetcher = (input: string, init?: RequestInit) => Promise<ServerFetchResponse>;

function utf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function serverRequestHeaders(settings: ServerSettings, extra: HeadersInit = {}): Headers {
  const headers = new Headers(extra);
  if (settings.authMode === "token" && settings.token) {
    headers.set("authorization", `Bearer ${settings.token}`);
  } else if (settings.authMode === "basic" && (settings.username || settings.password)) {
    headers.set(
      "authorization",
      `Basic ${utf8Base64(`${settings.username}:${settings.password}`)}`,
    );
  }
  return headers;
}

export interface ServerClientOptions {
  fetch?: ServerFetcher;
  timeoutMs?: number;
  isCurrentSettings?: (settings: ServerSettings) => boolean | Promise<boolean>;
}

export interface ServerRequestOptions {
  timeoutMs?: number;
  /** Optional request-body compression (e.g. "gzip" for large trajectory uploads). */
  compress?: "gzip";
}

export const MIN_GZIP_REQUEST_BYTES = 4096;

export async function compressUtf8Gzip(text: string): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function") return null;
  try {
    const stream = new CompressionStream("gzip");
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const encoded = new TextEncoder().encode(text);
    const writePromise = writer.write(encoded).then(() => writer.close());
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch {
    return null;
  }
}

export const SERVER_TTS_TIMEOUT_MS = 15_000;

const ServerToolsPayloadSchema = z
  .object({
    ok: z.literal(true),
    version: z.string().optional(),
    tools: z.array(z.unknown()).max(64),
  })
  .passthrough();

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function rawToolName(value: unknown): string | undefined {
  return safeServerToolName(objectValue(objectValue(value)?.function)?.name);
}

function hasUnsupportedMetadata(value: unknown): boolean {
  const metadata = objectValue(objectValue(value)?.xDuoFlow);
  if (metadata === undefined) return false;
  return !ServerToolRuntimeMetadataSchema.safeParse(metadata).success;
}

function matchesMetadata(
  name: keyof typeof SERVER_TOOL_METADATA_BY_NAME,
  metadata: ServerToolEnvelope["xDuoFlow"],
): boolean {
  const expected = SERVER_TOOL_METADATA_BY_NAME[name];
  return (
    expected.risk === metadata.risk &&
    expected.outputTrust === metadata.outputTrust &&
    expected.timeoutMs === metadata.timeoutMs
  );
}

function diagnostic(code: ServerToolDiagnostic["code"], toolName?: string): ServerToolDiagnostic {
  const safeName = safeServerToolName(toolName);
  return { code, ...(safeName === undefined ? {} : { toolName: safeName }) };
}

export function negotiateServerToolResponse(value: unknown): ServerToolNegotiation {
  const parsed = ServerToolsPayloadSchema.safeParse(value);
  if (!parsed.success) return { tools: [], diagnostics: [diagnostic("invalid_response")] };

  const tools: ServerToolEnvelope[] = [];
  const diagnostics: ServerToolDiagnostic[] = [];
  const accepted = new Set<string>();
  for (const rawTool of parsed.data.tools) {
    const name = rawToolName(rawTool);
    const parsedTool = ServerToolEnvelopeSchema.safeParse(rawTool);
    if (!parsedTool.success) {
      diagnostics.push(
        diagnostic(hasUnsupportedMetadata(rawTool) ? "unsupported_metadata" : "invalid_tool", name),
      );
      continue;
    }
    if (!isSupportedServerToolName(parsedTool.data.function.name)) {
      diagnostics.push(diagnostic("unsupported_tool", parsedTool.data.function.name));
      continue;
    }
    if (!matchesMetadata(parsedTool.data.function.name, parsedTool.data.xDuoFlow)) {
      diagnostics.push(diagnostic("metadata_mismatch", parsedTool.data.function.name));
      continue;
    }
    if (accepted.has(parsedTool.data.function.name)) {
      diagnostics.push(diagnostic("duplicate_tool", parsedTool.data.function.name));
      continue;
    }
    accepted.add(parsedTool.data.function.name);
    tools.push(parsedTool.data);
  }
  return { tools, diagnostics };
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export class ServerClient {
  private readonly fetcher: ServerFetcher;
  private readonly timeoutMs: number;
  private readonly isCurrentSettings: ServerClientOptions["isCurrentSettings"];
  private generation = 0;
  private requestedIdentity: string | undefined;

  constructor(options: ServerClientOptions = {}) {
    this.fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.isCurrentSettings = options.isCurrentSettings;
  }

  async probe(settings: ServerSettings, signal?: AbortSignal): Promise<ServerConnection> {
    signal?.throwIfAborted();
    const identity = serverSettingsIdentity(settings);
    this.requestedIdentity = identity;
    const identityDigest = await canonicalSha256Digest(identity);
    signal?.throwIfAborted();
    if (this.requestedIdentity !== identity) throw new Error("Server connection changed; retry");
    // Keep the connection generation stable for unchanged credentials across
    // repeated probes and Worker restarts, while a changed Server invalidates
    // responses already in flight.
    const generation = Number.parseInt(identityDigest.slice(0, 13), 16) + 1;
    this.generation = generation;
    const health = await this.health(settings, signal);
    let negotiation: ServerToolNegotiation;
    try {
      negotiation = await this.negotiateTools(settings, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if ((error instanceof ServerHttpError && error.status === 401) || isAbortError(error)) {
        throw error;
      }
      negotiation = { tools: [], diagnostics: [diagnostic("request_failed")] };
    }
    signal?.throwIfAborted();
    if (generation !== this.generation || this.requestedIdentity !== identity) {
      throw new Error("Server connection changed; retry");
    }
    return {
      settings,
      health,
      tools: negotiation.tools,
      toolDiagnostics: negotiation.diagnostics,
      generation,
    };
  }

  async health(settings: ServerSettings, signal?: AbortSignal) {
    return this.request(
      settings,
      "/health",
      { method: "GET" },
      async (response) => ServerHealthSchema.parse(await response.json()),
      signal,
    );
  }

  async negotiateTools(
    settings: ServerSettings,
    signal?: AbortSignal,
  ): Promise<ServerToolNegotiation> {
    return this.request(
      settings,
      "/tools",
      { method: "GET" },
      async (response) => negotiateServerToolResponse(await response.json()),
      signal,
    );
  }

  async tools(settings: ServerSettings, signal?: AbortSignal): Promise<ServerToolEnvelope[]> {
    return (await this.negotiateTools(settings, signal)).tools;
  }

  async json(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
    options: ServerRequestOptions = {},
  ): Promise<unknown> {
    const serialized = JSON.stringify(body);
    let requestBody: BodyInit = serialized;
    const extraHeaders: Record<string, string> = { "content-type": "application/json" };
    if (options.compress === "gzip" && serialized.length >= MIN_GZIP_REQUEST_BYTES) {
      const compressed = await compressUtf8Gzip(serialized);
      const rawBytes = new TextEncoder().encode(serialized).byteLength;
      if (compressed && compressed.byteLength < rawBytes) {
        requestBody = compressed as unknown as BodyInit;
        extraHeaders["content-encoding"] = "gzip";
      }
    }
    return this.request(
      settings,
      endpoint,
      {
        method: "POST",
        headers: serverRequestHeaders(settings, extraHeaders),
        body: requestBody,
      },
      (response) => response.json(),
      signal,
      options,
    );
  }

  async getJson(
    settings: ServerSettings,
    endpoint: string,
    signal?: AbortSignal,
    options: ServerRequestOptions = {},
  ): Promise<unknown> {
    return this.request(
      settings,
      endpoint,
      { method: "GET" },
      (response) => response.json(),
      signal,
      options,
    );
  }

  async requestJson(
    settings: ServerSettings,
    endpoint: string,
    method: "GET" | "PUT" | "DELETE",
    body?: unknown,
    signal?: AbortSignal,
    options: ServerRequestOptions = {},
  ): Promise<unknown> {
    return this.request(
      settings,
      endpoint,
      {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: serverRequestHeaders(settings, { "content-type": "application/json" }),
              body: JSON.stringify(body),
            }),
      },
      (response) => response.json(),
      signal,
      options,
    );
  }

  async binary(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
    options: ServerRequestOptions = {},
  ): Promise<ArrayBuffer> {
    return this.request(
      settings,
      endpoint,
      {
        method: "POST",
        headers: serverRequestHeaders(settings, { "content-type": "application/json" }),
        body: JSON.stringify(body),
      },
      (response) => response.arrayBuffer(),
      signal,
      options,
    );
  }

  private async request<T>(
    settings: ServerSettings,
    endpoint: string,
    init: RequestInit,
    consume: (response: ServerFetchResponse) => Promise<T>,
    signal?: AbortSignal,
    options: ServerRequestOptions = {},
  ): Promise<T> {
    signal?.throwIfAborted();
    if (!settings.url.trim()) throw new Error("Server 地址未配置");
    if (this.isCurrentSettings) {
      await this.assertCurrentSettings(settings);
      signal?.throwIfAborted();
    }
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
      throw new Error("Server 请求时限无效");
    }
    const controller = new AbortController();
    let timedOut = false;
    let response: ServerFetchResponse | undefined;
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("Server request timed out", "TimeoutError"));
    }, timeoutMs);
    try {
      const headers = serverRequestHeaders(settings, init.headers);
      response = await this.fetcher(serverApiUrl(settings.url, endpoint), {
        ...init,
        headers,
        signal: controller.signal,
        redirect: "error",
        credentials: "omit",
      });
      controller.signal.throwIfAborted();
      if (this.isCurrentSettings) {
        await this.assertCurrentSettings(settings);
        controller.signal.throwIfAborted();
      }
      if (!response.ok) throw new ServerHttpError(response.status);
      const result = await consume(response);
      controller.signal.throwIfAborted();
      if (this.isCurrentSettings) {
        await this.assertCurrentSettings(settings);
        controller.signal.throwIfAborted();
      }
      return result;
    } catch (error) {
      await response?.body?.cancel().catch(() => undefined);
      if (error instanceof ServerHttpError) throw error;
      if (signal?.aborted) {
        if (signal.reason !== undefined) throw signal.reason;
        throw new DOMException("Server request aborted", "AbortError");
      }
      if (timedOut) throw new Error("Server 请求超时");
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async assertCurrentSettings(settings: ServerSettings): Promise<void> {
    if (this.isCurrentSettings && !(await this.isCurrentSettings(settings))) {
      throw new Error("Server connection changed; retry");
    }
  }
}

export async function requireServerCapabilities(
  client: Pick<ServerClient, "health">,
  settings: ServerSettings,
  required: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const health = await client.health(settings, signal);
  const supported = new Set(health.capabilities);
  const missing = required.filter((capability) => !supported.has(capability));
  if (missing.length > 0) throw new ServerCapabilityError(missing);
}
