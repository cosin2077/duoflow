import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import {
  domainError,
  NativeHttpFetchBatchParamsSchema,
  NativeHttpFetchParamsSchema,
} from "@web-assist/contracts";

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = error.message;
    if (typeof message === "string") return message;
  }
  return "HTTP request failed";
}

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const octets = address.split(".").map(Number);
    const first = octets[0];
    const second = octets[1];
    if (first === undefined || second === undefined) return true;
    return (
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      first === 127 ||
      (first === 169 && second === 254) ||
      first === 0
    );
  }
  const normalized = address.toLowerCase();
  return (
    normalized === "::1" ||
    normalized === "::" ||
    normalized.startsWith("fe80:") ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  );
}

type HostResolver = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

const defaultResolveHost: HostResolver = (hostname, options) => lookup(hostname, options);

async function assertPublicUrl(
  input: string,
  resolveHost: HostResolver = defaultResolveHost,
): Promise<URL> {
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
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw domainError("PERMISSION_DENIED", "Private HTTP targets are not allowed");
  }
  if (isIP(hostname) && isPrivateAddress(hostname)) {
    throw domainError("PERMISSION_DENIED", "Private HTTP targets are not allowed");
  }
  try {
    const addresses = await resolveHost(hostname, { all: true, verbatim: true });
    if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
      throw domainError("PERMISSION_DENIED", "HTTP target resolves to a private address");
    }
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error) {
      throw domainError("INTERNAL", "HTTP target DNS lookup failed", true);
    }
    throw error;
  }
  return url;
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
  fetch?: typeof globalThis.fetch;
}

export class HttpCapability {
  constructor(private readonly dependencies: HttpCapabilityDependencies = {}) {}

  async fetch(input: unknown, signal?: AbortSignal): Promise<HttpFetchResult> {
    const request = NativeHttpFetchParamsSchema.parse(input);
    const url = await assertPublicUrl(request.url, this.dependencies.resolveHost);
    const timeout = AbortSignal.timeout(30_000);
    const response = await (this.dependencies.fetch ?? globalThis.fetch)(url, {
      redirect: "manual",
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    });
    if (response.status >= 300 && response.status < 400) {
      throw domainError("PERMISSION_DENIED", "HTTP redirects are not allowed");
    }
    const bytes = await readLimited(response, request.maxBytes ?? DEFAULT_MAX_BYTES);
    return {
      ok: response.ok,
      status: response.status,
      url: url.toString(),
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
          return { ok: false as const, error: errorMessage(error) };
        }
      }),
    );
    return { results };
  }
}
