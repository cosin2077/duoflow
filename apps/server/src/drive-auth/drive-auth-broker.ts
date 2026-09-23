import { randomBytes } from "node:crypto";
import { z } from "zod";

export type DriveAuthScope = "drive.file" | "drive";
export type DriveAuthStatus = "pending" | "completed" | "failed";

/** Common OAuth token fields. Unknown provider fields are stripped. */
const DriveAuthTokenFieldsSchema = z.object({
  access_token: z.string().min(1),
  token_type: z
    .string()
    .min(1)
    .refine((value) => value.toLowerCase() === "bearer", "token_type 必须是 Bearer"),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
});

/** First authorization/exchange must prove the exact granted scope. */
export const DriveAuthTokenSchema = DriveAuthTokenFieldsSchema.extend({
  scope: z.string().min(1),
});
export type DriveAuthToken = z.infer<typeof DriveAuthTokenSchema>;

/** OAuth refresh responses may omit scope; the caller can inherit its verified connection scope. */
export const DriveAuthRefreshTokenSchema = DriveAuthTokenFieldsSchema.extend({
  scope: z.string().min(1).optional(),
});
export type DriveAuthRefreshToken = z.infer<typeof DriveAuthRefreshTokenSchema>;

export interface DriveAuthStartResult {
  readonly state: string;
  readonly authorizeUrl: string;
  readonly scope: string;
  readonly expiresAt: number;
}

export type DriveAuthPollResult =
  | { readonly status: "pending" }
  | { readonly status: "completed"; readonly token: DriveAuthToken }
  | { readonly status: "failed"; readonly error: string };

export interface DriveAuthBrokerOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly clientId: string;
  readonly fetchImpl?: typeof fetch;
  readonly randomState?: () => string;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly timeoutMs?: number;
}

export interface DriveAuthBrokerLike {
  start(owner: string, scope: string): Promise<DriveAuthStartResult>;
  complete(state: string, handoffCode: string): Promise<void>;
  fail(state: string): void;
  poll(owner: string, state: string): Promise<DriveAuthPollResult>;
  refresh(owner: string, scope: string, refreshToken: string): Promise<DriveAuthRefreshToken>;
}

interface PendingAuthorization {
  readonly owner: string;
  readonly scope: DriveAuthScope;
  readonly createdAt: number;
  readonly expiresAt: number;
  handoffCode?: string;
  exchangePromise?: Promise<void>;
  status: DriveAuthStatus;
  token?: DriveAuthToken;
  error?: string;
}

const SCOPES = Object.freeze({
  "drive.file": "https://www.googleapis.com/auth/drive.file",
  drive: "https://www.googleapis.com/auth/drive",
} satisfies Record<DriveAuthScope, string>);
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const STATE_MIN_LENGTH = 43;
const MAX_CODE_LENGTH = 8192;
const MAX_RESPONSE_BYTES = 64 * 1024;

export class DriveAuthBrokerError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 502) {
    super(message);
    this.name = "DriveAuthBrokerError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function randomState(): string {
  return randomBytes(32).toString("base64url");
}

function normalizeScope(scope: string): DriveAuthScope {
  if (scope === "drive.file" || scope === "drive") return scope;
  throw new DriveAuthBrokerError("DRIVE_AUTH_SCOPE_INVALID", "Drive OAuth scope 无效", 400);
}

function expectedScope(scope: DriveAuthScope): string {
  return SCOPES[scope];
}

function tokenScopeMatches(token: DriveAuthToken, scope: DriveAuthScope): boolean {
  const scopes = token.scope.trim().split(/\s+/).filter(Boolean);
  return scopes.length === 1 && scopes[0] === expectedScope(scope);
}

function bodyRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function readResponseText(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new Error("response read aborted"));
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    const textPromise = response.text();
    let text: string;
    try {
      text = await Promise.race([textPromise, abortPromise]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_RESPONSE_TOO_LARGE",
        "Drive OAuth 服务响应过大",
        502,
      );
    }
    return text;
  }
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error("response read aborted"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  const read = async (): Promise<string> => {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        throw new DriveAuthBrokerError(
          "DRIVE_AUTH_RESPONSE_TOO_LARGE",
          "Drive OAuth 服务响应过大",
          502,
        );
      }
      chunks.push(decoder.decode(part.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  };
  try {
    return await Promise.race([read(), abortPromise]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    if (typeof reader.cancel === "function") await Promise.resolve(reader.cancel()).catch(() => {});
    if (typeof reader.releaseLock === "function") {
      try {
        reader.releaseLock();
      } catch {}
    }
  }
}

async function readJsonWithAbort(response: Response, signal: AbortSignal): Promise<unknown> {
  const read =
    response.body?.getReader || typeof response.text === "function"
      ? readResponseText(response, signal).then((text) => JSON.parse(text) as unknown)
      : response.json();
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error("response read aborted"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([read, abortPromise]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export class DriveAuthBroker implements DriveAuthBrokerLike {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly randomState: () => string;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly timeoutMs: number;
  private readonly allowInjectedShortState: boolean;
  private readonly baseUrl: string;
  private readonly transactions = new Map<string, PendingAuthorization>();
  private readonly reservedStates = new Set<string>();

  constructor(private readonly options: DriveAuthBrokerOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.randomState = options.randomState ?? randomState;
    this.allowInjectedShortState = options.randomState !== undefined;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs < 30_000)
      throw new RangeError("ttlMs must be at least 30000");
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1)
      throw new RangeError("maxEntries must be positive");
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1_000 || this.timeoutMs > 60_000) {
      throw new RangeError("timeoutMs must be between 1000 and 60000");
    }
    try {
      const parsed = new URL(options.baseUrl);
      if (
        !/^https?:$/.test(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash
      )
        throw new Error("invalid URL");
      this.baseUrl = parsed.toString().replace(/\/$/, "");
    } catch {
      throw new DriveAuthBrokerError("DRIVE_AUTH_CONFIG_INVALID", "Drive OAuth 服务地址无效", 500);
    }
    if (!options.apiKey.trim() || !options.clientId.trim()) {
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_CONFIG_INVALID",
        "Drive OAuth 服务配置不完整",
        500,
      );
    }
  }

  get configured(): boolean {
    return Boolean(
      this.options.baseUrl.trim() && this.options.apiKey.trim() && this.options.clientId.trim(),
    );
  }

  async start(owner: string, scopeInput: string): Promise<DriveAuthStartResult> {
    const scope = normalizeScope(scopeInput);
    const normalizedOwner = this.requireOwner(owner);
    this.removeExpired();
    if (this.transactions.size + this.reservedStates.size >= this.maxEntries)
      throw new DriveAuthBrokerError("DRIVE_AUTH_BUSY", "授权请求过多，请稍后重试", 503);
    const state = this.createUniqueState();
    this.reservedStates.add(state);
    try {
      const response = await this.request("/oauth/google/handoff/start", {
        client_id: this.options.clientId,
        scope,
        state,
      });
      const body = bodyRecord(response.body);
      const returnedState = typeof body.state === "string" ? body.state : "";
      const authorizeUrl = typeof body.authorize_url === "string" ? body.authorize_url : "";
      const returnedScope = typeof body.scope === "string" ? body.scope : undefined;
      const expiresAt = Number(body.expires_at);
      const now = this.now();
      if (
        returnedState !== state ||
        !this.isGoogleAuthorizeUrl(authorizeUrl, expectedScope(scope)) ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= now
      ) {
        throw new DriveAuthBrokerError(
          "DRIVE_AUTH_RESPONSE_INVALID",
          "Drive OAuth 服务返回格式无效",
        );
      }
      if (returnedScope !== undefined && returnedScope !== expectedScope(scope)) {
        throw new DriveAuthBrokerError(
          "DRIVE_AUTH_SCOPE_MISMATCH",
          "Drive OAuth 服务返回了不匹配的权限",
        );
      }
      // 当前已部署的 drive-auth handoff 响应没有顶层 scope；授权 URL
      // 必须携带本次请求的精确 scope。若服务返回 scope，也必须一致。
      const selectedScope = returnedScope ?? expectedScope(scope);
      const transaction: PendingAuthorization = {
        owner: normalizedOwner,
        scope,
        createdAt: now,
        expiresAt: Math.min(expiresAt, now + this.ttlMs),
        status: "pending",
      };
      this.transactions.set(state, transaction);
      return {
        state,
        authorizeUrl,
        scope: selectedScope,
        expiresAt: Math.min(expiresAt, now + this.ttlMs),
      };
    } finally {
      this.reservedStates.delete(state);
    }
  }

  async complete(stateInput: string, handoffCodeInput: string): Promise<void> {
    const state = this.normalizeState(stateInput);
    this.removeExpired();
    const tx = this.transactions.get(state);
    if (!tx)
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_TRANSACTION_MISSING",
        "授权请求不存在或已过期",
        404,
      );
    if (tx.status !== "pending")
      throw new DriveAuthBrokerError("DRIVE_AUTH_TRANSACTION_REPLAYED", "授权请求已处理", 409);
    const handoffCode = String(handoffCodeInput || "").trim();
    if (!handoffCode || handoffCode.length > MAX_CODE_LENGTH)
      throw new DriveAuthBrokerError("DRIVE_AUTH_CALLBACK_INVALID", "授权回调无效", 400);
    if (tx.handoffCode !== undefined && tx.handoffCode !== handoffCode)
      throw new DriveAuthBrokerError("DRIVE_AUTH_CALLBACK_REPLAYED", "授权回调已处理", 409);
    tx.handoffCode = handoffCode;
    try {
      await this.exchangePending(tx);
    } catch (error) {
      this.markFailed(tx, error);
      throw error;
    }
  }

  fail(stateInput: string): void {
    const state = this.normalizeState(stateInput);
    this.removeExpired();
    const tx = this.transactions.get(state);
    if (!tx)
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_TRANSACTION_MISSING",
        "授权请求不存在或已过期",
        404,
      );
    if (tx.status === "completed") return;
    tx.status = "failed";
    tx.error = "Google Drive 授权未完成";
    delete tx.handoffCode;
  }

  async poll(owner: string, stateInput: string): Promise<DriveAuthPollResult> {
    const state = this.normalizeState(stateInput);
    const tx = this.getOwned(owner, state);
    const initial = this.consumeTerminal(state, tx);
    if (initial) return initial;
    if (tx.handoffCode) {
      try {
        await this.exchangePending(tx);
      } catch (error) {
        this.markFailed(tx, error);
      }
    }
    const terminal = this.consumeTerminal(state, tx);
    if (terminal) return terminal;
    return { status: "pending" };
  }

  async refresh(
    owner: string,
    scopeInput: string,
    refreshToken: string,
  ): Promise<DriveAuthRefreshToken> {
    this.requireOwner(owner);
    const scope = normalizeScope(scopeInput);
    if (
      typeof refreshToken !== "string" ||
      !refreshToken.trim() ||
      refreshToken.length > MAX_CODE_LENGTH
    )
      throw new DriveAuthBrokerError("DRIVE_AUTH_REFRESH_INVALID", "refresh token 无效", 400);
    const response = await this.request(
      "/oauth/google/refresh",
      {
        client_id: this.options.clientId,
        scope,
        refresh_token: refreshToken,
      },
      "refresh",
    );
    if (response.status === 202)
      throw new DriveAuthBrokerError("DRIVE_AUTH_REFRESH_PENDING", "Drive 刷新仍在处理中", 503);
    const token = this.parseRefreshToken(bodyRecord(response.body), scope);
    return token;
  }

  private requireOwner(owner: string): string {
    const normalized = String(owner || "").trim();
    if (!normalized || normalized.length > 256)
      throw new DriveAuthBrokerError("DRIVE_AUTH_OWNER_INVALID", "Server 用户无效", 400);
    return normalized;
  }

  private getOwned(owner: string, stateInput: string): PendingAuthorization {
    const normalizedOwner = this.requireOwner(owner);
    const state = this.normalizeState(stateInput);
    this.removeExpired();
    const tx = this.transactions.get(state);
    if (!tx)
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_TRANSACTION_MISSING",
        "授权请求不存在或已过期",
        404,
      );
    if (tx.owner !== normalizedOwner)
      throw new DriveAuthBrokerError("DRIVE_AUTH_FORBIDDEN", "授权请求不属于当前用户", 403);
    return tx;
  }

  private normalizeState(stateInput: string): string {
    const state = String(stateInput || "");
    const minLength = this.allowInjectedShortState ? 1 : STATE_MIN_LENGTH;
    if (state.length < minLength || state.length > 256)
      throw new DriveAuthBrokerError("DRIVE_AUTH_STATE_INVALID", "授权状态无效", 400);
    return state;
  }

  private createUniqueState(): string {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const value = String(this.randomState() || "");
      const minLength = this.allowInjectedShortState ? 1 : STATE_MIN_LENGTH;
      if (
        value.length >= minLength &&
        value.length <= 256 &&
        !this.transactions.has(value) &&
        !this.reservedStates.has(value)
      )
        return value;
    }
    throw new DriveAuthBrokerError("DRIVE_AUTH_RANDOM_UNAVAILABLE", "无法生成安全授权状态", 503);
  }

  private exchangePending(tx: PendingAuthorization): Promise<void> {
    if (tx.exchangePromise) return tx.exchangePromise;
    const promise = this.performExchange(tx).finally(() => {
      if (tx.exchangePromise === promise) delete tx.exchangePromise;
    });
    tx.exchangePromise = promise;
    return promise;
  }

  private async performExchange(tx: PendingAuthorization): Promise<void> {
    if (!tx.handoffCode) return;
    this.assertTransactionActive(tx);
    const response = await this.request("/oauth/google/handoff/exchange", {
      handoff_code: tx.handoffCode,
      client_id: this.options.clientId,
      scope: tx.scope,
    });
    // 回调失败可能与兑换请求并发到达；失败状态一旦落盘，不再让迟到的 token 复活事务。
    if (tx.status !== "pending" || !tx.handoffCode) return;
    this.assertTransactionActive(tx);
    if (response.status === 202) return;
    try {
      this.applyToken(tx, bodyRecord(response.body));
    } catch (error) {
      tx.status = "failed";
      tx.error = error instanceof DriveAuthBrokerError ? error.message : "授权响应无效";
      throw error;
    }
  }

  private assertTransactionActive(tx: PendingAuthorization): void {
    if (this.now() >= tx.expiresAt) {
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_TRANSACTION_EXPIRED",
        "授权请求已过期，请重新授权",
        410,
      );
    }
  }

  private applyToken(tx: PendingAuthorization, body: Record<string, unknown>): void {
    const tokenBody = body.token && typeof body.token === "object" ? bodyRecord(body.token) : body;
    const token = this.parseToken(tokenBody, tx.scope);
    tx.status = "completed";
    tx.token = token;
    delete tx.handoffCode;
  }

  private parseToken(body: Record<string, unknown>, scope: DriveAuthScope): DriveAuthToken {
    const result = DriveAuthTokenSchema.safeParse(body);
    if (!result.success)
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_RESPONSE_INVALID",
        "Drive OAuth 服务返回的 token 无效",
      );
    if (!tokenScopeMatches(result.data, scope))
      throw new DriveAuthBrokerError("DRIVE_AUTH_SCOPE_MISMATCH", "Drive OAuth token 权限不匹配");
    return result.data;
  }

  private parseRefreshToken(
    body: Record<string, unknown>,
    scope: DriveAuthScope,
  ): DriveAuthRefreshToken {
    const result = DriveAuthRefreshTokenSchema.safeParse(body);
    if (!result.success)
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_RESPONSE_INVALID",
        "Drive OAuth 服务返回的刷新 token 无效",
      );
    if (result.data.scope !== undefined && !tokenScopeMatches(result.data as DriveAuthToken, scope))
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_SCOPE_MISMATCH",
        "Drive OAuth 刷新 token 权限不匹配",
      );
    // Google may omit `scope` on refresh when it is unchanged. Reattach the
    // already verified requested scope so every BFF response has one stable
    // scope contract for the userscript.
    return result.data.scope === undefined
      ? { ...result.data, scope: expectedScope(scope) }
      : result.data;
  }

  private markFailed(tx: PendingAuthorization, error: unknown): void {
    tx.status = "failed";
    tx.error = error instanceof DriveAuthBrokerError ? error.message : "Drive OAuth 授权失败";
  }

  private consumeTerminal(
    state: string,
    tx: PendingAuthorization,
  ): DriveAuthPollResult | undefined {
    if (this.transactions.get(state) !== tx) {
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_TRANSACTION_MISSING",
        "授权请求不存在或已过期",
        404,
      );
    }
    if (this.now() >= tx.expiresAt) {
      this.transactions.delete(state);
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_TRANSACTION_EXPIRED",
        "授权请求已过期，请重新授权",
        410,
      );
    }
    if (tx.status === "completed" && tx.token) {
      this.transactions.delete(state);
      return { status: "completed", token: tx.token };
    }
    if (tx.status === "failed") {
      const error = tx.error || "授权失败";
      this.transactions.delete(state);
      return { status: "failed", error };
    }
    return undefined;
  }

  private async request(
    pathname: string,
    body: Record<string, unknown>,
    operation: "generic" | "refresh" = "generic",
  ): Promise<{ status: number; body: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.options.apiKey}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
          redirect: "error",
          signal: controller.signal,
        });
      } catch {
        throw new DriveAuthBrokerError(
          controller.signal.aborted ? "DRIVE_AUTH_TIMEOUT" : "DRIVE_AUTH_NETWORK",
          controller.signal.aborted ? "Drive OAuth 服务请求超时" : "Drive OAuth 服务网络连接失败",
          503,
        );
      }
      let parsed: unknown = {};
      try {
        parsed = await readJsonWithAbort(response, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) {
          throw new DriveAuthBrokerError("DRIVE_AUTH_TIMEOUT", "Drive OAuth 服务请求超时", 503);
        }
        if (error instanceof DriveAuthBrokerError) throw error;
      }
      if (response.status < 200 || response.status >= 300) {
        const downstreamError = bodyRecord(parsed).error;
        if (
          operation === "refresh" &&
          (downstreamError === "authorization_failed" || downstreamError === "invalid_grant")
        ) {
          throw new DriveAuthBrokerError(
            "DRIVE_AUTH_REAUTH_REQUIRED",
            "Drive OAuth 刷新凭据已失效，请重新授权",
            502,
          );
        }
        if (downstreamError === "scope_not_allowed") {
          throw new DriveAuthBrokerError(
            "DRIVE_AUTH_SCOPE_NOT_ALLOWED",
            "当前 Drive OAuth 客户端未允许所请求权限",
            403,
          );
        }
        if (downstreamError === "handoff_not_configured") {
          throw new DriveAuthBrokerError(
            "DRIVE_AUTH_HANDOFF_NOT_CONFIGURED",
            "Drive OAuth 托管回调尚未配置",
            503,
          );
        }
        throw new DriveAuthBrokerError(
          "DRIVE_AUTH_REQUEST_FAILED",
          "Drive OAuth 服务请求失败",
          response.status === 401 || response.status === 429 ? 503 : 502,
        );
      }
      return { status: response.status, body: parsed };
    } finally {
      clearTimeout(timer);
    }
  }

  private isGoogleAuthorizeUrl(value: string, expectedScope?: string): boolean {
    try {
      const parsed = new URL(value);
      const scopes = parsed.searchParams.getAll("scope");
      return (
        parsed.protocol === "https:" &&
        parsed.origin === "https://accounts.google.com" &&
        parsed.pathname === "/o/oauth2/v2/auth" &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash &&
        (!expectedScope || (scopes.length === 1 && scopes[0] === expectedScope))
      );
    } catch {
      return false;
    }
  }

  private removeExpired(): void {
    const now = this.now();
    for (const [state, tx] of this.transactions)
      if (tx.expiresAt <= now) this.transactions.delete(state);
  }
}
