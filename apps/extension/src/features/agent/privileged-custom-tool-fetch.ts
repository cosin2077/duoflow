import {
  type DomainError,
  DomainErrorCodeSchema,
  domainError,
  isImageToolObservation,
  MAX_IMAGE_OBSERVATION_BYTES,
  type RunId,
} from "@web-assist/contracts";
import { z } from "zod";

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const DEFAULT_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const GRANT_TTL_MS = 5 * 60_000;
const MAX_OBSERVATION_CHARS = 200_000;
const MAX_PENDING_FETCHES_PER_GRANT = 20;
export const PRIVILEGED_CUSTOM_TOOL_FETCH_MESSAGE = "web-assist.custom-tool.fetch";
export const PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE = "web-assist.custom-tool.fetch.cancel";
export const PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE = "web-assist.custom-tool.file";
export const PRIVILEGED_CUSTOM_TOOL_RESULT_MESSAGE = "web-assist.custom-tool.result";

const HeaderSchema = z.tuple([z.string().trim().min(1).max(256), z.string().max(8_192)]);
const FetchMessageSchema = z
  .object({
    type: z.literal(PRIVILEGED_CUSTOM_TOOL_FETCH_MESSAGE),
    token: z.string().min(1).max(128),
    requestId: z.string().min(1).max(128).optional(),
    request: z
      .object({
        url: z.string().url().max(8_000),
        method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
        headers: z.array(HeaderSchema).max(64).default([]),
        body: z
          .object({
            encoding: z.enum(["utf8", "base64"]),
            data: z.string().max(Math.ceil((MAX_REQUEST_BYTES * 4) / 3) + 8),
          })
          .strict()
          .optional(),
        maxBytes: z
          .number()
          .int()
          .positive()
          .max(MAX_RESPONSE_BYTES)
          .default(DEFAULT_RESPONSE_BYTES),
        timeoutMs: z.number().int().min(100).max(MAX_TIMEOUT_MS).default(DEFAULT_TIMEOUT_MS),
      })
      .strict(),
  })
  .strict();
const FetchCancelMessageSchema = z
  .object({
    type: z.literal(PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE),
    token: z.string().min(1).max(128),
    requestId: z.string().min(1).max(128),
  })
  .strict();
const ResultMessageSchema = z
  .object({
    type: z.literal(PRIVILEGED_CUSTOM_TOOL_RESULT_MESSAGE),
    token: z.string().min(1).max(128),
    result: z.discriminatedUnion("ok", [
      z
        .object({
          ok: z.literal(true),
          observation: z
            .string()
            .max(MAX_IMAGE_OBSERVATION_BYTES)
            .refine(
              (value) => value.length <= MAX_OBSERVATION_CHARS || isImageToolObservation(value),
              "普通工具返回值超过200000字符或图片资产无效",
            ),
        })
        .strict(),
      z
        .object({
          ok: z.literal(false),
          error: z
            .object({
              code: z.string().max(64).optional(),
              message: z.string().min(1).max(8_192),
            })
            .strict(),
        })
        .strict(),
    ]),
  })
  .strict();

export interface PrivilegedCustomToolFetchTarget {
  tabId: number;
  frameId: number;
  chromeDocumentId: string;
  origin: string;
}

interface Grant {
  connectOrigins: ReadonlySet<string>;
  controller: AbortController;
  expiresAt: number;
  rejectResult(error: DomainError): void;
  resolveResult(result: { observation: string }): void;
  settled: boolean;
  requests: Map<string, AbortController>;
  runId: RunId;
  conversationId?: string;
  fileReads: Map<string, Promise<{ bytes: Uint8Array; file: Record<string, unknown> }>>;
  signal?: AbortSignal;
  signalListener?: () => void;
  target: PrivilegedCustomToolFetchTarget;
}

export interface PrivilegedCustomToolFetchGrant {
  result: Promise<{ observation: string }>;
  token: string;
  revoke(): void;
}

export interface PrivilegedCustomToolFetchGrantIssuer {
  issue(input: {
    runId: RunId;
    conversationId?: string;
    target: PrivilegedCustomToolFetchTarget;
    connectOrigins: string[];
    signal?: AbortSignal;
  }): PrivilegedCustomToolFetchGrant;
}

type FetchSuccess = {
  ok: true;
  response: {
    body: { encoding: "base64"; data: string };
    headers: [string, string][];
    status: number;
    statusText: string;
    url: string;
  };
};
type FetchFailure = { ok: false; error: DomainError };
export type PrivilegedCustomToolFetchResult = FetchSuccess | FetchFailure;
type ResultAcknowledgement = { ok: true } | FetchFailure;

