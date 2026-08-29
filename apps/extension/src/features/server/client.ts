import type { ServerSettings } from "@web-assist/contracts";

import {
  type ServerConnection,
  ServerHealthSchema,
  ServerHttpError,
  type ServerToolEnvelope,
  ServerToolsResponseSchema,
  serverApiUrl,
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
}

export class ServerClient {
  private readonly fetcher: ServerFetcher;
  private readonly timeoutMs: number;
  private generation = 0;

  constructor(options: ServerClientOptions = {}) {
    this.fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 8_000;
  }

  async probe(settings: ServerSettings): Promise<ServerConnection> {
    const generation = ++this.generation;
    const health = await this.health(settings);
    const tools = await this.tools(settings);
    if (generation !== this.generation) throw new Error("Server connection changed; retry");
    return { settings, health, tools, generation };
  }

  async health(settings: ServerSettings) {
    return this.request(settings, "/health", { method: "GET" }, async (response) =>
      ServerHealthSchema.parse(await response.json()),
    );
  }

  async tools(settings: ServerSettings): Promise<ServerToolEnvelope[]> {
    try {
      const value = await this.request(settings, "/tools", { method: "GET" }, async (response) =>
        ServerToolsResponseSchema.parse(await response.json()),
      );
      return value.tools;
    } catch (error) {
      if (error instanceof ServerHttpError && error.status === 401) throw error;
      return [];
    }
  }

  async json(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      settings,
      endpoint,
      {
        method: "POST",
        headers: serverRequestHeaders(settings, { "content-type": "application/json" }),
        body: JSON.stringify(body),
      },
      (response) => response.json(),
      signal,
    );
  }

  async binary(
    settings: ServerSettings,
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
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
    );
  }

  private async request<T>(
    settings: ServerSettings,
    endpoint: string,
    init: RequestInit,
    consume: (response: ServerFetchResponse) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!settings.url.trim()) throw new Error("Server 地址未配置");
    const controller = new AbortController();
    let timedOut = false;
    let response: ServerFetchResponse | undefined;
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("Server request timed out", "TimeoutError"));
    }, this.timeoutMs);
    try {
      const headers = serverRequestHeaders(settings, init.headers);
      response = await this.fetcher(serverApiUrl(settings.url, endpoint), {
        ...init,
        headers,
        signal: controller.signal,
        redirect: "error",
        credentials: "omit",
      });
      if (!response.ok) throw new ServerHttpError(response.status);
      return await consume(response);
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
}
