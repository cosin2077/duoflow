import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { errorMessage } from "../shared/errors.js";
import { SERVER_VERSION } from "../version.js";

const FETCH_TIMEOUT_MS = 25_000;
const FETCH_MAX_BYTES = 200 * 1024;
const FETCH_MAX_REDIRECTS = 5;
const BATCH_MAX = 20;
const BATCH_CONCURRENCY = 5;

export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

export interface FetchOnceOptions {
  readonly resolveAddresses?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
  readonly signal?: AbortSignal;
}

export interface HttpFetchResult {
  readonly redirect?: string;
  readonly status?: number;
  readonly contentType?: string;
  readonly buffer?: Buffer;
  readonly truncated?: boolean;
}

function ipv6ToBigInt(address: string): bigint | null {
  let normalized = address.toLowerCase().split("%")[0] ?? "";
  if (normalized.startsWith("[") && normalized.endsWith("]")) normalized = normalized.slice(1, -1);
  const dottedTail = normalized.match(/(?:^|:)(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (dottedTail) {
    const octets = dottedTail.split(".").map(Number);
    if (
      octets.length !== 4 ||
      octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)
    )
      return null;
    const first = octets[0];
    const second = octets[1];
    const third = octets[2];
    const fourth = octets[3];
    if (first === undefined || second === undefined || third === undefined || fourth === undefined)
      return null;
    const replacement = `${((first << 8) | second).toString(16)}:${((third << 8) | fourth).toString(16)}`;
    normalized = normalized.slice(0, -dottedTail.length) + replacement;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const parts = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.reduce((value, part) => (value << 16n) | BigInt(`0x${part}`), 0n);
}

function ipv6InCidr(value: bigint | null, network: string, prefix: number): boolean {
  const networkValue = ipv6ToBigInt(network);
  if (value === null || networkValue === null) return false;
  const shift = 128n - BigInt(prefix);
  return value >> shift === networkValue >> shift;
}

export function isPublicIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    const [a = 0, b = 0, c = 0] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (family !== 6) return false;
  const value = ipv6ToBigInt(address);
  if (value === null || !ipv6InCidr(value, "2000::", 3)) return false;
  const specialPublic: ReadonlyArray<readonly [string, number]> = [
    ["2001:1::1", 128],
    ["2001:1::2", 128],
    ["2001:1::3", 128],
    ["2001:3::", 32],
    ["2001:4:112::", 48],
    ["2001:20::", 28],
    ["2001:30::", 28],
  ];
  if (specialPublic.some(([network, prefix]) => ipv6InCidr(value, network, prefix))) return true;
  const blocked: ReadonlyArray<readonly [string, number]> = [
    ["::", 96],
    ["::ffff:0:0", 96],
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["100::", 64],
    ["100:0:0:1::", 64],
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["3fff::", 20],
    ["5f00::", 16],
    ["fc00::", 7],
    ["fe80::", 10],
    ["fec0::", 10],
    ["ff00::", 8],
  ];
  return !blocked.some(([network, prefix]) => ipv6InCidr(value, network, prefix));
}

export async function resolvePublicAddresses(hostname: string): Promise<ResolvedAddress[]> {
  let normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (normalized.startsWith("[") && normalized.endsWith("]")) normalized = normalized.slice(1, -1);
  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    throw new Error("禁止访问本机、私网或保留地址");
  }
  const literalFamily = net.isIP(normalized);
  const addresses = literalFamily
    ? [{ address: normalized, family: literalFamily }]
    : await dns.promises.lookup(normalized, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some((entry) => !isPublicIp(entry.address))) {
    throw new Error("禁止访问本机、私网或保留地址");
  }
  return addresses;
}

function timeoutError(): Error {
  const error = new Error("请求超时");
  error.name = "AbortError";
  return error;
}

async function withinDeadline<T>(
  promise: Promise<T>,
  deadline: number,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  let timer: NodeJS.Timeout | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(timeoutError()), Math.max(1, deadline - Date.now()));
        abort = () => reject(signal?.reason ?? new Error("抓取已取消"));
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

