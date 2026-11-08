import {
  type AppsAuthorizationMode,
  AppsAuthorizationModeSchema,
  AppsAuthorizationStartResultSchema,
  type AppsAuthProfile,
  AppsAuthProfileSchema,
  type AppsConnectionCredential,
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
const DEFAULTS_KEY = "wa_apps:v1:defaults";
const MIGRATION_KEY = "wa_apps:v1:migration";
const LEGACY_DRIVE_TOKEN_KEY = "wa_drive_token";
const LEGACY_DRIVE_CLIENT_KEY = "wa_drive_client";
const LEGACY_DRIVE_HEALTH_KEY = "wa_drive_health";
const LEGACY_DRIVE_PROFILE_ID = "legacy-drive-profile";
const LEGACY_DRIVE_CONNECTION_ID = "legacy-drive-connection";
const SERVER_BROKER_PROFILE_ID = "server-drive-oauth-broker";
const LEGACY_DRIVE_EPOCH = "legacy-drive-migration-v1";
const MAX_CONNECTIONS = 20;
const MAX_PROFILES = 20;
const CONNECTION_MAX_BYTES = 32 * 1024;
const PROFILE_MAX_BYTES = 16 * 1024;
const ATTEMPT_MAX_BYTES = 8 * 1024;
const DEFAULTS_MAX_BYTES = 4 * 1024;
const MIGRATION_MAX_BYTES = 4 * 1024;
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
  broker?: AppsOAuthBroker;
  now?(): number;
  random?(): string;
}

export interface AppsOAuthBroker {
  enabled?(): Promise<boolean> | boolean;
  start(
    scope: "drive.file" | "drive",
    signal?: AbortSignal,
  ): Promise<{
    state: string;
    authorizeUrl: string;
    scope: string;
    expiresAt: number;
  }>;
  open?(url: string): Promise<{ close?(): Promise<void> | void } | void>;
  poll(
    state: string,
    signal?: AbortSignal,
  ): Promise<
    | { status: "pending" }
    | { status: "failed"; error: string }
    | {
        status: "completed";
        access_token: string;
        token_type: string;
        scope: string;
        expires_in?: number;
        refresh_token?: string;
      }
  >;
  refresh(
    scope: "drive.file" | "drive",
    refreshToken: string,
  ): Promise<{
    access_token: string;
    token_type: string;
    scope?: string;
    expires_in?: number;
    refresh_token?: string;
  }>;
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
  brokerState?: string;
}

interface StoredConnection extends AppsConnectionRecord {
  public: AppsConnectionRecord["public"];
  authSource?: "local" | "server_broker";
}

interface StoredDefaults {
  driveStorageConnectionId?: string;
  [key: string]: unknown;
}

interface StoredMigration {
  version: 1;
  status: "completed";
  source: "legacy-drive";
  connectionId: string;
  authProfileId: string;
  sourceSummary: {
    access: boolean;
    refresh: boolean;
    client: boolean;
    health: { present: boolean; status?: string; checkedAt?: number | null };
  };
  completedAt: number;
}

interface LegacyDriveToken {
  access_token?: unknown;
  refresh_token?: unknown;
  expiry_date?: unknown;
  scope?: unknown;
}