interface BrokerOptions {
  extensionId: string;
  statFile?(
    target: { fileRef?: string; path?: string },
    conversationId: string,
    origin: string,
    signal: AbortSignal,
  ): Promise<unknown>;
  readFile?(
    target: { fileRef?: string; path?: string },
    conversationId: string,
    origin: string,
    signal: AbortSignal,
  ): Promise<{ bytes: Uint8Array; file: Record<string, unknown> }>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
}

function failure(error: DomainError): FetchFailure {
  return { ok: false, error };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function requestBody(
  method: string,
  body: { encoding: "utf8" | "base64"; data: string } | undefined,
): BodyInit | undefined {
  if (body === undefined) return undefined;
  if (method === "GET" || method === "HEAD") {
    throw domainError("INVALID_MESSAGE", `${method} requests cannot include a body`);
  }
  const value =
    body.encoding === "utf8" ? new TextEncoder().encode(body.data) : base64ToBytes(body.data);
  if (value.byteLength > MAX_REQUEST_BYTES) {
    throw domainError("QUOTA_EXCEEDED", "Custom tool request body exceeds 2 MiB");
  }
  return body.encoding === "utf8" ? body.data : value;
}

function requestHeaders(entries: [string, string][]): Headers {
  const headers = new Headers();
  for (const [name, value] of entries) {
    const normalized = name.toLowerCase();
    if (
      ["cookie", "host", "origin", "referer"].includes(normalized) ||
      normalized.startsWith("proxy-") ||
      normalized.startsWith("sec-")
    ) {
      throw domainError("PERMISSION_DENIED", `Custom tool cannot set the ${name} header`);
    }
    headers.append(name, value);
  }
  return headers;
}

function senderMatches(
  extensionId: string,
  sender: chrome.runtime.MessageSender,
  target: PrivilegedCustomToolFetchTarget,
): boolean {
  return (
    sender.id === extensionId &&
    sender.tab?.id === target.tabId &&
    sender.frameId === target.frameId &&
    sender.documentId === target.chromeDocumentId &&
    sender.origin === target.origin
  );
}

export class PrivilegedCustomToolFetchBroker implements PrivilegedCustomToolFetchGrantIssuer {
  private readonly grants = new Map<string, Grant>();
  private readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  private readonly now: () => number;

  constructor(private readonly options: BrokerOptions) {
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  issue({
    runId,
    conversationId,
    target,
    connectOrigins,
    signal,
  }: {
    runId: RunId;
    conversationId?: string;
    target: PrivilegedCustomToolFetchTarget;
    connectOrigins: string[];
    signal?: AbortSignal;
  }): PrivilegedCustomToolFetchGrant {
    const token = crypto.randomUUID();
    const controller = new AbortController();
    const revoke = () => this.revoke(token);
    let rejectResult: (error: DomainError) => void = () => undefined;
    let resolveResult: (result: { observation: string }) => void = () => undefined;
    const result = new Promise<{ observation: string }>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    void result.catch(() => undefined);
    const grant: Grant = {
      runId,
      ...(conversationId ? { conversationId } : {}),
      fileReads: new Map(),
      target: { ...target },
      connectOrigins: new Set(connectOrigins),
      controller,
      expiresAt: this.now() + GRANT_TTL_MS,
      rejectResult,
      resolveResult,
      settled: false,
      requests: new Map(),
      ...(signal === undefined ? {} : { signal, signalListener: revoke }),
    };
    this.grants.set(token, grant);
    if (signal !== undefined) {
      signal.addEventListener("abort", revoke, { once: true });
      if (signal.aborted) revoke();
    }
    return { token, result, revoke };
  }

  async handleMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): Promise<
    | PrivilegedCustomToolFetchResult
    | ResultAcknowledgement
    | { ok: true; value: unknown }
    | undefined
  > {
    if (
      typeof message !== "object" ||
      message === null ||
      !("type" in message) ||
      (![
        PRIVILEGED_CUSTOM_TOOL_FETCH_MESSAGE,
        PRIVILEGED_CUSTOM_TOOL_RESULT_MESSAGE,
        PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE,
      ].includes(String(message.type)) &&
        message.type !== PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE)
    ) {
      return undefined;
    }
    if (message.type === PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE) {
      const parsed = z
        .object({
          type: z.literal(PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE),
          token: z.string().min(1).max(128),
          fileRef: z.string().min(1).max(4096).optional(),
          path: z.string().min(1).max(1024).optional(),
          action: z.enum(["read", "stat"]).default("read"),
          offset: z.number().int().nonnegative(),
          limit: z.number().int().min(1).max(262144),
          release: z.boolean().default(false),
        })
        .strict()
        .refine((args) => Boolean(args.fileRef) !== Boolean(args.path))
        .safeParse(message);
      if (!parsed.success) return failure(domainError("INVALID_MESSAGE", "原件分块请求无效"));
      const grant = this.grants.get(parsed.data.token);
      if (
        !grant ||
        grant.expiresAt <= this.now() ||
        !grant.conversationId ||
        !this.options.readFile
      )
        return failure(domainError("PERMISSION_DENIED", "原件读取授权不存在或已失效"));
      if (!senderMatches(this.options.extensionId, sender, grant.target))
        return failure(domainError("STALE_TARGET", "原件读取文档已变化"));
      const target = {
        ...(parsed.data.fileRef
          ? { fileRef: parsed.data.fileRef }
          : { path: parsed.data.path as string }),
      };
      const cacheKey = parsed.data.fileRef
        ? `ref:${parsed.data.fileRef}`
        : `path:${parsed.data.path}`;
      if (parsed.data.action === "stat") {
        if (!this.options.statFile)
          return failure(domainError("PERMISSION_DENIED", "文件stat不可用"));
        try {
          const value = await this.options.statFile(
            target,
            grant.conversationId,
            grant.target.origin,
            grant.controller.signal,
          );
          grant.controller.signal.throwIfAborted();
          if (this.grants.get(parsed.data.token) !== grant || grant.expiresAt <= this.now())
            throw domainError("PERMISSION_DENIED", "文件授权已失效");
          return { ok: true, value };
        } catch {
          return failure(domainError("PERMISSION_DENIED", "文件stat不可读或授权已失效"));
        }
      }
      let pending = grant.fileReads.get(cacheKey);
      try {
        if (!pending) {
          if (grant.fileReads.size >= 2)
            throw domainError("QUOTA_EXCEEDED", "最多同时读取两份文件原件");
          pending = this.options.readFile(
            target,
            grant.conversationId,
            grant.target.origin,
            grant.controller.signal,
          );
          grant.fileReads.set(cacheKey, pending);
        }
        const source = await pending;
        grant.controller.signal.throwIfAborted();
        if (grant.expiresAt <= this.now() || this.grants.get(parsed.data.token) !== grant)
          throw domainError("PERMISSION_DENIED", "读取期间原件授权已失效");
        if (
          source.bytes.byteLength > 30 * 1024 * 1024 ||
          parsed.data.offset > source.bytes.byteLength
        )
          throw domainError("QUOTA_EXCEEDED", "原件大小或offset无效");
        const bytes = source.bytes.subarray(
          parsed.data.offset,
          parsed.data.offset + parsed.data.limit,
        );
        if (parsed.data.release) grant.fileReads.delete(cacheKey);
        return {
          ok: true,
          value: {
            base64: bytesToBase64(bytes),
            file: source.file,
            bytes: source.bytes.byteLength,
            offset: parsed.data.offset,
            nextOffset: parsed.data.offset + bytes.byteLength,
            complete: parsed.data.offset + bytes.byteLength === source.bytes.byteLength,
          },
        };
      } catch {
        if (grant.fileReads.get(cacheKey) === pending) grant.fileReads.delete(cacheKey);
        return failure(domainError("PERMISSION_DENIED", "文件原件不可读或授权已失效"));
      }
    }
    if (message.type === PRIVILEGED_CUSTOM_TOOL_RESULT_MESSAGE) {
      return this.handleResultMessage(message, sender);
    }
    if (message.type === PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE) {
      return this.handleCancelMessage(message, sender);
    }
    const parsed = FetchMessageSchema.safeParse(message);
    if (!parsed.success) {
      return failure(domainError("INVALID_MESSAGE", "Invalid custom tool fetch request"));
    }
    const grant = this.grants.get(parsed.data.token);
    if (grant === undefined || grant.expiresAt <= this.now()) {
      if (grant !== undefined) this.revoke(parsed.data.token);
      return failure(domainError("PERMISSION_DENIED", "Custom tool network grant is unavailable"));
    }
    if (!senderMatches(this.options.extensionId, sender, grant.target)) {
      return failure(domainError("STALE_TARGET", "Custom tool network grant target changed"));
    }
    const requestOrigin = new URL(parsed.data.request.url).origin;
    if (!grant.connectOrigins.has(requestOrigin)) {
      return failure(domainError("PERMISSION_DENIED", "Custom tool origin was not approved"));
    }

    if (grant.requests.size >= MAX_PENDING_FETCHES_PER_GRANT) {
      return failure(domainError("QUOTA_EXCEEDED", "Too many concurrent custom tool requests"));
    }
    const requestId = parsed.data.requestId ?? crypto.randomUUID();
    if (grant.requests.has(requestId)) {
      return failure(domainError("INVALID_MESSAGE", "Duplicate custom tool request id"));
    }
    const requestController = new AbortController();
    grant.requests.set(requestId, requestController);

    try {
      const body = requestBody(parsed.data.request.method, parsed.data.request.body);
      const timeoutMs = Math.min(
        parsed.data.request.timeoutMs,
        Math.max(100, grant.expiresAt - this.now()),
      );
      const response = await this.fetch(parsed.data.request.url, {
        method: parsed.data.request.method,
        headers: requestHeaders(parsed.data.request.headers),
        ...(body === undefined ? {} : { body }),
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([
          grant.controller.signal,
          requestController.signal,
          AbortSignal.timeout(timeoutMs),
        ]),
      });
      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > parsed.data.request.maxBytes) {
        return failure(domainError("QUOTA_EXCEEDED", "Custom tool response exceeds its limit"));
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > parsed.data.request.maxBytes) {
        return failure(domainError("QUOTA_EXCEEDED", "Custom tool response exceeds its limit"));
      }
      return {
        ok: true,
        response: {
          body: { encoding: "base64", data: bytesToBase64(bytes) },
          headers: [...response.headers.entries()],
          status: response.status,
          statusText: response.statusText,
          url: response.url,
        },
      };
    } catch (error) {
      if (grant.controller.signal.aborted) {
        return failure(domainError("PERMISSION_DENIED", "Custom tool network grant was revoked"));
      }
      if (requestController.signal.aborted) {
        return failure(domainError("ABORTED", "Custom tool network request was aborted"));
      }
      if (error instanceof DOMException && error.name === "TimeoutError") {
        return failure(domainError("TOOL_TIMEOUT", "Custom tool network request timed out", true));
      }
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        "message" in error &&
        "retryable" in error
      ) {
        return failure(error as DomainError);
      }
      return failure(domainError("INTERNAL", "Custom tool network request failed", true));
    } finally {
      if (grant.requests.get(requestId) === requestController) grant.requests.delete(requestId);
    }
  }

  private handleCancelMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): ResultAcknowledgement {
    const parsed = FetchCancelMessageSchema.safeParse(message);
    if (!parsed.success)
      return failure(domainError("INVALID_MESSAGE", "Invalid fetch cancel request"));
    const grant = this.grants.get(parsed.data.token);
    if (grant === undefined || grant.expiresAt <= this.now()) {
      if (grant !== undefined) this.revoke(parsed.data.token);
      return failure(domainError("PERMISSION_DENIED", "Custom tool network grant is unavailable"));
    }
    if (!senderMatches(this.options.extensionId, sender, grant.target)) {
      return failure(domainError("STALE_TARGET", "Custom tool network grant target changed"));
    }
    const request = grant.requests.get(parsed.data.requestId);
    if (request) request.abort(new DOMException("Custom tool request aborted", "AbortError"));
    return { ok: true };
  }

  private handleResultMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): ResultAcknowledgement {
    const parsed = ResultMessageSchema.safeParse(message);
    if (!parsed.success) {
      return failure(domainError("INVALID_MESSAGE", "Invalid custom tool result"));
    }
    const grant = this.grants.get(parsed.data.token);
    if (grant === undefined || grant.expiresAt <= this.now() || grant.settled) {
      if (grant !== undefined && grant.expiresAt <= this.now()) this.revoke(parsed.data.token);
      return failure(domainError("PERMISSION_DENIED", "Custom tool result grant is unavailable"));
    }
    if (!senderMatches(this.options.extensionId, sender, grant.target)) {
      return failure(domainError("STALE_TARGET", "Custom tool result grant target changed"));
    }
    grant.settled = true;
    if (parsed.data.result.ok) {
      grant.resolveResult({ observation: parsed.data.result.observation });
    } else {
      const code = DomainErrorCodeSchema.safeParse(parsed.data.result.error.code);
      grant.rejectResult(
        domainError(code.success ? code.data : "INTERNAL", parsed.data.result.error.message, false),
      );
    }
    return { ok: true };
  }

  revoke(token: string): boolean {
    const grant = this.grants.get(token);
    if (grant === undefined) return false;
    this.grants.delete(token);
    if (grant.signal !== undefined && grant.signalListener !== undefined) {
      grant.signal.removeEventListener("abort", grant.signalListener);
    }
    if (!grant.settled) {
      grant.settled = true;
      grant.rejectResult(domainError("PERMISSION_DENIED", "Custom tool grant was revoked"));
    }
    for (const request of grant.requests.values()) {
      request.abort(new DOMException("Custom tool grant revoked", "AbortError"));
    }
    grant.requests.clear();
    grant.fileReads.clear();
    grant.controller.abort(new DOMException("Custom tool grant revoked", "AbortError"));
    return true;
  }

  revokeRun(runId: RunId): number {
    const tokens = [...this.grants]
      .filter(([, grant]) => grant.runId === runId)
      .map(([token]) => token);
    for (const token of tokens) this.revoke(token);
    return tokens.length;
  }

  revokeAll(): number {
    const tokens = [...this.grants.keys()];
    for (const token of tokens) this.revoke(token);
    return tokens.length;
  }
}
