import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { PassThrough, Readable, type Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import {
  DomainErrorSchema,
  domainError,
  NativeHttpFetchBatchParamsSchema,
  NativeHttpFetchParamsSchema,
} from "@duoflow/contracts";

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = error.message;
    if (typeof message === "string") return message;
  }
  return "HTTP request failed";
}

/**
 * 展开成 8 组 16 位整数后再比对，避免 IPv4-mapped 等书写形式（::ffff:7f00:1 与 ::ffff:127.0.0.1）
 * 绕过前缀判断。
 */
function parseIpv6(
  address: string,
): [number, number, number, number, number, number, number, number] | null {
  const scope = address.indexOf("%");
  const value = (scope === -1 ? address : address.slice(0, scope)).toLowerCase();
  let normalized = value;
  const dottedTail = normalized.match(/(?:^|:)(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (dottedTail) {
    const octets = dottedTail.split(".").map(Number);
    const [first, second, third, fourth] = octets;
    if (
      octets.length !== 4 ||
      first === undefined ||
      second === undefined ||
      third === undefined ||
      fourth === undefined ||
      octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
    ) {
      return null;
    }
    const head = ((first << 8) | second).toString(16);
    const tail = ((third << 8) | fourth).toString(16);
    normalized = `${normalized.slice(0, -dottedTail.length)}${head}:${tail}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const parts = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = parts.map((part) =>
    Number.parseInt(part, 16),
  );
  return [g0, g1, g2, g3, g4, g5, g6, g7];
}

// /24 段按八位组逐位比较，不用字符串前缀：前缀判断会让 100.64.0.0/10 这类非 8 位对齐的段
// 算错边界（"100.6" 前缀会误伤 100.60.x.x），也会让 192.0.0.0/24 的邻居被误伤。
const PRIVATE_SLASH_24_BLOCKS: ReadonlyArray<readonly [number, number, number]> = [
  [192, 0, 0], // 192.0.0.0/24 IETF 协议分配
  [192, 0, 2], // 192.0.2.0/24 TEST-NET-1
  [192, 88, 99], // 192.88.99.0/24 6to4 中继任播（已废弃）
  [198, 51, 100], // 198.51.100.0/24 TEST-NET-2
  [203, 0, 113], // 203.0.113.0/24 TEST-NET-3
];

function isPrivateIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  const [first, second, third] = octets;
  if (first === undefined || second === undefined || third === undefined) return true;
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true;
  return (
    first === 0 || // 0.0.0.0/8
    first === 10 || // 10.0.0.0/8
    first === 127 || // 127.0.0.0/8 loopback
    (first === 100 && second >= 64 && second <= 127) || // 100.64.0.0/10 CGNAT（Tailscale 用这段）
    (first === 169 && second === 254) || // 169.254.0.0/16 link-local
    (first === 172 && second >= 16 && second <= 31) || // 172.16.0.0/12
    (first === 192 && second === 168) || // 192.168.0.0/16
    (first === 198 && (second === 18 || second === 19)) || // 198.18.0.0/15 benchmark
    (first >= 224 && first <= 239) || // 224.0.0.0/4 组播
    first >= 240 || // 240.0.0.0/4 保留段，含 255.255.255.255 广播
    PRIVATE_SLASH_24_BLOCKS.some(([a, b, c]) => a === first && b === second && c === third)
  );
}

function embeddedIpv4(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

function isPrivateAddress(address: string): boolean {
  const scope = address.indexOf("%");
  const value = (scope === -1 ? address : address.slice(0, scope)).toLowerCase();
  const family = isIP(value);
  if (family === 4) return isPrivateIpv4(value);
  // 解析不出的形式不放行：未知书写方式可能正是绕过点。
  if (family !== 6) return true;
  const groups = parseIpv6(value);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local（已废弃，仍是内网语义）
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 组播
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && (g3 === 0 || g3 === 1)) return true; // 100::/64 丢弃段 / 100:0:0:1::/64
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 文档保留段
  if (g0 === 0x3fff && g1 < 0x1000) return true; // 3fff::/20 文档保留段
  if (g0 === 0x5f00) return true; // 5f00::/16 SRv6 保留段
  // ::ffff:0:0/96 IPv4-mapped
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateIpv4(embeddedIpv4(g6, g7));
  }
  // ::/96 IPv4-compatible（含 :: 与 ::1）
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateIpv4(embeddedIpv4(g6, g7));
  }
  // 64:ff9b::/96 与 64:ff9b:1::/48 NAT64
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateIpv4(embeddedIpv4(g6, g7));
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return true;
  // 2002::/16 6to4 内嵌 IPv4
  if (g0 === 0x2002) return isPrivateIpv4(embeddedIpv4(g1, g2));
  // Teredo 同时携带服务器 IPv4 与取反的客户端 IPv4。
  if (g0 === 0x2001 && g1 === 0)
    return (
      isPrivateIpv4(embeddedIpv4(g2, g3)) || isPrivateIpv4(embeddedIpv4(g6 ^ 0xffff, g7 ^ 0xffff))
    );
  // ISATAP 接口标识符为 0000:5efe 或 0200:5efe + IPv4。
  if ((g4 === 0 || g4 === 0x200) && g5 === 0x5efe) return isPrivateIpv4(embeddedIpv4(g6, g7));
  return false;
}

type HostResolver = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

export interface ResolvedAddress {
  address: string;
  family: number;
}

const defaultResolveHost: HostResolver = (hostname, options) => lookup(hostname, options);

interface ValidatedTarget {
  url: URL;
  addresses: ReadonlyArray<ResolvedAddress>;
}

async function assertPublicUrl(
  input: string,
  resolveHost: HostResolver = defaultResolveHost,
): Promise<ValidatedTarget> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw domainError("INVALID_MESSAGE", "HTTP URL is invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw domainError("PERMISSION_DENIED", "Only HTTP(S) URLs are allowed");
  }
  if (url.username || url.password) {
    throw domainError("PERMISSION_DENIED", "HTTP URL credentials are not allowed");
  }
  const hostname = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/u, "")
    .toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw domainError("PERMISSION_DENIED", "Private HTTP targets are not allowed");
  }
  const literalFamily = isIP(hostname);
  if (literalFamily) {
    if (isPrivateAddress(hostname)) {
      throw domainError("PERMISSION_DENIED", "Private HTTP targets are not allowed");
    }
    return { url, addresses: [{ address: hostname, family: literalFamily }] };
  }
  let addresses: Array<ResolvedAddress>;
  try {
    addresses = await resolveHost(hostname, { all: true, verbatim: true });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error) {
      throw domainError("INTERNAL", "HTTP target DNS lookup failed", true);
    }
    throw error;
  }
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw domainError("PERMISSION_DENIED", "HTTP target resolves to a private address");
  }
  return { url, addresses };
}

export interface HttpTransportOptions {
  redirect: "manual";
  signal: AbortSignal;
  /**
   * 校验阶段解析出的地址。传输层必须直连它们，不能把主机名再交给解析器，
   * 否则 DNS rebinding 可以在校验与连接之间换掉目标。
   */
  addresses: ReadonlyArray<ResolvedAddress>;
}

export type HttpTransport = (url: URL, options: HttpTransportOptions) => Promise<Response>;

/**
 * 只有明确支持的编码才解压；未知编码保持原样透传，与 undici 的行为一致。
 */
function createDecoder(encoding: string): Transform | null {
  switch (encoding) {
    case "gzip":
    case "x-gzip":
      return createGunzip();
    case "deflate":
      return createInflate();
    case "br":
      return createBrotliDecompress();
    default:
      return null;
  }
}

/**
 * 默认传输层：用已校验地址建立连接，但仍以原主机名做 Host 头与 TLS SNI。
 */
export async function requestPinnedAddress(
  url: URL,
  options: HttpTransportOptions,
): Promise<Response> {
  const first = options.addresses[0];
  if (!first) throw domainError("INTERNAL", "HTTP target has no validated address", true);
  const transport = url.protocol === "https:" ? https : http;
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: "GET",
        signal: options.signal,
        headers: { accept: "*/*" },
        lookup(_hostname, lookupOptions, callback) {
          if (lookupOptions.all) {
            callback(
              null,
              options.addresses.map(({ address, family }) => ({ address, family })),
            );
            return;
          }
          callback(null, first.address, first.family);
        },
      },
      resolve,
    );
    request.on("error", (error: NodeJS.ErrnoException) => {
      const reason: unknown = options.signal.reason;
      reject(options.signal.aborted && reason !== undefined ? reason : error);
    });
    request.end();
  });
  const status = response.statusCode ?? 0;
  if (status < 200 || status > 599) {
    response.destroy();
    throw domainError("INTERNAL", "HTTP response status is invalid", true);
  }
  const headers = new Headers();
  for (const [name, header] of Object.entries(response.headers)) {
    if (typeof header === "string") headers.set(name, header);
    else if (Array.isArray(header)) for (const item of header) headers.append(name, item);
  }
  if (status === 204 || status === 205 || status === 304) {
    response.destroy();
    return new Response(null, { status, headers });
  }
  // 原生 fetch（undici）会自动解压；换成本地传输层后必须自己解，否则正文是压缩字节。
  const rawEncoding = response.headers["content-encoding"];
  const encoding = (Array.isArray(rawEncoding) ? rawEncoding[0] : rawEncoding)
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const decoder = encoding === undefined ? null : createDecoder(encoding);
  if (decoder) {
    // 解压后这两个头描述的是线上字节，留在 Response 上会让上层误判编码与正文长度。
    headers.delete("content-encoding");
    headers.delete("content-length");
  }
  // 中断时 Node 用 ECONNRESET 结束响应流，这里还原成 signal 的 reason，
  // 否则上层会把用户取消误判成 INTERNAL。
  const body = new PassThrough();
  response.on("error", (error: Error) => {
    const reason: unknown = options.signal.reason;
    body.destroy(options.signal.aborted && reason instanceof Error ? reason : error);
  });
  if (decoder) {
    // 解压失败不能静默：直接失败，避免把压缩字节当成正文交给上层。
    decoder.on("error", (error: Error) => {
      body.destroy(
        new Error(
          `HTTP response content-encoding "${encoding}" could not be decoded: ${errorMessage(error)}`,
          { cause: error },
        ),
      );
      response.destroy();
    });
    response.pipe(decoder).pipe(body);
  } else {
    response.pipe(body);
  }
  // 上层取消 body（拒绝 3xx、超出上限）只会销毁 PassThrough，必须反向销毁上游，
  // 否则已建立的 socket 会一直占着到 30s 超时。
  body.on("close", () => {
    if (body.readableEnded) return;
    response.destroy();
    decoder?.destroy();
  });
  return new Response(Readable.toWeb(body), { status, headers });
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
        throw domainError("QUOTA_EXCEEDED", "HTTP response exceeds the configured size limit");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

/**
 * Batch failures end up in the model's tool observation. Authored domain errors are
 * already stable and non-sensitive, so they pass through; anything else (DNS, TLS,
 * socket text) is replaced by a fixed code so internal topology never reaches the
 * prompt and cannot be imitated by page-side text.
 */
const BATCH_FAILURE_CODES: Readonly<Record<string, string>> = {
  ENOTFOUND: "DNS_FAILED",
  EAI_AGAIN: "DNS_FAILED",
  EAI_FAIL: "DNS_FAILED",
  ETIMEDOUT: "TIMEOUT",
  ECONNRESET: "NETWORK_FAILED",
  ECONNREFUSED: "NETWORK_FAILED",
  EHOSTUNREACH: "NETWORK_FAILED",
  ENETUNREACH: "NETWORK_FAILED",
};

export function batchFailureText(error: unknown): string {
  const record =
    error !== null && typeof error === "object" ? (error as Record<string, unknown>) : undefined;
  const name = typeof record?.name === "string" ? record.name : "";
  if (name === "AbortError" || name === "TimeoutError") return "TIMEOUT";
  const code = typeof record?.code === "string" ? record.code : "";
  const mapped = BATCH_FAILURE_CODES[code];
  if (mapped !== undefined) return mapped;
  const authored = DomainErrorSchema.safeParse(error);
  // Domain errors are written here and carry only safe, stable text.
  if (authored.success) return authored.data.message;
  return "REQUEST_FAILED";
}

export interface HttpFetchResult {
  ok: boolean;
  status: number;
  url: string;
  contentType: string;
  text: string;
  bytes: number;
}

export interface HttpCapabilityDependencies {
  resolveHost?: HostResolver;
  /** 传输层替身；注入的实现必须使用 options.addresses 连接。 */
  fetch?: HttpTransport;
}

export class HttpCapability {
  constructor(private readonly dependencies: HttpCapabilityDependencies = {}) {}

  async fetch(input: unknown, signal?: AbortSignal): Promise<HttpFetchResult> {
    const request = NativeHttpFetchParamsSchema.parse(input);
    const target = await assertPublicUrl(request.url, this.dependencies.resolveHost);
    const timeout = AbortSignal.timeout(30_000);
    const response = await (this.dependencies.fetch ?? requestPinnedAddress)(target.url, {
      redirect: "manual",
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      addresses: target.addresses,
    });
    if (response.status >= 300 && response.status < 400) {
      // 跳转不消费响应体，主动取消以免已建立的连接悬挂到超时。
      await response.body?.cancel();
      throw domainError("PERMISSION_DENIED", "HTTP redirects are not allowed");
    }
    const bytes = await readLimited(response, request.maxBytes ?? DEFAULT_MAX_BYTES);
    return {
      ok: response.ok,
      status: response.status,
      url: target.url.toString(),
      contentType: response.headers.get("content-type") ?? "",
      text: new TextDecoder().decode(bytes),
      bytes: bytes.byteLength,
    };
  }

  async fetchBatch(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<{ results: Array<HttpFetchResult | { ok: false; error: string }> }> {
    const request = NativeHttpFetchBatchParamsSchema.parse(input);
    const results = await Promise.all(
      request.urls.map(async (url) => {
        try {
          return await this.fetch({ url, maxBytes: request.maxBytes }, signal);
        } catch (error) {
          return { ok: false as const, error: batchFailureText(error) };
        }
      }),
    );
    return { results };
  }
}
