import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

export const DriveAuthRecordSchema = z
  .object({
    clientId: z.string().min(1),
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1).optional(),
    expiresAt: z.number().int().nonnegative(),
    scope: z.string().min(1),
  })
  .strict();

export type DriveAuthRecord = z.infer<typeof DriveAuthRecordSchema>;

export const DrivePendingAuthRecordSchema = z
  .object({
    clientId: z.string().min(1),
    createdAt: z.number().int().nonnegative(),
    redirectUrl: z.string().url(),
    state: z.string().min(1),
    verifier: z.string().min(1),
  })
  .strict();

export type DrivePendingAuthRecord = z.infer<typeof DrivePendingAuthRecordSchema>;

export interface DriveTokenStore {
  load(): Promise<DriveAuthRecord | undefined>;
  save(record: DriveAuthRecord): Promise<void>;
  clear(): Promise<void>;
}

export interface DrivePendingAuthStore {
  load(): Promise<DrivePendingAuthRecord | undefined>;
  save(record: DrivePendingAuthRecord): Promise<void>;
  clear(): Promise<void>;
}

export interface DriveAuthAdapters {
  now(): number;
  randomBytes(length: number): Uint8Array;
  redirectUrl(): string;
  launch(url: string): Promise<string>;
  open(url: string): Promise<void>;
  request: typeof fetch;
  /** Best-effort remote revocation; adapters without it leave the grant alive. */
  revoke?(token: string): Promise<boolean>;
}

const MANUAL_AUTH_TTL_MS = 10 * 60 * 1_000;

const TokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().default(3600),
    scope: z.string().min(1).default(DRIVE_SCOPE),
    token_type: z.string().min(1),
  })
  .passthrough();

