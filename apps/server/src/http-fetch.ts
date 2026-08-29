import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

import { z } from "zod";

import { errorMessage, ServerError } from "./errors";

const DEFAULT_MAX_BYTES = 200 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;
const MAX_BATCH_SIZE = 20;
const MAX_REDIRECTS = 5;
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
  truncated: boolean;
}

interface LimitedBody {
  bytes: Uint8Array;
  truncated: boolean;
}

type PinnedHttpRequester = (
  url: URL,
  address: string,
  family: number,
  maxBytes: number,
  signal: AbortSignal,
) => Promise<PinnedHttpResponse>;

const blockedIpv4Addresses = new BlockList();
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
  blockedIpv4Addresses.addSubnet(network, prefix, "ipv4");
}

const blockedIpv6Addresses = new BlockList();
for (const [network, prefix] of [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["100:0:0:1::", 64],
  ["2001::", 23],
  ["2002::", 16],
  ["3fff::", 20],
  ["5f00::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  blockedIpv6Addresses.addSubnet(network, prefix, "ipv6");
}

const publicIpv6Addresses = new BlockList();
publicIpv6Addresses.addSubnet("2000::", 3, "ipv6");

const publicIpv6Exceptions = new BlockList();
for (const [network, prefix] of [
  ["2001:1::1", 128],
  ["2001:1::2", 128],
  ["2001:1::3", 128],
  ["2001:3::", 32],
  ["2001:4:112::", 48],
  ["2001:20::", 28],
  ["2001:30::", 28],
] as const) {
  publicIpv6Exceptions.addSubnet(network, prefix, "ipv6");
}

function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) return blockedIpv4Addresses.check(address, "ipv4");
  if (!publicIpv6Addresses.check(address, "ipv6")) return true;
  if (family === 6 && publicIpv6Exceptions.check(address, "ipv6")) return false;
  return blockedIpv6Addresses.check(address, "ipv6");
}

function waitForSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function pinnedHttpRequest(
  url: URL,
  address: string,
  family: number,
  maxBytes: number,
  signal: AbortSignal,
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
        signal,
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
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) headers.append(name, item);
          } else if (value !== undefined) {
            headers.set(name, value);
          }
        }
        if (status >= 300 && status < 400 && headers.has("location")) {
          response.resume();
          settled = true;
          resolve({ status, headers, bytes: new Uint8Array(), truncated: false });
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        let truncated = false;
        const complete = () => {
          if (settled) return;
          settled = true;
          resolve({ status, headers, bytes: Buffer.concat(chunks), truncated });
        };
        response.on("data", (rawChunk: Buffer | string) => {
          if (settled) return;
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
          const remaining = Math.max(0, maxBytes - received);
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          received += chunk.byteLength;
          if (received > maxBytes) {
            truncated = true;
            response.destroy();
            complete();
          }
        });
        response.on("error", fail);
        response.on("end", complete);
      },
    );
    request.on("error", fail);
    request.end();
  });
}

async function readLimited(response: Response, maxBytes: number): Promise<LimitedBody> {
  if (!response.body) return { bytes: new Uint8Array(), truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const remaining = Math.max(0, maxBytes - total);
      if (remaining > 0) chunks.push(next.value.subarray(0, remaining));
      total += Math.min(next.value.byteLength, remaining);
      if (next.value.byteLength > remaining) {
        truncated = true;
        await reader.cancel();
        break;
      }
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
  return { bytes: output, truncated };
}

function looksBinary(bytes: Uint8Array, contentType: string): boolean {
  if (
    /^image\/|^audio\/|^video\/|^font\/|application\/(octet-stream|zip|pdf|gzip|x-tar)/iu.test(
      contentType,
    )
  ) {
    return true;
  }
  return bytes.subarray(0, 1024).includes(0);
}

export interface ServerHttpFetcherDependencies {
  resolveHost?: HostResolver;
  fetch?: typeof globalThis.fetch;
  requestPinned?: PinnedHttpRequester;
  requestTimeoutMs?: number;
}

export class ServerHttpFetcher {
  constructor(private readonly dependencies: ServerHttpFetcherDependencies = {}) {}

  async fetch(input: unknown) {
    const request = FetchInputSchema.parse(input);
    const signal = AbortSignal.timeout(
      this.dependencies.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    );
    const resolver: HostResolver =
      this.dependencies.resolveHost ?? ((host, options) => lookup(host, options));
    let url = new URL(request.url);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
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
        throw new ServerError(400, "禁止访问本机、私网或保留地址");
      }
      const addresses = await waitForSignal(
        resolver(hostname, { all: true, verbatim: true }),
        signal,
      );
      if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
        throw new ServerError(400, "禁止访问本机、私网或保留地址");
      }
      const selected = addresses[0];
      if (!selected) throw new ServerError(502, "目标域名没有可用地址");

      let status: number;
      let headers: Headers;
      let body: LimitedBody;
      if (this.dependencies.requestPinned || !this.dependencies.fetch) {
        const response = await (this.dependencies.requestPinned ?? pinnedHttpRequest)(
          url,
          selected.address,
          selected.family,
          request.maxBytes,
          signal,
        );
        status = response.status;
        headers = response.headers;
        body = { bytes: response.bytes, truncated: response.truncated };
      } else {
        const response = await this.dependencies.fetch(url, {
          redirect: "manual",
          signal,
        });
        status = response.status;
        headers = response.headers;
        body = await readLimited(response, request.maxBytes);
      }

      const location = headers.get("location");
      if (status >= 300 && status < 400) {
        if (!location) throw new ServerError(400, "重定向响应缺少 Location");
        if (redirects === MAX_REDIRECTS) {
          throw new ServerError(400, `重定向超过 ${MAX_REDIRECTS} 次`);
        }
        url = new URL(location, url);
        continue;
      }
      const contentType = headers.get("content-type") ?? "";
      if (looksBinary(body.bytes, contentType)) {
        throw new ServerError(400, `目标为二进制内容（${contentType || "无 content-type"}）`);
      }
      return {
        ok: status >= 200 && status < 300,
        status,
        url: url.toString(),
        contentType,
        content: new TextDecoder().decode(body.bytes),
        bytes: body.bytes.byteLength,
        truncated: body.truncated,
      };
    }
    throw new ServerError(400, `重定向超过 ${MAX_REDIRECTS} 次`);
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
