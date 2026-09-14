import {
  type AppsAuthorizationMode,
  AppsAuthorizationModeSchema,
  AppsAuthorizationStartResultSchema,
  type AppsAuthProfile,
  AppsAuthProfileSchema,
  type AppsConnectionRecord,
  type AppsConnectionSummary,
  AppsConnectionSummarySchema,
  type AppsStorageArea,
  appsUtf8Bytes,
} from "@web-assist/contracts";

const CONNECTION_PREFIX = "wa_apps:v1:connection:";
const PROFILE_PREFIX = "wa_apps:v1:auth-profile:";
const ATTEMPT_PREFIX = "wa_apps:v1:auth-attempt:";
const LOCK_PREFIX = "wa_apps:v1:connection-lock:";
const MAX_CONNECTIONS = 20;
const MAX_PROFILES = 20;
const CONNECTION_MAX_BYTES = 32 * 1024;
const PROFILE_MAX_BYTES = 16 * 1024;
const ATTEMPT_MAX_BYTES = 8 * 1024;
const ATTEMPT_TTL_MS = 10 * 60 * 1000;
const LOCK_TTL_MS = 15_000;
const LOCK_WAIT_MS = 10_000;
const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_FULL_SCOPE = "https://www.googleapis.com/auth/drive";

export interface AppsNetworkResponse {
  status: number;
  body: unknown;
}

export interface AppsNetwork {
  request(input: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    data?: string;
    signal?: AbortSignal;
  }): Promise<AppsNetworkResponse>;
}

export interface AppsOAuthAdapters {
  launch?(url: string): Promise<string>;
  now?(): number;
  random?(): string;
}

export interface AppsConnectionStoreOptions {
  local: AppsStorageArea;
  session?: AppsStorageArea;
  network: AppsNetwork;
  oauth?: AppsOAuthAdapters;
  ownerId?: string;
}

interface StoredProfile {
  public: AppsAuthProfile;
  clientSecret: string;
}

interface StoredAttempt {
  connectionId: string;
  authProfileId: string;
  clientId: string;
  epoch: string;
  mode: AppsAuthorizationMode;
  state: string;
  verifier: string;
  redirectUri: string;
  existingConnection: boolean;
  startedAt: number;
}

interface StoredConnection extends AppsConnectionRecord {
  public: AppsConnectionRecord["public"];
}