/** Revokes one Google OAuth grant; resolves false when Google refuses or is unreachable. */
export async function revokeGoogleToken(
  token: string,
  request: typeof fetch = (input, init) => fetch(input, init),
): Promise<boolean> {
  try {
    const response = await request(`${REVOKE_ENDPOINT}?token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    return response.ok;
  } catch {
    return false;
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

function assertCallback(callback: URL, redirect: URL, state: string): string {
  if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname) {
    throw domainError("PERMISSION_DENIED", "Google Drive OAuth returned to an unexpected URL");
  }
  if (callback.searchParams.get("state") !== state) {
    throw domainError("PERMISSION_DENIED", "Google Drive OAuth state validation failed");
  }
  const oauthError = callback.searchParams.get("error");
  if (oauthError) throw domainError("PERMISSION_DENIED", "Google Drive authorization was denied");
  const code = callback.searchParams.get("code");
  if (!code) throw domainError("INVALID_MESSAGE", "Google Drive OAuth code is missing");
  return code;
}

export class DriveAuthService {
  private generation = 0;
  private mutations: Promise<void> = Promise.resolve();
  private readonly refreshes = new Map<string, Promise<string>>();
  private mutate<T>(operation: () => Promise<T>, generation?: number): Promise<T> {
    const result = this.mutations.then(() => {
      if (generation !== undefined && generation !== this.generation)
        throw domainError("ABORTED", "Google Drive 授权操作已被更新或断开");
      return operation();
    });
    this.mutations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  constructor(
    private readonly store: DriveTokenStore,
    private readonly pendingStore: DrivePendingAuthStore,
    private readonly adapters: DriveAuthAdapters,
  ) {}

  async connect(clientId: string): Promise<DriveAuthRecord> {
    const generation = ++this.generation;
    await this.mutate(() => this.pendingStore.clear(), generation);
    const pending = await this.createPending(clientId);
    const callback = new URL(await this.adapters.launch(pending.authorizationUrl));
    const code = assertCallback(
      callback,
      new URL(pending.record.redirectUrl),
      pending.record.state,
    );
    const token = await this.exchange(
      new URLSearchParams({
        client_id: pending.record.clientId,
        code,
        code_verifier: pending.record.verifier,
        redirect_uri: pending.record.redirectUrl,
        grant_type: "authorization_code",
      }),
    );
    return this.saveToken(pending.record.clientId, token, generation);
  }

  async startManual(clientId: string): Promise<void> {
    const generation = ++this.generation;
    await this.mutate(() => this.pendingStore.clear(), generation);
    const pending = await this.createPending(clientId);
    await this.mutate(() => this.pendingStore.save(pending.record), generation);
    try {
      await this.adapters.open(pending.authorizationUrl);
    } catch (error) {
      if (generation === this.generation)
        await this.mutate(() => this.pendingStore.clear(), generation);
      throw error;
    }
  }

  async completeManual(codeOrCallback: string): Promise<DriveAuthRecord> {
    const generation = this.generation;
    const pending = await this.mutate(() => this.pendingStore.load(), generation);
    if (!pending) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive authorization was not started");
    }
    if (pending.createdAt + MANUAL_AUTH_TTL_MS < this.adapters.now()) {
      await this.mutate(() => this.pendingStore.clear(), generation);
      throw domainError("PERMISSION_DENIED", "Google Drive authorization has expired");
    }
    const input = codeOrCallback.trim();
    if (!input) throw domainError("INVALID_MESSAGE", "Google Drive OAuth code is missing");
    let code = input;
    try {
      const callback = new URL(input);
      code = assertCallback(callback, new URL(pending.redirectUrl), pending.state);
    } catch (error) {
      if (/^https?:/iu.test(input)) throw error;
    }
    const token = await this.exchange(
      new URLSearchParams({
        client_id: pending.clientId,
        code,
        code_verifier: pending.verifier,
        redirect_uri: pending.redirectUrl,
        grant_type: "authorization_code",
      }),
    );
    const record = await this.saveToken(pending.clientId, token, generation);
    await this.mutate(() => this.pendingStore.clear(), generation);
    return record;
  }

  async accessToken(clientId: string): Promise<string> {
    const generation = this.generation;
    const current = await this.mutate(() => this.store.load(), generation);
    if (generation !== this.generation) throw domainError("ABORTED", "Google Drive 授权状态已变化");
    if (!current || current.clientId !== clientId) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive is not connected");
    }
    if (current.expiresAt > this.adapters.now() + 60_000) return current.accessToken;
    if (!current.refreshToken) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive authorization has expired");
    }
    return this.refreshOnce(clientId, current, current.refreshToken, generation);
  }

  /** Refreshes a token rejected by a Drive GET, unless another request already replaced it. */
  async refreshAccessToken(clientId: string, rejectedToken: string): Promise<string> {
    const generation = this.generation;
    const current = await this.mutate(() => this.store.load(), generation);
    if (generation !== this.generation) throw domainError("ABORTED", "Google Drive 授权状态已变化");
    if (!current || current.clientId !== clientId) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive is not connected");
    }
    if (current.accessToken !== rejectedToken) return current.accessToken;
    if (!current.refreshToken) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive authorization has expired");
    }
    return this.refreshOnce(clientId, current, current.refreshToken, generation);
  }

  /**
   * Concurrent callers (archive chunk I/O, parallel DriveClient.authorized calls)
   * must share a single refresh: two exchanges for the same grant race to persist
   * their results, and Google may rotate the refresh token, so the loser's save
   * would overwrite a still-valid token with a dead one.
   */
  private refreshOnce(
    clientId: string,
    current: DriveAuthRecord,
    refreshToken: string,
    generation: number,
  ): Promise<string> {
    const key = `${clientId}\u0000${generation}`;
    const existing = this.refreshes.get(key);
    if (existing !== undefined) return existing;
    const promise = this.exchangeRefresh(clientId, current, refreshToken, generation);
    this.refreshes.set(key, promise);
    void promise
      .catch(() => undefined)
      .finally(() => {
        if (this.refreshes.get(key) === promise) this.refreshes.delete(key);
      });
    return promise;
  }

  private async exchangeRefresh(
    clientId: string,
    current: DriveAuthRecord,
    refreshToken: string,
    generation: number,
  ): Promise<string> {
    const token = await this.exchange(
      new URLSearchParams({
        client_id: clientId,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    );
    const refreshed = DriveAuthRecordSchema.parse({
      ...current,
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? refreshToken,
      expiresAt: this.adapters.now() + token.expires_in * 1_000,
      scope: token.scope,
    });
    return this.mutate(async () => {
      const latest = await this.store.load();
      // Another writer may have advanced the token while this exchange was in
      // flight; its record is newer than ours, so keep it and drop our result.
      if (latest && latest.expiresAt > current.expiresAt) return latest.accessToken;
      await this.store.save(refreshed);
      return refreshed.accessToken;
    }, generation);
  }

  async isConnected(clientId: string): Promise<boolean> {
    const current = await this.mutate(() => this.store.load());
    return Boolean(
      current &&
        current.clientId === clientId &&
        (current.expiresAt > this.adapters.now() || current.refreshToken),
    );
  }

  /**
   * Clears local state first (so nothing can resurrect the connection) and then
   * asks Google to revoke the grant. The remote call is best-effort: an offline
   * or failing revoke must never keep the tokens on disk.
   */
  async disconnect(): Promise<{ remoteRevoked: boolean }> {
    this.generation++;
    const revoked: string[] = [];
    await this.mutate(async () => {
      const current = await this.store.load().catch(() => undefined);
      if (current?.refreshToken) revoked.push(current.refreshToken);
      if (current?.accessToken) revoked.push(current.accessToken);
      await Promise.all([this.store.clear(), this.pendingStore.clear()]);
    });
    const revoke = this.adapters.revoke;
    if (revoke === undefined) return { remoteRevoked: false };
    let remoteRevoked = false;
    for (const token of revoked) {
      // A single successful revoke drops the whole grant; stop after the first.
      if (await revoke(token).catch(() => false)) {
        remoteRevoked = true;
        break;
      }
    }
    return { remoteRevoked };
  }

  private async createPending(clientId: string): Promise<{
    authorizationUrl: string;
    record: DrivePendingAuthRecord;
  }> {
    const normalizedClientId = clientId.trim();
    if (!normalizedClientId) {
      throw domainError("INVALID_CONFIGURATION", "Google Client ID is required");
    }
    const state = base64Url(this.adapters.randomBytes(24));
    const verifier = base64Url(this.adapters.randomBytes(48));
    const redirectUrl = this.adapters.redirectUrl();
    const authorization = new URL(AUTHORIZATION_ENDPOINT);
    authorization.searchParams.set("client_id", normalizedClientId);
    authorization.searchParams.set("redirect_uri", redirectUrl);
    authorization.searchParams.set("response_type", "code");
    authorization.searchParams.set("scope", DRIVE_SCOPE);
    authorization.searchParams.set("access_type", "offline");
    authorization.searchParams.set("prompt", "consent");
    authorization.searchParams.set("include_granted_scopes", "true");
    authorization.searchParams.set("state", state);
    authorization.searchParams.set("code_challenge", base64Url(await sha256(verifier)));
    authorization.searchParams.set("code_challenge_method", "S256");
    return {
      authorizationUrl: authorization.href,
      record: DrivePendingAuthRecordSchema.parse({
        clientId: normalizedClientId,
        createdAt: this.adapters.now(),
        redirectUrl,
        state,
        verifier,
      }),
    };
  }

  private async saveToken(
    clientId: string,
    token: z.infer<typeof TokenResponseSchema>,
    generation: number,
  ): Promise<DriveAuthRecord> {
    const record = DriveAuthRecordSchema.parse({
      clientId,
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
      expiresAt: this.adapters.now() + token.expires_in * 1_000,
      scope: token.scope,
    });
    await this.mutate(() => this.store.save(record), generation);
    return record;
  }

  private async exchange(body: URLSearchParams): Promise<z.infer<typeof TokenResponseSchema>> {
    const response = await this.adapters.request(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      throw domainError(
        "PROVIDER_ERROR",
        "Google Drive token exchange failed",
        response.status >= 500,
      );
    }
    return TokenResponseSchema.parse(await response.json());
  }
}
