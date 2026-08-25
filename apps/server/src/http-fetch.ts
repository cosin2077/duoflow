import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

import { z } from "zod";

import { errorMessage, ServerError } from "./errors";

const DEFAULT_MAX_BYTES = 200 * 1024;
const MAX_BATCH_SIZE = 20;
const FetchInputSchema = z
  .object({
    url: z.string().url(),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(2 * 1024 * 1024)
      .default(DEFAULT_MAX_BYTES),
  })
  .strict();
const BatchInputSchema = z
  .object({
    urls: z.array(z.string().url()).min(1).max(MAX_BATCH_SIZE),
    maxBytes: FetchInputSchema.shape.maxBytes,
  })
  .strict();

type HostResolver = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

export interface PinnedHttpResponse {
  status: number;
  headers: Headers;
  bytes: Uint8Array;
}

type PinnedHttpRequester = (
  url: URL,
  address: string,
  family: number,
  maxBytes: number,
) => Promise<PinnedHttpResponse>;

const blockedAddresses = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blockedAddresses.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blockedAddresses.addSubnet(network, prefix, "ipv6");
}

function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  return blockedAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

function pinnedHttpRequest(
  url: URL,
  address: string,
  family: number,
  maxBytes: number,
): Promise<PinnedHttpResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const originalHostname = url.hostname.replace(/^\[|\]$/gu, "");
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      {
        protocol: url.protocol,
        hostname: address,
        family,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { host: url.host },
        ...(url.protocol === "https:" && isIP(originalHostname) === 0
          ? { servername: originalHostname }
          : {}),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status === 0) {
          response.resume();
          fail(new ServerError(502, "Server 抓取未返回 HTTP 状态"));
          return;
        }
        if (status >= 300 && status < 400) {
          response.resume();
          fail(new ServerError(403, "Server 抓取不允许重定向"));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on("data", (rawChunk: Buffer | string) => {
          if (settled) return;
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
          total += chunk.byteLength;
          if (total > maxBytes) {
            response.destroy();
            fail(new ServerError(413, "抓取内容超过大小限制"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", fail);
        response.on("end", () => {
          if (settled) return;
          settled = true;
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) headers.append(name, item);
            } else if (value !== undefined) {
              headers.set(name, value);
            }
          }
          resolve({ status, headers, bytes: Buffer.concat(chunks, total) });
        });
      },
    );
    request.setTimeout(25_000, () => {
      request.destroy(new ServerError(504, "Server 抓取超时"));
    });
    request.on("error", fail);
    request.end();
  });
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ServerError(413, "抓取内容超过大小限制");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export interface ServerHttpFetcherDependencies {
  resolveHost?: HostResolver;
  fetch?: typeof globalThis.fetch;
  requestPinned?: PinnedHttpRequester;
}

export class ServerHttpFetcher {
  constructor(private readonly dependencies: ServerHttpFetcherDependencies = {}) {}

  async fetch(input: unknown) {
    const request = FetchInputSchema.parse(input);
    const url = new URL(request.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new ServerError(400, "仅允许 HTTP(S) URL");
    }
    if (url.username || url.password) throw new ServerError(403, "URL 不得包含凭据");
    const hostname = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    if (
      !hostname ||
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      (isIP(hostname) > 0 && isPrivateAddress(hostname))
    ) {
      throw new ServerError(403, "禁止抓取本机或私网目标");
    }
    const resolver: HostResolver =
      this.dependencies.resolveHost ?? ((host, options) => lookup(host, options));
    const addresses = await resolver(hostname, { all: true, verbatim: true });
    if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
      throw new ServerError(403, "禁止抓取解析到私网的目标");
    }
    const selected = addresses[0];
    if (!selected) throw new ServerError(502, "目标域名没有可用地址");
    let status: number;
    let headers: Headers;
    let bytes: Uint8Array;
    if (this.dependencies.requestPinned || !this.dependencies.fetch) {
      const response = await (this.dependencies.requestPinned ?? pinnedHttpRequest)(
        url,
        selected.address,
        selected.family,
        request.maxBytes,
      );
      status = response.status;
      headers = response.headers;
      bytes = response.bytes;
    } else {
      const response = await this.dependencies.fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(25_000),
      });
      if (response.status >= 300 && response.status < 400) {
        throw new ServerError(403, "Server 抓取不允许重定向");
      }
      status = response.status;
      headers = response.headers;
      bytes = await readLimited(response, request.maxBytes);
    }
    return {
      ok: status >= 200 && status < 300,
      status,
      url: url.toString(),
      contentType: headers.get("content-type") ?? "",
      content: new TextDecoder().decode(bytes),
      bytes: bytes.byteLength,
    };
  }

  async fetchBatch(input: unknown) {
    const request = BatchInputSchema.parse(input);
    const results: Array<
      | Awaited<ReturnType<ServerHttpFetcher["fetch"]>>
      | {
          ok: false;
          url: string;
          error: string;
        }
    > = new Array(request.urls.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < request.urls.length) {
        const index = nextIndex;
        nextIndex += 1;
        const url = request.urls[index];
        if (url === undefined) continue;
        try {
          results[index] = await this.fetch({ url, maxBytes: request.maxBytes });
        } catch (error) {
          results[index] = { ok: false, url, error: errorMessage(error) };
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(5, request.urls.length) }, async () => worker()),
    );
    return { ok: true as const, count: results.length, results };
  }
}