function error(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

function nowOf(options: AppsConnectionStoreOptions): number {
  return options.oauth?.now?.() ?? Date.now();
}

function randomOf(options: AppsConnectionStoreOptions): string {
  return options.oauth?.random?.() ?? crypto.randomUUID();
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function project(value: StoredConnection | AppsConnectionRecord): AppsConnectionSummary {
  return AppsConnectionSummarySchema.parse({
    id: value.public.id,
    appId: value.public.appId,
    label: value.public.label,
    accountId: value.public.accountId,
    accountLabel: value.public.accountLabel,
    workspaceId: value.public.workspaceId,
    grantedScopes: [...value.public.grantedScopes],
    enabledCapabilities: [...value.public.enabledCapabilities],
    status: value.public.status,
    createdAt: value.public.createdAt,
    updatedAt: value.public.updatedAt,
  });
}

function scopesFor(mode: AppsAuthorizationMode): string {
  return mode === "full" ? DRIVE_FULL_SCOPE : DRIVE_FILE_SCOPE;
}

function capabilities(scopes: readonly string[]): string[] {
  const values = new Set(scopes);
  if (values.has(DRIVE_FULL_SCOPE)) return ["drive.app_files", "drive.all_files"];
  if (values.has(DRIVE_FILE_SCOPE)) return ["drive.app_files"];
  return [];
}

export class AppsConnectionStore {
  private readonly session: AppsStorageArea;
  private readonly ownerId: string;
  private readonly refreshes = new Map<string, Promise<string>>();

  constructor(private readonly options: AppsConnectionStoreOptions) {
    this.session = options.session ?? options.local;
    this.ownerId = options.ownerId ?? `extension-${crypto.randomUUID()}`;
  }

  async get(id: string): Promise<AppsConnectionSummary | null> {
    const record = await this.readConnection(id);
    return record ? project(record) : null;
  }

  async list(): Promise<AppsConnectionSummary[]> {
    const keys = await this.options.local.keys(CONNECTION_PREFIX);
    const records = await Promise.all(
      keys.map((key) => this.options.local.get<StoredConnection>(key)),
    );
    return records
      .filter((record): record is StoredConnection => Boolean(record?.public))
      .map(project)
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  async getAuthProfile(id: string): Promise<AppsAuthProfile | null> {
    const record = await this.options.local.get<StoredProfile>(`${PROFILE_PREFIX}${id}`);
    return record?.public ? AppsAuthProfileSchema.parse(record.public) : null;
  }

  async listAuthProfiles(): Promise<AppsAuthProfile[]> {
    const keys = await this.options.local.keys(PROFILE_PREFIX);
    const values = await Promise.all(keys.map((key) => this.options.local.get<StoredProfile>(key)));
    return values
      .filter((record): record is StoredProfile => Boolean(record?.public))
      .map((record) => AppsAuthProfileSchema.parse(record.public))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  async saveAuthProfile(
    input: AppsAuthProfile & { clientSecret: string },
  ): Promise<AppsAuthProfile> {
    const profile = AppsAuthProfileSchema.parse({
      id: input.id,
      label: input.label,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
    });
    const clientSecret = String(input.clientSecret);
    if (!clientSecret) throw error("invalid_auth_profile", "OAuth profile 缺少客户端密钥");
    const existing = await this.options.local.get(`${PROFILE_PREFIX}${profile.id}`);
    if (!existing && (await this.listAuthProfiles()).length >= MAX_PROFILES)
      throw error("too_many", "OAuth profile 数量已达上限");
    const record: StoredProfile = { public: profile, clientSecret };
    if (appsUtf8Bytes(record) > PROFILE_MAX_BYTES)
      throw error("too_large", "OAuth profile 超出存储上限");
    await this.options.local.set(`${PROFILE_PREFIX}${profile.id}`, record);
    return profile;
  }

  async startAuthorization(input: {
    connectionId?: string;
    authProfileId: string;
    mode: AppsAuthorizationMode;
  }): Promise<{ attemptId: string; url: string }> {
    const mode = AppsAuthorizationModeSchema.parse(input.mode);
    const profileRecord = await this.options.local.get<StoredProfile>(
      `${PROFILE_PREFIX}${input.authProfileId}`,
    );
    if (!profileRecord?.public || !profileRecord.clientSecret)
      throw error("auth_profile_missing", "OAuth profile 不可用");
    const existing = input.connectionId ? await this.readConnection(input.connectionId) : null;
    if (input.connectionId && !existing) throw error("connection_missing", "授权连接不存在");
    if (existing && existing.public.authProfileId !== input.authProfileId)
      throw error("auth_profile_mismatch", "授权 profile 与连接不匹配");
    let connectionId = input.connectionId?.trim() || `drive-${randomOf(this.options)}`;
    while (!input.connectionId && (await this.readConnection(connectionId)))
      connectionId = `drive-${randomOf(this.options)}`;
    const epoch = existing?.public.epoch ?? `epoch-${randomOf(this.options)}`;
    const state = randomOf(this.options);
    const verifier = randomOf(this.options);
    const attemptId = `attempt-${randomOf(this.options)}`;
    const redirectUri = new URL(profileRecord.public.redirectUri).toString();
    const attempt: StoredAttempt = {
      connectionId,
      authProfileId: input.authProfileId,
      clientId: profileRecord.public.clientId,
      epoch,
      mode,
      state,
      verifier,
      redirectUri,
      existingConnection: Boolean(existing),
      startedAt: nowOf(this.options),
    };
    if (appsUtf8Bytes(attempt) > ATTEMPT_MAX_BYTES)
      throw error("too_large", "OAuth attempt 超出存储上限");
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: profileRecord.public.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopesFor(mode),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
      code_challenge: await pkceChallenge(verifier),
      code_challenge_method: "S256",
    }).toString();
    await this.session.set(`${ATTEMPT_PREFIX}${attemptId}`, attempt);
    return AppsAuthorizationStartResultSchema.parse({ attemptId, url: url.toString() });
  }

  async connect(input: {
    connectionId?: string;
    authProfileId: string;
    mode: AppsAuthorizationMode;
  }): Promise<AppsConnectionSummary> {
    if (!this.options.oauth?.launch)
      throw error("oauth_unavailable", "Chrome OAuth flow is unavailable");
    const started = await this.startAuthorization(input);
    const callbackUrl = await this.options.oauth.launch(started.url);
    return this.finishAuthorization(started.attemptId, callbackUrl);
  }

  async finishAuthorization(
    attemptId: string,
    callbackUrl: string,
  ): Promise<AppsConnectionSummary> {
    const key = `${ATTEMPT_PREFIX}${attemptId}`;
    const attempt = await this.session.get<StoredAttempt>(key);
    if (!attempt) throw error("authorization_attempt_missing", "授权请求不存在或已使用");
    const now = nowOf(this.options);
    if (!Number.isFinite(attempt.startedAt) || now - attempt.startedAt >= ATTEMPT_TTL_MS) {
      await this.session.remove(key);
      throw error("authorization_expired", "授权请求已过期");
    }
    const callback = new URL(callbackUrl);
    const redirect = new URL(attempt.redirectUri);
    if (
      callback.origin !== redirect.origin ||
      callback.pathname !== redirect.pathname ||
      callback.hash
    )
      throw error("invalid_callback", "OAuth 回跳 redirect 与授权请求不匹配");
    if (
      callback.searchParams.getAll("state").length !== 1 ||
      callback.searchParams.get("state") !== attempt.state
    )
      throw error("invalid_state", "OAuth state 校验失败");
    await this.session.remove(key);
    if (callback.searchParams.get("error"))
      throw error("authorization_cancelled", "Google 授权未完成");
    const codes = callback.searchParams.getAll("code");
    if (codes.length !== 1 || !codes[0]) throw error("invalid_callback", "OAuth 回跳缺少 code");
    const profileRecord = await this.options.local.get<StoredProfile>(
      `${PROFILE_PREFIX}${attempt.authProfileId}`,
    );
    if (!profileRecord?.public || !profileRecord.clientSecret)
      throw error("auth_profile_missing", "OAuth profile 不可用");
    const token = await this.requestJson({
      method: "POST",
      url: "https://oauth2.googleapis.com/token",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      data: new URLSearchParams({
        client_id: profileRecord.public.clientId,
        client_secret: profileRecord.clientSecret,
        redirect_uri: attempt.redirectUri,
        code: codes[0],
        code_verifier: attempt.verifier,
        grant_type: "authorization_code",
      }).toString(),
    });
    if (
      typeof token.access_token !== "string" ||
      !token.access_token ||
      typeof token.refresh_token !== "string" ||
      !token.refresh_token
    )
      throw error("invalid_credentials", "授权响应缺少凭据");
    const grantedScopes =
      typeof token.scope === "string"
        ? [...new Set(token.scope.split(/\s+/u).filter(Boolean))]
        : [];
    const required = scopesFor(attempt.mode);
    if (!grantedScopes.includes(required))
      throw error("insufficient_scope", "Google 未授予所需 Drive 权限");
    const identity = await this.requestJson({
      method: "GET",
      url: "https://www.googleapis.com/drive/v3/about?fields=user",
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    const user = identity.user as { permissionId?: unknown; emailAddress?: unknown } | undefined;
    if (!user || typeof user.permissionId !== "string" || !user.permissionId)
      throw error("identity_unavailable", "Drive 身份不可用");
    const current = await this.readConnection(attempt.connectionId);
    if (
      attempt.existingConnection &&
      (!current ||
        current.public.epoch !== attempt.epoch ||
        current.public.authProfileId !== attempt.authProfileId)
    )
      throw error("connection_changed", "授权目标已变化");
    if (current?.public.accountId && current.public.accountId !== user.permissionId)
      throw error("account_changed", "Google 登录账号已变化");
    const timestamp = nowOf(this.options);
    const record: StoredConnection = {
      public: {
        id: attempt.connectionId,
        appId: current?.public.appId ?? "google-drive",
        label:
          current?.public.label ??
          (typeof user.emailAddress === "string" && user.emailAddress
            ? user.emailAddress
            : attempt.connectionId),
        accountId: user.permissionId,
        accountLabel:
          typeof user.emailAddress === "string" && user.emailAddress ? user.emailAddress : null,
        workspaceId: current?.public.workspaceId ?? null,
        authProfileId: attempt.authProfileId,
        grantedScopes,
        enabledCapabilities: capabilities(grantedScopes),
        epoch: attempt.epoch,
        status: "ready",
        createdAt: current?.public.createdAt ?? timestamp,
        updatedAt: timestamp,
      },
      credential: {
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: timestamp + Math.max(1, Number(token.expires_in) || 3600) * 1_000,
        scope: grantedScopes,
        permissionId: user.permissionId,
      },
    };
    await this.writeConnection(record);
    return project(record);
  }

  async withAccessToken<T>(
    id: string,
    epoch: string,
    fn: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    const record = await this.readConnection(id);
    if (!record || record.public.epoch !== epoch || record.public.status === "disconnected")
      throw error("connection_changed", "连接 epoch 已失效");
    let accessToken = record.credential?.accessToken;
    if (
      !accessToken ||
      !record.credential ||
      record.credential.expiresAt <= nowOf(this.options) + 60_000
    )
      accessToken = await this.refresh(id, epoch);
    const current = await this.readConnection(id);
    if (!current || current.public.epoch !== epoch || current.public.status === "disconnected")
      throw error("connection_changed", "连接 epoch 已失效");
    return fn(accessToken);
  }

  /** Executes a provider request using the current epoch; callers never handle the epoch. */
  async withConnectionToken<T>(id: string, fn: (accessToken: string) => Promise<T>): Promise<T> {
    const current = await this.readConnection(id);
    if (!current) throw error("connection_missing", "连接不存在");
    return this.withAccessToken(id, current.public.epoch, fn);
  }

  async disconnect(id: string): Promise<void> {
    const current = await this.readConnection(id);
    if (!current) return;
    const record: StoredConnection = {
      public: {
        ...current.public,
        status: "disconnected",
        epoch: randomOf(this.options),
        updatedAt: nowOf(this.options),
      },
      credential: null,
    };
    await this.writeConnection(record);
  }

  private async readConnection(id: string): Promise<StoredConnection | null> {
    return (await this.options.local.get<StoredConnection>(`${CONNECTION_PREFIX}${id}`)) ?? null;
  }

  private async writeConnection(record: StoredConnection): Promise<void> {
    const existing = await this.readConnection(record.public.id);
    if (!existing && (await this.list()).length >= MAX_CONNECTIONS)
      throw error("too_many", "Apps 连接数量已达上限");
    if (appsUtf8Bytes(record) > CONNECTION_MAX_BYTES)
      throw error("too_large", "Apps 连接超出存储上限");
    await this.options.local.set(`${CONNECTION_PREFIX}${record.public.id}`, record);
  }

  private async refresh(id: string, epoch: string): Promise<string> {
    const key = `${id}\0${epoch}`;
    const existing = this.refreshes.get(key);
    if (existing) return existing;
    const promise = this.withLock(id, async () => {
      const current = await this.readConnection(id);
      if (!current || current.public.epoch !== epoch || current.public.status === "disconnected")
        throw error("connection_changed", "连接 epoch 已失效");
      if (current.credential && current.credential.expiresAt > nowOf(this.options) + 60_000)
        return current.credential.accessToken;
      if (!current.credential?.refreshToken) throw error("auth_required", "连接缺少 refresh token");
      const profile = await this.options.local.get<StoredProfile>(
        `${PROFILE_PREFIX}${current.public.authProfileId}`,
      );
      if (!profile?.public || !profile.clientSecret)
        throw error("auth_profile_missing", "OAuth profile 不可用");
      const token = await this.requestJson({
        method: "POST",
        url: "https://oauth2.googleapis.com/token",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        data: new URLSearchParams({
          client_id: profile.public.clientId,
          client_secret: profile.clientSecret,
          refresh_token: current.credential.refreshToken,
          grant_type: "refresh_token",
        }).toString(),
      });
      if (typeof token.access_token !== "string" || !token.access_token)
        throw error("auth_required", "刷新响应缺少 access_token");
      const identity = await this.requestJson({
        method: "GET",
        url: "https://www.googleapis.com/drive/v3/about?fields=user",
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      const permissionId = (identity.user as { permissionId?: unknown } | undefined)?.permissionId;
      if (typeof permissionId !== "string" || permissionId !== current.public.accountId)
        throw error("account_changed", "Google 登录账号已变化");
      const next: StoredConnection = {
        public: { ...current.public, status: "ready", updatedAt: nowOf(this.options) },
        credential: {
          ...current.credential,
          accessToken: token.access_token,
          refreshToken:
            typeof token.refresh_token === "string" && token.refresh_token
              ? token.refresh_token
              : current.credential.refreshToken,
          expiresAt: nowOf(this.options) + Math.max(1, Number(token.expires_in) || 3600) * 1_000,
        },
      };
      await this.writeConnection(next);
      return next.credential?.accessToken ?? token.access_token;
    });
    this.refreshes.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.refreshes.get(key) === promise) this.refreshes.delete(key);
    }
  }

  private async withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prefix = `${LOCK_PREFIX}${encodeURIComponent(id)}:`;
    const choosingKey = `${prefix}choosing:${encodeURIComponent(this.ownerId)}`;
    const ticketKey = `${prefix}ticket:${encodeURIComponent(this.ownerId)}`;
    const deadline = nowOf(this.options) + LOCK_WAIT_MS;
    await this.options.local.set(choosingKey, { at: nowOf(this.options) });
    const existingTickets = await this.options.local.keys(prefix);
    const ticketValues = await Promise.all(
      existingTickets
        .filter((key) => key.includes(":ticket:"))
        .map(async (key) => {
          const value = await this.options.local.get<
            number | { ticket?: number; expiresAt?: number }
          >(key);
          return typeof value === "number" ? value : Number(value?.ticket ?? 0);
        }),
    );
    const ticket = Math.max(0, ...ticketValues.filter(Number.isFinite)) + 1;
    await this.options.local.set(ticketKey, {
      ticket,
      expiresAt: nowOf(this.options) + LOCK_TTL_MS,
    });
    await this.options.local.remove(choosingKey);
    const ownerFromKey = (key: string): string | undefined => {
      const marker = key.indexOf(":ticket:");
      return marker === -1 ? undefined : decodeURIComponent(key.slice(marker + ":ticket:".length));
    };
    try {
      for (;;) {
        const keys = await this.options.local.keys(prefix);
        let waits = false;
        for (const key of keys) {
          const owner = ownerFromKey(key);
          if (!owner || owner === this.ownerId) continue;
          const choosing = `${prefix}choosing:${encodeURIComponent(owner)}`;
          const choosingValue = await this.options.local.get<{ at?: number }>(choosing);
          if (
            choosingValue !== undefined &&
            (choosingValue.at ?? 0) + LOCK_TTL_MS > nowOf(this.options)
          ) {
            waits = true;
            break;
          }
          const raw = await this.options.local.get<
            number | { ticket?: number; expiresAt?: number }
          >(key);
          const other = typeof raw === "number" ? raw : Number(raw?.ticket ?? 0);
          const expiresAt =
            typeof raw === "object" && raw !== null
              ? Number(raw.expiresAt ?? 0)
              : Number.POSITIVE_INFINITY;
          if (expiresAt <= nowOf(this.options)) {
            await this.options.local.remove(key);
            continue;
          }
          if (other > 0 && (other < ticket || (other === ticket && owner < this.ownerId))) {
            waits = true;
            break;
          }
        }
        if (!waits) return await fn();
        if (nowOf(this.options) >= deadline) throw error("connection_busy", "连接刷新等待超时");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    } finally {
      await this.options.local.remove(ticketKey);
      await this.options.local.remove(choosingKey);
    }
  }

  private async requestJson(
    input: Parameters<AppsNetwork["request"]>[0],
  ): Promise<Record<string, unknown>> {
    const response = await this.options.network.request(input);
    if (response.status < 200 || response.status >= 300)
      throw error(
        response.body &&
          typeof response.body === "object" &&
          "error" in response.body &&
          response.body.error === "invalid_grant"
          ? "auth_required"
          : "network_error",
        "Apps provider request failed",
      );
    if (!response.body || typeof response.body !== "object" || Array.isArray(response.body))
      throw error("network_error", "Apps provider response is invalid");
    return response.body as Record<string, unknown>;
  }
}

export function createChromeStorageArea(area: chrome.storage.StorageArea): AppsStorageArea {
  return {
    async get<T>(key: string) {
      const result = await area.get(key);
      return result[key] as T | undefined;
    },
    async set(key, value) {
      await area.set({ [key]: value });
    },
    async remove(key) {
      await area.remove(key);
    },
    async keys(prefix) {
      const result = await area.get(null);
      return Object.keys(result).filter((key) => key.startsWith(prefix));
    },
  };
}

export function createFetchAppsNetwork(fetcher: typeof fetch = fetch): AppsNetwork {
  return {
    async request(input) {
      const response = await fetcher(input.url, {
        method: input.method,
        ...(input.headers === undefined ? {} : { headers: input.headers }),
        ...(input.data === undefined ? {} : { body: input.data }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = {};
      }
      return { status: response.status, body };
    },
  };
}