export async function fetchHttpOnce(
  target: string,
  cap: number,
  deadline: number,
  options: FetchOnceOptions = {},
): Promise<HttpFetchResult> {
  options.signal?.throwIfAborted();
  const parsed = new URL(target);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("仅支持 http/https URL");
  if (Date.now() >= deadline) throw timeoutError();
  const addresses = await withinDeadline(
    (options.resolveAddresses ?? resolvePublicAddresses)(parsed.hostname),
    deadline,
    options.signal,
  );
  options.signal?.throwIfAborted();
  const selected = addresses[0];
  if (!selected) throw new Error("DNS 未返回地址");
  const transport = parsed.protocol === "https:" ? https : http;
  return new Promise<HttpFetchResult>((resolve, reject) => {
    let settled = false;
    let deadlineTimer: NodeJS.Timeout | undefined;
    const finish = (callback: (value: HttpFetchResult) => void, value: HttpFetchResult): void => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      callback(value);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      reject(error);
    };
    const request = transport.request(
      parsed,
      {
        method: "GET",
        ...(options.signal ? { signal: options.signal } : {}),
        headers: { "user-agent": `web-assist-server/${SERVER_VERSION}` },
        lookup(_hostname, lookupOptions, callback) {
          if (lookupOptions?.all) callback(null, [...addresses]);
          else callback(null, selected.address, selected.family);
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          try {
            finish(resolve, { redirect: new URL(location, parsed).href });
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
          } finally {
            // 跳转不消费响应体，关闭旧连接，避免它脱离总 deadline 后继续接收。
            response.destroy();
          }
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        let truncated = false;
        const complete = (): void =>
          finish(resolve, {
            status,
            contentType: String(response.headers["content-type"] ?? ""),
            buffer: Buffer.concat(chunks),
            truncated,
          });
        response.on("data", (rawChunk: Buffer) => {
          const chunk = Buffer.from(rawChunk);
          const remaining = Math.max(0, cap - received);
          if (remaining) chunks.push(chunk.subarray(0, remaining));
          received += chunk.length;
          if (received > cap) {
            truncated = true;
            response.destroy();
            complete();
          }
        });
        response.on("end", complete);
        response.on("error", fail);
      },
    );
    deadlineTimer = setTimeout(
      () => {
        const error = timeoutError();
        fail(error);
        request.destroy(error);
      },
      Math.max(1, deadline - Date.now()),
    );
    request.on("error", fail);
    request.end();
  });
}

function looksBinary(buffer: Buffer, contentType: string): boolean {
  if (
    /^image\/|^audio\/|^video\/|^font\/|application\/(octet-stream|zip|pdf|gzip|x-tar)/i.test(
      contentType,
    )
  )
    return true;
  return buffer.subarray(0, 1024).includes(0);
}

export type FetchResult =
  | { ok: true; status: number; contentType: string; truncated: boolean; content: string }
  | { ok: false; error: string };

export class FetchGateway {
  constructor(private readonly fetchOnce: typeof fetchHttpOnce = fetchHttpOnce) {}

  async fetchOne(url: unknown, maxBytes?: unknown, signal?: AbortSignal): Promise<FetchResult> {
    signal?.throwIfAborted();
    if (!/^https?:\/\//i.test(String(url ?? "")))
      return { ok: false, error: "仅支持 http/https URL" };
    const cap = Math.min(
      Math.max(Number.parseInt(String(maxBytes ?? ""), 10) || FETCH_MAX_BYTES, 1),
      FETCH_MAX_BYTES,
    );
    const deadline = Date.now() + FETCH_TIMEOUT_MS;
    try {
      let target = String(url);
      for (let redirects = 0; redirects <= FETCH_MAX_REDIRECTS; redirects += 1) {
        const result = await this.fetchOnce(target, cap, deadline, signal ? { signal } : {});
        signal?.throwIfAborted();
        if (result.redirect) {
          if (redirects === FETCH_MAX_REDIRECTS)
            throw new Error(`重定向超过 ${FETCH_MAX_REDIRECTS} 次`);
          target = result.redirect;
          continue;
        }
        const buffer = result.buffer ?? Buffer.alloc(0);
        const contentType = result.contentType ?? "";
        if (looksBinary(buffer, contentType))
          return {
            ok: false,
            error: `目标为二进制内容（${contentType || "无 content-type"}），仅支持文本抓取`,
          };
        return {
          ok: true,
          status: result.status ?? 0,
          contentType,
          truncated: result.truncated ?? false,
          content: buffer.toString("utf8"),
        };
      }
    } catch (error) {
      signal?.throwIfAborted();
      return {
        ok: false,
        error: `抓取失败: ${error instanceof Error && error.name === "AbortError" ? `超时(${FETCH_TIMEOUT_MS / 1000}s)` : errorMessage(error)}`,
      };
    }
    return { ok: false, error: "抓取失败: 未返回结果" };
  }

  async fetchBatch(
    urls: unknown,
    maxBytes?: unknown,
    signal?: AbortSignal,
  ): Promise<{ ok: true; count: number; results: Array<FetchResult & { url: string }> }> {
    const list = Array.isArray(urls)
      ? urls
          .map(String)
          .filter((url) => /^https?:\/\//i.test(url))
          .slice(0, BATCH_MAX)
      : [];
    const results = new Array<FetchResult & { url: string }>(list.length);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < list.length) {
        signal?.throwIfAborted();
        const index = cursor;
        cursor += 1;
        const url = list[index];
        if (url !== undefined)
          results[index] = { url, ...(await this.fetchOne(url, maxBytes, signal)) };
      }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, list.length) }, worker));
    return { ok: true, count: results.length, results };
  }
}