interface LegacyDriveClient {
  client_id?: unknown;
  client_secret?: unknown;
  redirect_uri?: unknown;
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

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(error("authorization_cancelled", "Google 授权已取消"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(error("authorization_cancelled", "Google 授权已取消"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Abort may happen between the initial check and listener registration.
    if (signal.aborted) onAbort();
  });
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw error("authorization_cancelled", "Google 授权已取消");
}

function closeAuthorizationWindow(window: { close?(): Promise<void> | void } | undefined): void {
  try {
    const closing = window?.close?.();
    if (closing !== undefined) void Promise.resolve(closing).catch(() => undefined);
  } catch {
    // The user may have already closed the authorization tab.
  }
}

export class AppsConnectionStore {
  private brokerAuthorization:
    | {
        controller: AbortController;
        attemptKey: string;
        window: { close?(): Promise<void> | void } | undefined;
        finalizing: boolean;
      }
    | undefined;
  private readonly session: AppsStorageArea;
  private readonly ownerId: string;
  private readonly refreshes = new Map<string, Promise<string>>();
  private migrationPromise: Promise<{ state: "migrated" | "already_migrated" | "absent" }> | null =
    null;

  constructor(private readonly options: AppsConnectionStoreOptions) {
    this.session = options.session ?? options.local;
    this.ownerId = options.ownerId ?? `extension-${crypto.randomUUID()}`;
  }

  async get(id: string): Promise<AppsConnectionSummary | null> {
    const record = await this.readConnection(id);
    return record ? project(record) : null;
  }

  async getRuntimeConnection(id: string): Promise<AppsConnectionRecord | null> {
    const record = await this.readConnection(id);
    return record ? structuredClone(record) : null;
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

  async getDefaultDriveConnectionId(): Promise<string | null> {
    const defaults = await this.options.local.get<StoredDefaults>(DEFAULTS_KEY);
    if (!defaults || typeof defaults.driveStorageConnectionId !== "string") return null;
    const connectionId = defaults.driveStorageConnectionId.trim();
    if (!connectionId) return null;
    const connection = await this.readConnection(connectionId);
    return connection?.public.appId === "google-drive" ? connectionId : null;
  }

  async serverBrokerAvailable(): Promise<boolean> {
    const broker = this.options.oauth?.broker;
    return Boolean(broker && (!broker.enabled || (await broker.enabled())));
  }

  async setDefaultDriveConnectionId(id: string | null): Promise<void> {
    const connectionId = id?.trim() ?? "";
    const connection = connectionId ? await this.readConnection(connectionId) : null;
    if (
      connection?.public.appId !== "google-drive" ||
      connection?.public.status === "disconnected"
    ) {
      throw error("invalid_default_connection", "默认存储连接必须是当前 Google Drive 连接");
    }
    const existing = await this.options.local.get<StoredDefaults>(DEFAULTS_KEY);
    const defaults: StoredDefaults =
      existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
    defaults.driveStorageConnectionId = connectionId;
    if (appsUtf8Bytes(defaults) > DEFAULTS_MAX_BYTES)
      throw error("too_large", "Apps 默认连接配置超出存储上限");
    await this.options.local.set(DEFAULTS_KEY, defaults);
  }

  async migrateLegacy(): Promise<{ state: "migrated" | "already_migrated" | "absent" }> {
    if (this.migrationPromise) return this.migrationPromise;
    const operation = this.migrateLegacyOnce();
    const wrapped = operation.finally(() => {
      if (this.migrationPromise === wrapped) this.migrationPromise = null;
    });
    this.migrationPromise = wrapped;
    return wrapped;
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
    authProfileId?: string;
    mode: AppsAuthorizationMode;
  }): Promise<AppsConnectionSummary> {
    if (this.options.oauth?.broker) {
      try {
        return await this.connectViaBroker(input);
      } catch (cause) {
        if (
          !cause ||
          typeof cause !== "object" ||
          !("code" in cause) ||
          cause.code !== "oauth_unavailable"
        )
          throw cause;
      }
    }
    if (!this.options.oauth?.launch)
      throw error("oauth_unavailable", "Chrome OAuth flow is unavailable");
    const authProfileId = input.authProfileId;
    if (!authProfileId) throw error("auth_profile_missing", "OAuth profile 不可用");
    const started = await this.startAuthorization({ ...input, authProfileId });
    const callbackUrl = await this.options.oauth.launch(started.url);
    return this.finishAuthorization(started.attemptId, callbackUrl);
  }

  async cancelAuthorization(): Promise<boolean> {
    const active = this.brokerAuthorization;
    if (active === undefined || active.finalizing) return false;
    active.controller.abort();
    const authWindow = active.window;
    active.window = undefined;
    closeAuthorizationWindow(authWindow);
    await this.session.remove(active.attemptKey);
    return true;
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
    if (typeof token.access_token !== "string" || !token.access_token)
      throw error("invalid_credentials", "授权响应缺少凭据");
    if (
      attempt.authProfileId !== SERVER_BROKER_PROFILE_ID &&
      (typeof token.refresh_token !== "string" || !token.refresh_token)
    )
      throw error("invalid_credentials", "授权响应缺少 refresh token");
    return this.commitAuthorizationToken(
      attempt,
      {
        access_token: token.access_token,
        ...(typeof token.refresh_token === "string" ? { refresh_token: token.refresh_token } : {}),
        ...(typeof token.expires_in === "number" ? { expires_in: token.expires_in } : {}),
        ...(typeof token.scope === "string" ? { scope: token.scope } : {}),
      },
      key,
    );
  }

  private async connectViaBroker(input: {
    connectionId?: string;
    authProfileId?: string;
    mode: AppsAuthorizationMode;
  }): Promise<AppsConnectionSummary> {
    const broker = this.options.oauth?.broker;
    if (!broker) throw error("oauth_unavailable", "Server OAuth broker is unavailable");
    const mode = AppsAuthorizationModeSchema.parse(input.mode);
    const scope = mode === "full" ? "drive" : "drive.file";
    const attemptId = `attempt-${randomOf(this.options)}`;
    const attemptKey = `${ATTEMPT_PREFIX}${attemptId}`;
    const controller = new AbortController();
    if (this.brokerAuthorization !== undefined)
      throw error("authorization_in_progress", "已有 Google Drive 授权正在进行");
    this.brokerAuthorization = { controller, attemptKey, window: undefined, finalizing: false };
    let authWindow: { close?(): Promise<void> | void } | undefined;
    try {
      const enabled = broker.enabled ? await broker.enabled() : true;
      throwIfAborted(controller.signal);
      if (!enabled) throw error("oauth_unavailable", "Server OAuth broker is not configured");
      const existing = input.connectionId ? await this.readConnection(input.connectionId) : null;
      if (input.connectionId && !existing) throw error("connection_missing", "授权连接不存在");
      const connectionId = input.connectionId ?? `drive-${randomOf(this.options)}`;
      const started = await broker.start(scope, controller.signal);
      throwIfAborted(controller.signal);
      if (
        typeof started.state !== "string" ||
        started.state.length < 43 ||
        started.scope !== scopesFor(mode) ||
        !Number.isSafeInteger(started.expiresAt) ||
        started.expiresAt <= nowOf(this.options)
      )
        throw error("invalid_callback", "Server OAuth broker 返回格式无效");
      try {
        const authorizeUrl = new URL(started.authorizeUrl);
        if (
          !/^https?:$/u.test(authorizeUrl.protocol) ||
          authorizeUrl.username ||
          authorizeUrl.password
        )
          throw new Error("invalid authorize URL");
      } catch {
        throw error("invalid_callback", "Server OAuth broker 返回授权地址无效");
      }
      const attempt: StoredAttempt = {
        connectionId,
        authProfileId: SERVER_BROKER_PROFILE_ID,
        clientId: "server-broker",
        epoch: existing?.public.epoch ?? `epoch-${randomOf(this.options)}`,
        mode,
        state: started.state,
        verifier: "server-broker",
        redirectUri: "https://server-broker.invalid/callback",
        existingConnection: Boolean(existing),
        startedAt: nowOf(this.options),
        brokerState: started.state,
      };
      await this.session.set(attemptKey, attempt);
      if (broker.open) {
        authWindow = (await broker.open(started.authorizeUrl)) ?? undefined;
        this.brokerAuthorization.window = authWindow;
        if (controller.signal.aborted) {
          closeAuthorizationWindow(authWindow);
          authWindow = undefined;
          this.brokerAuthorization.window = undefined;
        }
        throwIfAborted(controller.signal);
      } else {
        if (!this.options.oauth?.launch)
          throw error("oauth_unavailable", "Chrome OAuth flow is unavailable");
        const callbackUrl = await this.options.oauth.launch(started.authorizeUrl);
        let callback: URL;
        try {
          callback = new URL(callbackUrl);
        } catch {
          await this.session.remove(attemptKey);
          throw error("invalid_callback", "OAuth 回跳无效");
        }
        if (callback.searchParams.get("error")) {
          await this.session.remove(attemptKey);
          throw error("authorization_cancelled", "Google 授权未完成");
        }
        if (callback.searchParams.get("state") !== started.state) {
          await this.session.remove(attemptKey);
          throw error("invalid_state", "OAuth state 校验失败");
        }
      }
      const deadline = Math.min(started.expiresAt, nowOf(this.options) + ATTEMPT_TTL_MS);
      for (;;) {
        throwIfAborted(controller.signal);
        const result = await broker.poll(started.state, controller.signal);
        if (result.status === "failed") {
          await this.session.remove(attemptKey);
          throw error("authorization_failed", result.error);
        }
        if (result.status === "completed") {
          throwIfAborted(controller.signal);
          if (this.brokerAuthorization?.controller === controller)
            this.brokerAuthorization.finalizing = true;
          return this.commitAuthorizationToken(attempt, result, attemptKey);
        }
        if (nowOf(this.options) >= deadline) {
          await this.session.remove(attemptKey);
          throw error("authorization_expired", "授权请求已过期");
        }
        await abortableDelay(1_000, controller.signal);
      }
    } catch (cause) {
      if (!controller.signal.aborted) closeAuthorizationWindow(authWindow);
      await this.session.remove(attemptKey);
      if (controller.signal.aborted) throw error("authorization_cancelled", "Google 授权已取消");
      throw cause;
    } finally {
      if (this.brokerAuthorization?.controller === controller) this.brokerAuthorization = undefined;
    }
  }

  private async commitAuthorizationToken(
    attempt: StoredAttempt,
    token: {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    },
    attemptKey: string,
  ): Promise<AppsConnectionSummary> {
    if (typeof token.refresh_token !== "string" || !token.refresh_token)
      throw error("invalid_credentials", "授权响应缺少 refresh token");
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
        (attempt.authProfileId !== SERVER_BROKER_PROFILE_ID &&
          current.public.authProfileId !== attempt.authProfileId))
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
      ...(attempt.authProfileId === SERVER_BROKER_PROFILE_ID
        ? { authSource: "server_broker" as const }
        : {}),
    };
    await this.writeConnection(record);
    await this.session.remove(attemptKey);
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
  async withConnectionToken<T>(
    id: string,
    fn: (accessToken: string) => Promise<T>,
    options: { retryOnAuth?: boolean } = {},
  ): Promise<T> {
    const current = await this.readConnection(id);
    if (!current) throw error("connection_missing", "连接不存在");
    try {
      return await this.withAccessToken(id, current.public.epoch, fn);
    } catch (cause) {
      const retryable =
        options.retryOnAuth === true &&
        typeof cause === "object" &&
        cause !== null &&
        (cause as { code?: unknown }).code === "auth_required" &&
        (cause as { status?: unknown }).status === 401;
      if (!retryable) throw cause;
      const latest = await this.readConnection(id);
      if (!latest) throw error("connection_missing", "连接不存在");
      const accessToken = await this.refresh(id, latest.public.epoch, { force: true });
      return fn(accessToken);
    }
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

  private async migrateLegacyOnce(): Promise<{
    state: "migrated" | "already_migrated" | "absent";
  }> {
    const marker = await this.options.local.get<StoredMigration>(MIGRATION_KEY);
    if (await this.isCompletedMigration(marker)) {
      await this.clearLegacyKeys();
      return { state: "already_migrated" };
    }

    const token = await this.options.local.get<LegacyDriveToken>(LEGACY_DRIVE_TOKEN_KEY);
    const client = await this.options.local.get<LegacyDriveClient>(LEGACY_DRIVE_CLIENT_KEY);
    const legacyToken = this.normalizeLegacyToken(token);
    const legacyClient = this.normalizeLegacyClient(client);
    if (!legacyToken || !legacyClient) return { state: "absent" };

    const existingProfile = await this.options.local.get<StoredProfile>(
      `${PROFILE_PREFIX}${LEGACY_DRIVE_PROFILE_ID}`,
    );
    if (!existingProfile && (await this.listAuthProfiles()).length >= MAX_PROFILES)
      throw error("too_many", "OAuth profile 数量已达上限，无法迁移旧 Drive 配置");
    const existingConnection = await this.readConnection(LEGACY_DRIVE_CONNECTION_ID);
    if (!existingConnection && (await this.list()).length >= MAX_CONNECTIONS)
      throw error("too_many", "Apps 连接数量已达上限，无法迁移旧 Drive 配置");

    const profile = await this.ensureLegacyProfile(legacyClient);
    const current = existingConnection ?? (await this.ensureLegacyConnection(legacyToken));
    await this.ensureLegacyDefault(current.public.id);
    const nextMarker: StoredMigration = {
      version: 1,
      status: "completed",
      source: "legacy-drive",
      connectionId: current.public.id,
      authProfileId: profile.id,
      sourceSummary: {
        access: Boolean(legacyToken.credential.accessToken),
        refresh: Boolean(legacyToken.credential.refreshToken),
        client: true,
        health: this.summarizeLegacyHealth(await this.options.local.get(LEGACY_DRIVE_HEALTH_KEY)),
      },
      completedAt: nowOf(this.options),
    };
    if (appsUtf8Bytes(nextMarker) > MIGRATION_MAX_BYTES)
      throw error("too_large", "Apps 迁移标记超出存储上限");
    await this.options.local.set(MIGRATION_KEY, nextMarker);
    await this.clearLegacyKeys();
    return { state: "migrated" };
  }

  private normalizeLegacyToken(
    value: LegacyDriveToken | undefined,
  ): { credential: AppsConnectionCredential; scopes: string[] } | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const accessToken = typeof value.access_token === "string" ? value.access_token.trim() : "";
    const refreshToken = typeof value.refresh_token === "string" ? value.refresh_token.trim() : "";
    if (!accessToken && !refreshToken) return null;
    const expiry = Number(value.expiry_date);
    const rawScopes =
      typeof value.scope === "string"
        ? value.scope.split(/\s+/u)
        : Array.isArray(value.scope)
          ? value.scope
          : [];
    const scopes = [
      ...new Set(
        rawScopes.filter(
          (scope): scope is string => scope === DRIVE_FILE_SCOPE || scope === DRIVE_FULL_SCOPE,
        ),
      ),
    ];
    // Never invent one token from the other: a synthesized pair makes the first
    // refresh send an access token as refresh_token, which Google answers with
    // auth_required and mislabels the real cause (the legacy config simply never
    // had a refresh token). The refresh path already reports the missing scope.
    return {
      credential: {
        accessToken,
        refreshToken,
        expiresAt: Number.isFinite(expiry) && expiry >= 0 ? expiry : 0,
        scope: scopes,
      },
      scopes,
    };
  }

  private normalizeLegacyClient(
    value: LegacyDriveClient | undefined,
  ): { clientId: string; clientSecret: string; redirectUri: string } | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const clientId = typeof value.client_id === "string" ? value.client_id.trim() : "";
    const clientSecret = typeof value.client_secret === "string" ? value.client_secret.trim() : "";
    const redirectUri =
      value.redirect_uri === undefined
        ? "http://localhost/"
        : typeof value.redirect_uri === "string"
          ? value.redirect_uri.trim()
          : "";
    if (!clientId || !clientSecret || !redirectUri) return null;
    try {
      AppsAuthProfileSchema.parse({
        id: LEGACY_DRIVE_PROFILE_ID,
        label: "Google Drive（旧版迁移）",
        clientId,
        redirectUri,
      });
      return { clientId, clientSecret, redirectUri };
    } catch {
      return null;
    }
  }

  private async ensureLegacyProfile(client: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }): Promise<AppsAuthProfile> {
    const key = `${PROFILE_PREFIX}${LEGACY_DRIVE_PROFILE_ID}`;
    const existing = await this.options.local.get<StoredProfile>(key);
    const profile = AppsAuthProfileSchema.parse({
      id: LEGACY_DRIVE_PROFILE_ID,
      label: "Google Drive（旧版迁移）",
      clientId: client.clientId,
      redirectUri: client.redirectUri,
    });
    if (existing) {
      if (
        existing.public.clientId !== profile.clientId ||
        existing.public.redirectUri !== profile.redirectUri ||
        existing.clientSecret !== client.clientSecret
      ) {
        throw error("migration_conflict", "固定迁移 OAuth profile 已被其他配置占用");
      }
      return existing.public;
    }
    const stored: StoredProfile = { public: profile, clientSecret: client.clientSecret };
    if (appsUtf8Bytes(stored) > PROFILE_MAX_BYTES)
      throw error("too_large", "OAuth profile 超出存储上限");
    await this.options.local.set(key, stored);
    return profile;
  }

  private async ensureLegacyConnection(legacy: {
    credential: AppsConnectionCredential;
    scopes: string[];
  }): Promise<StoredConnection> {
    const key = `${CONNECTION_PREFIX}${LEGACY_DRIVE_CONNECTION_ID}`;
    const existing = await this.options.local.get<StoredConnection>(key);
    if (existing) {
      if (
        existing.public.appId !== "google-drive" ||
        existing.public.authProfileId !== LEGACY_DRIVE_PROFILE_ID
      ) {
        throw error("migration_conflict", "固定迁移连接已被其他配置占用");
      }
      return existing;
    }
    const timestamp = nowOf(this.options);
    const record: StoredConnection = {
      public: {
        id: LEGACY_DRIVE_CONNECTION_ID,
        appId: "google-drive",
        label: "Google Drive（旧版迁移）",
        accountId: null,
        accountLabel: null,
        workspaceId: null,
        authProfileId: LEGACY_DRIVE_PROFILE_ID,
        grantedScopes: legacy.scopes,
        enabledCapabilities: capabilities(legacy.scopes),
        status: "unverified",
        epoch: LEGACY_DRIVE_EPOCH,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      credential: legacy.credential,
    };
    await this.writeConnection(record);
    return record;
  }

  private async ensureLegacyDefault(connectionId: string): Promise<void> {
    const current = await this.getDefaultDriveConnectionId();
    if (current) return;
    const defaults: StoredDefaults = { driveStorageConnectionId: connectionId };
    await this.options.local.set(DEFAULTS_KEY, defaults);
  }

  private async isCompletedMigration(value: unknown): Promise<boolean> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const marker = value as Partial<StoredMigration>;
    if (
      marker.version !== 1 ||
      marker.status !== "completed" ||
      marker.source !== "legacy-drive" ||
      marker.connectionId !== LEGACY_DRIVE_CONNECTION_ID ||
      marker.authProfileId !== LEGACY_DRIVE_PROFILE_ID
    )
      return false;
    const connection = await this.readConnection(LEGACY_DRIVE_CONNECTION_ID);
    const profile = await this.options.local.get<StoredProfile>(
      `${PROFILE_PREFIX}${LEGACY_DRIVE_PROFILE_ID}`,
    );
    return Boolean(
      connection?.public &&
        profile?.public &&
        (await this.getDefaultDriveConnectionId()) === LEGACY_DRIVE_CONNECTION_ID,
    );
  }

  private async clearLegacyKeys(): Promise<void> {
    await Promise.all([
      this.options.local.remove(LEGACY_DRIVE_TOKEN_KEY),
      this.options.local.remove(LEGACY_DRIVE_CLIENT_KEY),
      this.options.local.remove(LEGACY_DRIVE_HEALTH_KEY),
    ]);
  }

  private summarizeLegacyHealth(value: unknown): {
    present: boolean;
    status?: string;
    checkedAt?: number | null;
  } {
    if (!value || typeof value !== "object" || Array.isArray(value)) return { present: false };
    const record = value as Record<string, unknown>;
    const allowed = new Set(["ok", "error", "reauth", "unknown", "disconnected"]);
    const status = allowed.has(String(record.status)) ? String(record.status) : "unknown";
    const checkedAt = Number(record.checkedAt);
    return {
      present: true,
      status,
      checkedAt: Number.isFinite(checkedAt) && checkedAt >= 0 ? checkedAt : null,
    };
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

  private async refresh(
    id: string,
    epoch: string,
    options: { force?: boolean } = {},
  ): Promise<string> {
    const key = `${id}\0${epoch}`;
    const existing = this.refreshes.get(key);
    if (existing) return existing;
    const promise = this.withLock(id, async () => {
      const current = await this.readConnection(id);
      if (!current || current.public.epoch !== epoch || current.public.status === "disconnected")
        throw error("connection_changed", "连接 epoch 已失效");
      if (
        !options.force &&
        current.credential &&
        current.credential.expiresAt > nowOf(this.options) + 60_000
      )
        return current.credential.accessToken;
      if (!current.credential?.refreshToken) throw error("auth_required", "连接缺少 refresh token");
      let token: Record<string, unknown>;
      if (current.authSource === "server_broker") {
        const broker = this.options.oauth?.broker;
        if (!broker) throw error("oauth_unavailable", "Server OAuth broker is unavailable");
        const scope = current.credential.scope.includes(DRIVE_FULL_SCOPE) ? "drive" : "drive.file";
        token = await broker.refresh(scope, current.credential.refreshToken);
      } else {
        const profile = await this.options.local.get<StoredProfile>(
          `${PROFILE_PREFIX}${current.public.authProfileId}`,
        );
        if (!profile?.public || !profile.clientSecret)
          throw error("auth_profile_missing", "OAuth profile 不可用");
        token = await this.requestJson({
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
      }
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
      let target: URL;
      try {
        target = new URL(input.url);
      } catch {
        throw error("invalid_request", "Apps provider URL is invalid");
      }
      if (
        target.protocol !== "https:" ||
        target.username ||
        target.password ||
        !["https://www.googleapis.com", "https://oauth2.googleapis.com"].includes(target.origin)
      )
        throw error("invalid_request", "Apps provider origin is not allowed");
      const response = await fetcher(target.toString(), {
        method: input.method,
        ...(input.headers === undefined ? {} : { headers: input.headers }),
        ...(input.data === undefined ? {} : { body: input.data }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        redirect: "error",
      });
      let finalUrl: URL;
      try {
        finalUrl = new URL(response.url || target.toString());
      } catch {
        throw error("unsafe_redirect", "Apps provider returned an invalid final URL");
      }
      if (response.redirected || finalUrl.origin !== target.origin)
        throw error("unsafe_redirect", "Apps provider redirected outside its pinned origin");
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
