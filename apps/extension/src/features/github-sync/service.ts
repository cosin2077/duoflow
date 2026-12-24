import { domainError } from "@duoflow/contracts";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import {
  applyRestoredConfigSyncPayload,
  buildConfigSyncPayload,
  CONFIG_SYNC_KDF_ITERATIONS,
  type ConfigSyncEnvelope,
  ConfigSyncEnvelopeSchema,
  type ConfigSyncHistoryItem,
  type ConfigSyncPullMode,
  type ConfigSyncStatusResult,
  type ConfigSyncStorageArea,
  collectLocalConfigSyncState,
  decryptConfigSyncEnvelopeWithSecret,
  encryptConfigSyncPayloadWithSecret,
} from "../server/config-sync";
import type { ServerRouteSettings } from "../server/routes";
import {
  GITHUB_SYNC_CLIENT_ID,
  GITHUB_SYNC_GIST_DESCRIPTION,
  GITHUB_SYNC_GIST_FILENAME,
  GITHUB_SYNC_INDEX_FILENAME,
  GITHUB_SYNC_SCOPE,
  type GitHubDeviceFlowPollResult,
  type GitHubDeviceFlowStartResult,
  type GitHubSyncAuthState,
  type GitHubSyncDeleteResult,
  type GitHubSyncErrorCode,
  type GitHubSyncPullResult,
  type GitHubSyncPushResult,
  GitHubSyncSnapshotIdSchema,
  GitHubSyncSnapshotIndexSchema,
  type GitHubSyncStatusResult,
  githubSnapshotFilename,
} from "./contracts";

export const GITHUB_SYNC_AUTH_STORAGE_KEY = "duoflow.github-sync.auth.v1";
export const GITHUB_SYNC_PENDING_STORAGE_KEY = "duoflow.github-sync.device-pending.v1";

const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
const GITHUB_OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const GITHUB_REQUEST_TIMEOUT_MS = 20_000;
const MIN_PASSPHRASE_LENGTH = 8;
const GITHUB_SYNC_MAX_SNAPSHOTS = 20;

function createSnapshotId(timestampMs: number): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${Math.max(1, Math.trunc(timestampMs))}-${suffix}`;
}

const StoredAuthSchema = z
  .object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1).optional(),
    expiresAt: z.number().int().positive().optional(),
    refreshTokenExpiresAt: z.number().int().positive().optional(),
    login: z.string().min(1).max(120),
    avatarUrl: z.string().url().optional(),
    authMethod: z.enum(["device_flow", "pat"]),
    gistId: z.string().min(1).max(128).optional(),
    savedPassphrase: z.string().min(MIN_PASSPHRASE_LENGTH).max(1_024).optional(),
  })
  .strict();

type StoredAuth = z.infer<typeof StoredAuthSchema>;

const GITHUB_SYNC_ERROR_CODE_SYMBOL = Symbol("duoflow.githubSyncErrorCode");

function readErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string" &&
    (error as { message: string }).message.length > 0
  ) {
    return (error as { message: string }).message;
  }
  return fallback;
}

function attachSyncErrorCode<T extends object>(error: T, code: GitHubSyncErrorCode): T {
  Object.defineProperty(error, GITHUB_SYNC_ERROR_CODE_SYMBOL, {
    value: code,
    enumerable: false,
    configurable: true,
  });
  return error;
}

function readSyncErrorCode(error: unknown): GitHubSyncErrorCode {
  if (error && typeof error === "object" && GITHUB_SYNC_ERROR_CODE_SYMBOL in error) {
    const tagged = (error as Record<symbol, unknown>)[GITHUB_SYNC_ERROR_CODE_SYMBOL];
    if (
      tagged === "auth_expired" ||
      tagged === "permission" ||
      tagged === "rate_limit" ||
      tagged === "network" ||
      tagged === "unknown"
    ) {
      return tagged;
    }
  }
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "PROVIDER_TIMEOUT") return "network";
  }
  const message = readErrorMessage(error, "");
  if (/授权已失效|Bad credentials|401/i.test(message)) return "auth_expired";
  if (/频率受限|rate limit/i.test(message)) return "rate_limit";
  if (/权限不足|gist 权限/i.test(message)) return "permission";
  if (/无法连接|请求超时|网络/i.test(message)) return "network";
  return "unknown";
}

const PendingDeviceFlowSchema = z
  .object({
    deviceCode: z.string().min(1),
    userCode: z.string().min(1),
    verificationUri: z.string().url(),
    expiresAt: z.number().int().positive(),
    intervalSec: z.number().int().min(1).max(60),
  })
  .strict();

type PendingDeviceFlow = z.infer<typeof PendingDeviceFlowSchema>;

const GitHubUserSchema = z.object({
  login: z.string().min(1).max(120),
  avatar_url: z.string().url().optional(),
});

const GitHubGistFileSchema = z.object({
  filename: z.string().optional(),
  content: z.string().optional(),
  truncated: z.boolean().optional(),
  raw_url: z.string().url().optional(),
  size: z.number().int().nonnegative().optional(),
});

const GitHubGistHistorySchema = z.object({
  version: z.string().min(1),
  committed_at: z.string().optional(),
});

const GitHubGistSchema = z.object({
  id: z.string().min(1),
  public: z.boolean().optional(),
  description: z.string().nullable().optional(),
  updated_at: z.string().optional(),
  files: z.record(z.string(), GitHubGistFileSchema.nullable()).default({}),
  history: z.array(GitHubGistHistorySchema).optional(),
});

type GitHubGist = z.infer<typeof GitHubGistSchema>;

export interface GitHubConfigSyncDeps {
  readonly settings: ServerRouteSettings;
  readonly database: Pick<DuoFlowDatabase, "memories" | "globalState" | "transaction">;
  readonly storageArea: ConfigSyncStorageArea;
  readonly fetch?: typeof fetch;
  readonly clientId?: string;
  readonly extensionVersion?: string;
  readonly iterations?: number;
  readonly now?: () => number;
}

function toPublicAuthState(stored: StoredAuth | undefined): GitHubSyncAuthState {
  if (!stored) return { state: "disconnected" };
  return {
    state: "connected",
    login: stored.login,
    ...(stored.avatarUrl ? { avatarUrl: stored.avatarUrl } : {}),
    authMethod: stored.authMethod,
    ...(stored.gistId ? { gistId: stored.gistId } : {}),
    hasSavedPassphrase: Boolean(stored.savedPassphrase),
  };
}

function githubDomainContext(login: string): string {
  return `github-gist:${login.trim().toLowerCase()}`;
}

function parseTimestamp(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function isTrustedGistRawUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && parsed.hostname === "gist.githubusercontent.com";
  } catch {
    return false;
  }
}

export class GitHubConfigSyncService {
  private readonly settings: ServerRouteSettings;
  private readonly database: Pick<DuoFlowDatabase, "memories" | "globalState" | "transaction">;
  private readonly storageArea: ConfigSyncStorageArea;
  private readonly fetchImpl: typeof fetch;
  private readonly clientId: string;
  private readonly extensionVersion: string | undefined;
  private readonly iterations: number;
  private readonly now: () => number;

  constructor(deps: GitHubConfigSyncDeps) {
    this.settings = deps.settings;
    this.database = deps.database;
    this.storageArea = deps.storageArea;
    this.fetchImpl = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.clientId = deps.clientId ?? GITHUB_SYNC_CLIENT_ID;
    this.extensionVersion = deps.extensionVersion;
    this.iterations = deps.iterations ?? CONFIG_SYNC_KDF_ITERATIONS;
    this.now = deps.now ?? (() => Date.now());
  }

  private async loadAuth(): Promise<StoredAuth | undefined> {
    const raw = await this.storageArea.get(GITHUB_SYNC_AUTH_STORAGE_KEY);
    const parsed = StoredAuthSchema.safeParse(raw[GITHUB_SYNC_AUTH_STORAGE_KEY]);
    return parsed.success ? parsed.data : undefined;
  }

  private async saveAuth(auth: StoredAuth): Promise<void> {
    await this.storageArea.set({ [GITHUB_SYNC_AUTH_STORAGE_KEY]: StoredAuthSchema.parse(auth) });
  }

  private async loadPendingDeviceFlow(): Promise<PendingDeviceFlow | undefined> {
    const raw = await this.storageArea.get(GITHUB_SYNC_PENDING_STORAGE_KEY);
    const parsed = PendingDeviceFlowSchema.safeParse(raw[GITHUB_SYNC_PENDING_STORAGE_KEY]);
    return parsed.success ? parsed.data : undefined;
  }

  private async savePendingDeviceFlow(pending: PendingDeviceFlow): Promise<void> {
    await this.storageArea.set({
      [GITHUB_SYNC_PENDING_STORAGE_KEY]: PendingDeviceFlowSchema.parse(pending),
    });
  }

  private async clearPendingDeviceFlow(): Promise<void> {
    await this.storageArea.remove(GITHUB_SYNC_PENDING_STORAGE_KEY);
  }

  private async fetchJson(
    url: string,
    init: RequestInit,
    errorPrefix: string,
  ): Promise<{ status: number; headers: Headers; data: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GITHUB_REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
      const text = await response.text();
      let data: unknown;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text.slice(0, 200) };
      }
      return { status: response.status, headers: response.headers, data };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw attachSyncErrorCode(
          domainError("PROVIDER_TIMEOUT", `${errorPrefix}：请求超时，请检查网络连接`, true),
          "network",
        );
      }
      throw attachSyncErrorCode(
        domainError("PROVIDER_ERROR", `${errorPrefix}：无法连接 GitHub，请检查网络`, true),
        "network",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private githubApiHeaders(token: string, hasJsonBody = false): Record<string, string> {
    return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      ...(hasJsonBody ? { "Content-Type": "application/json" } : {}),
    };
  }

  private throwForGitHubApiStatus(status: number, data: unknown, action: string): never {
    const apiMessage =
      data && typeof data === "object" && "message" in data && typeof data.message === "string"
        ? data.message
        : undefined;
    if (status === 401) {
      throw attachSyncErrorCode(
        domainError(
          "PERMISSION_DENIED",
          "GitHub 授权已失效或被撤销（Token 可能已过期、在 GitHub 端取消授权，或多次重新授权超出上限），请重新授权",
        ),
        "auth_expired",
      );
    }
    if (status === 403 || status === 429) {
      const rateLimited =
        status === 429 || Boolean(apiMessage?.toLowerCase().includes("rate limit"));
      throw attachSyncErrorCode(
        domainError(
          "PERMISSION_DENIED",
          rateLimited
            ? "GitHub API 请求频率受限，请稍后重试"
            : "GitHub 权限不足（需要 gist 权限），请重新授权",
        ),
        rateLimited ? "rate_limit" : "permission",
      );
    }
    if (status === 404) {
      throw attachSyncErrorCode(
        domainError("NOT_FOUND", "未找到云端同步 Gist（可能已在 GitHub 端删除）"),
        "unknown",
      );
    }
    throw attachSyncErrorCode(
      domainError("PROVIDER_ERROR", `${action}失败（GitHub HTTP ${status}）`, status >= 500),
      status >= 500 ? "network" : "unknown",
    );
  }

  private async verifyTokenAndLoadUser(
    token: string,
    requireGistCheck: boolean,
  ): Promise<{ login: string; avatarUrl?: string }> {
    const { status, headers, data } = await this.fetchJson(
      `${GITHUB_API_BASE}/user`,
      { method: "GET", headers: this.githubApiHeaders(token) },
      "验证 GitHub 身份",
    );
    if (status < 200 || status >= 300) {
      this.throwForGitHubApiStatus(status, data, "验证 GitHub 身份");
    }
    const user = GitHubUserSchema.parse(data);
    if (requireGistCheck) {
      const scopesHeader = headers.get("x-oauth-scopes");
      if (scopesHeader !== null) {
        const scopes = scopesHeader
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean);
        if (scopes.length > 0 && !scopes.includes("gist")) {
          throw domainError(
            "PERMISSION_DENIED",
            "该 GitHub Token 缺少 gist 权限，请勾选 gist 后重试",
          );
        }
      }
      // Also probe Gists API to verify fine-grained tokens have gist read access
      const probe = await this.fetchJson(
        `${GITHUB_API_BASE}/gists?per_page=1`,
        { method: "GET", headers: this.githubApiHeaders(token) },
        "验证 GitHub Gist 权限",
      );
      if (probe.status < 200 || probe.status >= 300) {
        this.throwForGitHubApiStatus(probe.status, probe.data, "验证 GitHub Gist 权限");
      }
    }
    return {
      login: user.login,
      ...(user.avatar_url ? { avatarUrl: user.avatar_url } : {}),
    };
  }

  private parseNextLink(headers: Headers): string | undefined {
    const link = headers.get("link");
    if (!link) return undefined;
    for (const part of link.split(",")) {
      const match = /<([^>]+)>;\s*rel="next"/u.exec(part);
      if (match?.[1]?.startsWith(`${GITHUB_API_BASE}/`)) return match[1];
    }
    return undefined;
  }

  private async findVaultGist(
    token: string,
    cachedGistId?: string,
  ): Promise<GitHubGist | undefined> {
    if (cachedGistId) {
      const direct = await this.fetchJson(
        `${GITHUB_API_BASE}/gists/${encodeURIComponent(cachedGistId)}`,
        { method: "GET", headers: this.githubApiHeaders(token) },
        "读取 GitHub 同步 Gist",
      );
      if (direct.status >= 200 && direct.status < 300) {
        const parsed = GitHubGistSchema.safeParse(direct.data);
        if (
          parsed.success &&
          parsed.data.public === false &&
          parsed.data.files[GITHUB_SYNC_GIST_FILENAME]
        ) {
          return parsed.data;
        }
      } else if (direct.status !== 404) {
        this.throwForGitHubApiStatus(direct.status, direct.data, "读取 GitHub 同步 Gist");
      }
    }

    let nextUrl: string | undefined = `${GITHUB_API_BASE}/gists?per_page=100`;
    let match: GitHubGist | undefined;
    for (let page = 0; page < 5 && nextUrl && !match; page += 1) {
      const list = await this.fetchJson(
        nextUrl,
        { method: "GET", headers: this.githubApiHeaders(token) },
        "查找 GitHub 同步 Gist",
      );
      if (list.status < 200 || list.status >= 300) {
        this.throwForGitHubApiStatus(list.status, list.data, "查找 GitHub 同步 Gist");
      }
      const items = z.array(GitHubGistSchema).safeParse(list.data);
      if (!items.success) return undefined;
      match = items.data.find(
        (gist) => gist.public === false && Boolean(gist.files[GITHUB_SYNC_GIST_FILENAME]),
      );
      nextUrl = match ? undefined : this.parseNextLink(list.headers);
    }
    if (!match) return undefined;
    // Fetch full Gist so we get file content + revision history
    const full = await this.fetchJson(
      `${GITHUB_API_BASE}/gists/${encodeURIComponent(match.id)}`,
      { method: "GET", headers: this.githubApiHeaders(token) },
      "读取 GitHub 同步 Gist",
    );
    if (full.status < 200 || full.status >= 300) {
      this.throwForGitHubApiStatus(full.status, full.data, "读取 GitHub 同步 Gist");
    }
    const parsedFull = GitHubGistSchema.safeParse(full.data);
    return parsedFull.success ? parsedFull.data : undefined;
  }

  private async readGistFileText(
    gist: GitHubGist,
    filename: string,
    notFoundMessage: string,
  ): Promise<{ content: string; sizeBytes: number }> {
    const file = gist.files[filename];
    if (!file) {
      throw domainError("NOT_FOUND", notFoundMessage);
    }
    let content = file.content;
    if ((file.truncated || content === undefined) && file.raw_url) {
      if (!isTrustedGistRawUrl(file.raw_url)) {
        throw domainError("PERMISSION_DENIED", "拒绝读取非 GitHub Gist 域名的文件内容");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GITHUB_REQUEST_TIMEOUT_MS);
      try {
        const res = await this.fetchImpl(file.raw_url, {
          method: "GET",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw domainError(
            "PROVIDER_ERROR",
            `读取云端 Gist 内容失败（HTTP ${res.status}）`,
            res.status >= 500,
          );
        }
        content = await res.text();
      } finally {
        clearTimeout(timer);
      }
    }
    if (!content) {
      throw domainError("INVALID_MESSAGE", "云端 Gist 配置文件为空");
    }
    return { content, sizeBytes: file.size ?? byteLength(content) };
  }

  private async readEnvelopeFromGist(
    gist: GitHubGist,
    filename = GITHUB_SYNC_GIST_FILENAME,
  ): Promise<{
    envelope: ConfigSyncEnvelope;
    sizeBytes: number;
    rawContent: string;
  }> {
    const { content, sizeBytes } = await this.readGistFileText(
      gist,
      filename,
      filename === GITHUB_SYNC_GIST_FILENAME
        ? "云端 Gist 中缺少 DuoFlow 配置文件"
        : "未找到指定的云端快照文件（可能已被删除）",
    );
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(content);
    } catch {
      throw domainError("INVALID_MESSAGE", "云端 Gist 配置不是有效的 JSON");
    }
    const envelope = ConfigSyncEnvelopeSchema.safeParse(parsedJson);
    if (!envelope.success) {
      throw domainError("INVALID_MESSAGE", "云端 Gist 加密信封格式不兼容");
    }
    return {
      envelope: envelope.data,
      sizeBytes,
      rawContent: content,
    };
  }

  private async readManagedSnapshotsFromGist(
    gist: GitHubGist,
  ): Promise<ConfigSyncHistoryItem[] | undefined> {
    if (!gist.files[GITHUB_SYNC_INDEX_FILENAME]) return undefined;
    try {
      const { content } = await this.readGistFileText(
        gist,
        GITHUB_SYNC_INDEX_FILENAME,
        "云端快照索引缺失",
      );
      const parsed = GitHubSyncSnapshotIndexSchema.safeParse(JSON.parse(content));
      if (!parsed.success) return undefined;
      return parsed.data.snapshots
        .filter((item) => {
          if (!item.id || !GitHubSyncSnapshotIdSchema.safeParse(item.id).success) return false;
          return Boolean(gist.files[githubSnapshotFilename(item.id)]);
        })
        .sort((left, right) => right.updatedAt - left.updatedAt);
    } catch {
      return undefined;
    }
  }

  private async buildHistoryForGist(
    gist: GitHubGist,
    latestSummary: ConfigSyncEnvelope["summary"],
    latestSizeBytes: number,
  ): Promise<ConfigSyncHistoryItem[]> {
    const managed = await this.readManagedSnapshotsFromGist(gist);
    if (managed && managed.length > 0) {
      return managed;
    }
    return this.mapGistHistory(gist, latestSummary, latestSizeBytes);
  }

  private mapGistHistory(
    gist: GitHubGist,
    latestSummary: ConfigSyncEnvelope["summary"],
    latestSizeBytes: number,
  ): ConfigSyncHistoryItem[] {
    const fallbackNow = this.now();
    return (gist.history ?? []).slice(0, 10).map((rev) => ({
      id: rev.version,
      updatedAt: parseTimestamp(rev.committed_at, fallbackNow),
      sizeBytes: latestSizeBytes,
      summary: latestSummary,
    }));
  }

  private resolvePassphrase(
    auth: StoredAuth,
    provided?: string,
  ): { passphrase: string; isNewInput: boolean } {
    const trimmed = provided?.trim();
    if (trimmed) {
      if (trimmed.length < MIN_PASSPHRASE_LENGTH) {
        throw domainError("INVALID_MESSAGE", `同步口令至少需要 ${MIN_PASSPHRASE_LENGTH} 个字符`);
      }
      return { passphrase: trimmed, isNewInput: true };
    }
    if (auth.savedPassphrase) {
      return { passphrase: auth.savedPassphrase, isNewInput: false };
    }
    throw domainError(
      "INVALID_MESSAGE",
      "请输入至少 8 位同步口令，用于端到端加密你的模型 Key 与配置",
    );
  }

  async startDeviceFlow(): Promise<GitHubDeviceFlowStartResult> {
    const body = new URLSearchParams({
      client_id: this.clientId,
      scope: GITHUB_SYNC_SCOPE,
    });
    const { status, data } = await this.fetchJson(
      GITHUB_DEVICE_CODE_URL,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      },
      "发起 GitHub 登录",
    );
    if (status < 200 || status >= 300) {
      throw domainError("PROVIDER_ERROR", `发起 GitHub 登录失败（HTTP ${status}）`, status >= 500);
    }
    const parsed = z
      .object({
        device_code: z.string().min(1),
        user_code: z.string().min(1),
        verification_uri: z.string().url(),
        expires_in: z.number().int().positive().default(900),
        interval: z.number().int().min(1).max(60).default(5),
      })
      .safeParse(data);
    if (!parsed.success) {
      throw domainError(
        "PROVIDER_ERROR",
        "GitHub 登录响应缺少设备授权码，请确认 OAuth App 已开启 Device Flow",
      );
    }
    const pending: PendingDeviceFlow = {
      deviceCode: parsed.data.device_code,
      userCode: parsed.data.user_code,
      verificationUri: parsed.data.verification_uri,
      expiresAt: this.now() + parsed.data.expires_in * 1_000,
      intervalSec: parsed.data.interval,
    };
    await this.savePendingDeviceFlow(pending);
    return {
      userCode: pending.userCode,
      verificationUri: pending.verificationUri,
      expiresAt: pending.expiresAt,
      intervalSec: pending.intervalSec,
    };
  }

  async pollDeviceFlow(): Promise<GitHubDeviceFlowPollResult> {
    const pending = await this.loadPendingDeviceFlow();
    if (!pending) {
      return { status: "expired", message: "授权会话不存在或已取消，请重新发起连接" };
    }
    if (this.now() >= pending.expiresAt) {
      await this.clearPendingDeviceFlow();
      return { status: "expired", message: "设备授权码已过期，请重新点击连接 GitHub" };
    }

    const body = new URLSearchParams({
      client_id: this.clientId,
      device_code: pending.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    const { status, data } = await this.fetchJson(
      GITHUB_OAUTH_TOKEN_URL,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      },
      "查询 GitHub 授权状态",
    );
    if (status < 200 || status >= 300) {
      throw domainError(
        "PROVIDER_ERROR",
        `查询 GitHub 授权状态失败（HTTP ${status}）`,
        status >= 500,
      );
    }
    const payload = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    if (typeof payload.access_token === "string" && payload.access_token.length > 0) {
      const token = payload.access_token;
      const now = this.now();
      const refreshToken =
        typeof payload.refresh_token === "string" && payload.refresh_token.length > 0
          ? payload.refresh_token
          : undefined;
      const expiresIn =
        typeof payload.expires_in === "number" &&
        Number.isFinite(payload.expires_in) &&
        payload.expires_in > 0
          ? payload.expires_in
          : undefined;
      const refreshTokenExpiresIn =
        typeof payload.refresh_token_expires_in === "number" &&
        Number.isFinite(payload.refresh_token_expires_in) &&
        payload.refresh_token_expires_in > 0
          ? payload.refresh_token_expires_in
          : undefined;
      const user = await this.verifyTokenAndLoadUser(token, false);
      const existingGist = await this.findVaultGist(token).catch(() => undefined);
      const prev = await this.loadAuth();
      const stored: StoredAuth = {
        accessToken: token,
        ...(refreshToken ? { refreshToken } : {}),
        ...(expiresIn ? { expiresAt: now + expiresIn * 1_000 } : {}),
        ...(refreshTokenExpiresIn
          ? { refreshTokenExpiresAt: now + refreshTokenExpiresIn * 1_000 }
          : {}),
        login: user.login,
        ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
        authMethod: "device_flow",
        ...(existingGist?.id ? { gistId: existingGist.id } : {}),
        ...(prev?.login.toLowerCase() === user.login.toLowerCase() && prev.savedPassphrase
          ? { savedPassphrase: prev.savedPassphrase }
          : {}),
      };
      await this.saveAuth(stored);
      await this.clearPendingDeviceFlow();
      return { status: "connected", auth: toPublicAuthState(stored) };
    }

    const errCode = typeof payload.error === "string" ? payload.error : "authorization_pending";
    if (errCode === "authorization_pending") {
      return { status: "pending", intervalSec: pending.intervalSec };
    }
    if (errCode === "slow_down") {
      const nextInterval = Math.min(60, pending.intervalSec + 5);
      await this.savePendingDeviceFlow({ ...pending, intervalSec: nextInterval });
      return { status: "slow_down", intervalSec: nextInterval };
    }
    if (errCode === "access_denied") {
      await this.clearPendingDeviceFlow();
      return { status: "denied", message: "已取消 GitHub 授权" };
    }
    if (errCode === "expired_token" || errCode === "incorrect_device_code") {
      await this.clearPendingDeviceFlow();
      return { status: "expired", message: "设备授权码已失效，请重新发起连接" };
    }
    return {
      status: "pending",
      intervalSec: pending.intervalSec,
      message:
        typeof payload.error_description === "string" ? payload.error_description : undefined,
    };
  }

  async cancelDeviceFlow(): Promise<{ cancelled: true }> {
    await this.clearPendingDeviceFlow();
    return { cancelled: true };
  }

  async connectWithToken(token: string): Promise<GitHubSyncAuthState> {
    const trimmed = token.trim();
    if (!trimmed) {
      throw domainError("INVALID_MESSAGE", "请输入 GitHub Personal Access Token");
    }
    const user = await this.verifyTokenAndLoadUser(trimmed, true);
    const existingGist = await this.findVaultGist(trimmed).catch(() => undefined);
    const prev = await this.loadAuth();
    const stored: StoredAuth = {
      accessToken: trimmed,
      login: user.login,
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      authMethod: "pat",
      ...(existingGist?.id ? { gistId: existingGist.id } : {}),
      ...(prev?.login.toLowerCase() === user.login.toLowerCase() && prev.savedPassphrase
        ? { savedPassphrase: prev.savedPassphrase }
        : {}),
    };
    await this.saveAuth(stored);
    await this.clearPendingDeviceFlow();
    return toPublicAuthState(stored);
  }

  async disconnect(): Promise<{ disconnected: true }> {
    await this.storageArea.remove([GITHUB_SYNC_AUTH_STORAGE_KEY, GITHUB_SYNC_PENDING_STORAGE_KEY]);
    return { disconnected: true };
  }

  async clearSavedPassphrase(): Promise<GitHubSyncAuthState> {
    const auth = await this.loadAuth();
    if (!auth) return { state: "disconnected" };
    const { savedPassphrase: _removed, ...rest } = auth;
    await this.saveAuth(rest);
    return toPublicAuthState(rest);
  }

  private async refreshAccessToken(auth: StoredAuth): Promise<StoredAuth | undefined> {
    if (auth.authMethod !== "device_flow" || !auth.refreshToken) return undefined;
    if (auth.refreshTokenExpiresAt !== undefined && this.now() >= auth.refreshTokenExpiresAt) {
      return undefined;
    }
    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
    });
    try {
      const { status, data } = await this.fetchJson(
        GITHUB_OAUTH_TOKEN_URL,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
        },
        "刷新 GitHub 授权",
      );
      if (status < 200 || status >= 300 || !data || typeof data !== "object") {
        return undefined;
      }
      const payload = data as Record<string, unknown>;
      if (typeof payload.access_token !== "string" || payload.access_token.length === 0) {
        return undefined;
      }
      const now = this.now();
      const nextRefresh =
        typeof payload.refresh_token === "string" && payload.refresh_token.length > 0
          ? payload.refresh_token
          : auth.refreshToken;
      const expiresIn =
        typeof payload.expires_in === "number" &&
        Number.isFinite(payload.expires_in) &&
        payload.expires_in > 0
          ? payload.expires_in
          : undefined;
      const refreshExpiresIn =
        typeof payload.refresh_token_expires_in === "number" &&
        Number.isFinite(payload.refresh_token_expires_in) &&
        payload.refresh_token_expires_in > 0
          ? payload.refresh_token_expires_in
          : undefined;
      const { expiresAt: _oldExp, refreshTokenExpiresAt: _oldRefreshExp, ...rest } = auth;
      const updated: StoredAuth = {
        ...rest,
        accessToken: payload.access_token,
        refreshToken: nextRefresh,
        ...(expiresIn ? { expiresAt: now + expiresIn * 1_000 } : {}),
        ...(refreshExpiresIn
          ? { refreshTokenExpiresAt: now + refreshExpiresIn * 1_000 }
          : auth.refreshTokenExpiresAt
            ? { refreshTokenExpiresAt: auth.refreshTokenExpiresAt }
            : {}),
      };
      await this.saveAuth(updated);
      return updated;
    } catch {
      return undefined;
    }
  }

  private async withValidAuth<T>(
    auth: StoredAuth,
    run: (currentAuth: StoredAuth) => Promise<T>,
  ): Promise<T> {
    let activeAuth = auth;
    if (
      activeAuth.refreshToken &&
      activeAuth.expiresAt !== undefined &&
      this.now() >= activeAuth.expiresAt - 60_000
    ) {
      const refreshed = await this.refreshAccessToken(activeAuth);
      if (refreshed) activeAuth = refreshed;
    }
    try {
      return await run(activeAuth);
    } catch (error) {
      if (readSyncErrorCode(error) === "auth_expired" && activeAuth.refreshToken) {
        const refreshed = await this.refreshAccessToken(activeAuth);
        if (refreshed) {
          return await run(refreshed);
        }
      }
      throw error;
    }
  }

  async status(): Promise<GitHubSyncStatusResult> {
    const auth = await this.loadAuth();
    if (!auth) {
      return { auth: { state: "disconnected" } };
    }
    const snapshot = await this.settings.getSnapshot();
    const local = await collectLocalConfigSyncState(snapshot, {
      database: this.database,
      storageArea: this.storageArea,
      extensionVersion: this.extensionVersion,
    });
    try {
      return await this.withValidAuth(auth, async (currentAuth) => {
        const gist = await this.findVaultGist(currentAuth.accessToken, currentAuth.gistId);
        if (!gist) {
          const nextAuth = currentAuth.gistId ? { ...currentAuth, gistId: undefined } : currentAuth;
          if (currentAuth.gistId) {
            const { gistId: _dropped, ...cleaned } = currentAuth;
            await this.saveAuth(cleaned);
          }
          return {
            auth: toPublicAuthState(nextAuth),
            sync: { found: false, history: [], localSummary: local.summary },
          };
        }
        if (gist.id !== currentAuth.gistId) {
          await this.saveAuth({ ...currentAuth, gistId: gist.id });
        }
        const { envelope, sizeBytes } = await this.readEnvelopeFromGist(gist);
        const history = await this.buildHistoryForGist(gist, envelope.summary, sizeBytes);
        const sync: ConfigSyncStatusResult = {
          found: true,
          id: history[0]?.id ?? gist.id,
          updatedAt: envelope.updatedAt,
          sizeBytes,
          summary: envelope.summary,
          history,
          localSummary: local.summary,
        };
        return {
          auth: toPublicAuthState({ ...currentAuth, gistId: gist.id }),
          sync,
        };
      });
    } catch (error) {
      return {
        auth: toPublicAuthState(auth),
        syncError: readErrorMessage(error, "读取 GitHub 云端同步状态失败"),
        syncErrorCode: readSyncErrorCode(error),
      };
    }
  }

  async push(
    options: {
      passphrase?: string | undefined;
      rememberPassphrase?: boolean | undefined;
      expectedUpdatedAt?: number | undefined;
    } = {},
  ): Promise<GitHubSyncPushResult> {
    const auth = await this.loadAuth();
    if (!auth) {
      throw domainError("PERMISSION_DENIED", "请先连接 GitHub 账号");
    }
    const { passphrase } = this.resolvePassphrase(auth, options.passphrase);
    const snapshot = await this.settings.getSnapshot();
    const local = await collectLocalConfigSyncState(snapshot, {
      database: this.database,
      storageArea: this.storageArea,
      extensionVersion: this.extensionVersion,
    });

    return this.withValidAuth(auth, async (activeAuth) => {
      const existingGist = await this.findVaultGist(activeAuth.accessToken, activeAuth.gistId);
      let legacyEnvelopeToMigrate:
        | { envelope: ConfigSyncEnvelope; sizeBytes: number; rawContent: string }
        | undefined;
      if (existingGist) {
        try {
          const currentRemote = await this.readEnvelopeFromGist(existingGist);
          if (
            options.expectedUpdatedAt !== undefined &&
            currentRemote.envelope.updatedAt > options.expectedUpdatedAt
          ) {
            throw domainError(
              "REVISION_CONFLICT",
              "GitHub 云端配置已被其他设备更新，请先刷新状态或拉取后再上传",
            );
          }
          if (!existingGist.files[GITHUB_SYNC_INDEX_FILENAME]) {
            legacyEnvelopeToMigrate = currentRemote;
          }
        } catch (error) {
          if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            (error as { code?: unknown }).code === "REVISION_CONFLICT"
          ) {
            throw error;
          }
        }
      }

      const now = this.now();
      const payload = buildConfigSyncPayload(snapshot, local, now, {
        includeServerConnection: true,
      });
      const envelope = await encryptConfigSyncPayloadWithSecret(
        payload,
        passphrase,
        githubDomainContext(activeAuth.login),
        local.summary,
        { iterations: this.iterations, updatedAt: now },
      );
      const serialized = JSON.stringify(envelope);
      const serializedSize = byteLength(serialized);
      const versionId = createSnapshotId(envelope.updatedAt);

      const existingManaged = existingGist
        ? ((await this.readManagedSnapshotsFromGist(existingGist)) ?? [])
        : [];
      const files: Record<string, { content: string } | null> = {
        [GITHUB_SYNC_GIST_FILENAME]: { content: serialized },
        [githubSnapshotFilename(versionId)]: { content: serialized },
      };

      const nextSnapshots: ConfigSyncHistoryItem[] = [
        {
          id: versionId,
          updatedAt: envelope.updatedAt,
          sizeBytes: serializedSize,
          summary: envelope.summary,
        },
        ...existingManaged,
      ];

      if (existingManaged.length === 0 && legacyEnvelopeToMigrate) {
        const legacyId = createSnapshotId(legacyEnvelopeToMigrate.envelope.updatedAt);
        files[githubSnapshotFilename(legacyId)] = { content: legacyEnvelopeToMigrate.rawContent };
        nextSnapshots.push({
          id: legacyId,
          updatedAt: legacyEnvelopeToMigrate.envelope.updatedAt,
          sizeBytes: legacyEnvelopeToMigrate.sizeBytes,
          summary: legacyEnvelopeToMigrate.envelope.summary,
        });
      }

      const sortedSnapshots = nextSnapshots.sort((left, right) => right.updatedAt - left.updatedAt);
      const keptSnapshots = sortedSnapshots.slice(0, GITHUB_SYNC_MAX_SNAPSHOTS);
      const overflowSnapshots = sortedSnapshots.slice(GITHUB_SYNC_MAX_SNAPSHOTS);
      for (const dropped of overflowSnapshots) {
        if (dropped.id) {
          files[githubSnapshotFilename(dropped.id)] = null;
        }
      }
      files[GITHUB_SYNC_INDEX_FILENAME] = {
        content: JSON.stringify({ version: 1, snapshots: keptSnapshots }),
      };

      const requestUrl = existingGist
        ? `${GITHUB_API_BASE}/gists/${encodeURIComponent(existingGist.id)}`
        : `${GITHUB_API_BASE}/gists`;
      const method = existingGist ? "PATCH" : "POST";
      const body = existingGist
        ? {
            description: GITHUB_SYNC_GIST_DESCRIPTION,
            files,
          }
        : {
            description: GITHUB_SYNC_GIST_DESCRIPTION,
            public: false,
            files,
          };

      const { status, data } = await this.fetchJson(
        requestUrl,
        {
          method,
          headers: this.githubApiHeaders(activeAuth.accessToken, true),
          body: JSON.stringify(body),
        },
        "上传加密配置到 GitHub",
      );
      if (status < 200 || status >= 300) {
        this.throwForGitHubApiStatus(status, data, "上传加密配置到 GitHub");
      }
      const savedGist = GitHubGistSchema.parse(data);
      const remember = options.rememberPassphrase !== false;
      const { savedPassphrase: _prevPassphrase, ...authWithoutPassphrase } = activeAuth;
      await this.saveAuth({
        ...authWithoutPassphrase,
        gistId: savedGist.id,
        ...(remember ? { savedPassphrase: passphrase } : {}),
      });

      return {
        ok: true,
        id: versionId,
        gistId: savedGist.id,
        updatedAt: envelope.updatedAt,
        sizeBytes: serializedSize,
        summary: envelope.summary,
        historyCount: keptSnapshots.length,
      };
    });
  }

  async pull(
    options: {
      passphrase?: string | undefined;
      rememberPassphrase?: boolean | undefined;
      mode?: ConfigSyncPullMode | undefined;
      version?: string | undefined;
    } = {},
  ): Promise<GitHubSyncPullResult> {
    const auth = await this.loadAuth();
    if (!auth) {
      throw domainError("PERMISSION_DENIED", "请先连接 GitHub 账号");
    }
    const { passphrase } = this.resolvePassphrase(auth, options.passphrase);
    const mode: ConfigSyncPullMode = options.mode ?? "replace";
    const current = await this.settings.getSnapshot();

    return this.withValidAuth(auth, async (activeAuth) => {
      const baseGist = await this.findVaultGist(activeAuth.accessToken, activeAuth.gistId);
      if (!baseGist) return { found: false };

      let targetGist = baseGist;
      let targetFilename = GITHUB_SYNC_GIST_FILENAME;
      if (options.version) {
        if (GitHubSyncSnapshotIdSchema.safeParse(options.version).success) {
          targetFilename = githubSnapshotFilename(options.version);
        } else {
          const revResp = await this.fetchJson(
            `${GITHUB_API_BASE}/gists/${encodeURIComponent(baseGist.id)}/${encodeURIComponent(options.version)}`,
            { method: "GET", headers: this.githubApiHeaders(activeAuth.accessToken) },
            "读取 GitHub 历史配置版本",
          );
          if (revResp.status < 200 || revResp.status >= 300) {
            this.throwForGitHubApiStatus(revResp.status, revResp.data, "读取 GitHub 历史配置版本");
          }
          targetGist = GitHubGistSchema.parse(revResp.data);
        }
      }

      const { envelope, sizeBytes } = await this.readEnvelopeFromGist(targetGist, targetFilename);
      const payload = await decryptConfigSyncEnvelopeWithSecret(
        envelope,
        passphrase,
        githubDomainContext(activeAuth.login),
        "解密失败：同步口令与加密该 GitHub 云端配置时使用的口令不一致",
      );

      const persistedSettings = await applyRestoredConfigSyncPayload(
        current,
        payload,
        mode,
        {
          settings: this.settings,
          database: this.database,
          storageArea: this.storageArea,
        },
        { includeServerConnection: true },
      );

      const remember = options.rememberPassphrase !== false;
      const { savedPassphrase: _prevPassphrase, ...authWithoutPassphrase } = activeAuth;
      await this.saveAuth({
        ...authWithoutPassphrase,
        gistId: baseGist.id,
        ...(remember ? { savedPassphrase: passphrase } : {}),
      });

      const history = await this.buildHistoryForGist(baseGist, envelope.summary, sizeBytes);
      return {
        found: true,
        id: options.version ?? history[0]?.id ?? baseGist.id,
        updatedAt: envelope.updatedAt,
        sizeBytes,
        summary: envelope.summary,
        history,
        settings: persistedSettings,
      };
    });
  }

  async deleteBackup(
    options: { version?: string | undefined; versions?: string[] | undefined } = {},
  ): Promise<GitHubSyncDeleteResult> {
    const auth = await this.loadAuth();
    if (!auth) {
      throw domainError("PERMISSION_DENIED", "请先连接 GitHub 账号");
    }
    return this.withValidAuth(auth, async (activeAuth) => {
      const gist = await this.findVaultGist(activeAuth.accessToken, activeAuth.gistId);
      if (!gist) {
        return { ok: true, deleted: false, deletedCount: 0 };
      }

      const targetIds = new Set<string>();
      if (options.version) targetIds.add(options.version);
      for (const id of options.versions ?? []) {
        if (id) targetIds.add(id);
      }

      // Full Gist deletion when no specific snapshot version(s) are specified
      if (targetIds.size === 0) {
        const { status, data } = await this.fetchJson(
          `${GITHUB_API_BASE}/gists/${encodeURIComponent(gist.id)}`,
          { method: "DELETE", headers: this.githubApiHeaders(activeAuth.accessToken) },
          "删除 GitHub 云端配置备份",
        );
        if (status !== 204 && (status < 200 || status >= 300) && status !== 404) {
          this.throwForGitHubApiStatus(status, data, "删除 GitHub 云端配置备份");
        }
        const { gistId: _removed, ...rest } = activeAuth;
        await this.saveAuth(rest);
        return { ok: true, deleted: status !== 404 };
      }

      const managed = await this.readManagedSnapshotsFromGist(gist);
      if (!managed || managed.length === 0) {
        throw domainError(
          "INVALID_MESSAGE",
          "该旧版云端备份尚未升级为多文件快照，请先执行一次「一键上传」或使用「删除全部」",
        );
      }

      const matchedIds = new Set<string>();
      for (const id of targetIds) {
        if (managed.some((item) => item.id === id) || gist.files[githubSnapshotFilename(id)]) {
          matchedIds.add(id);
        }
      }
      if (matchedIds.size === 0) {
        return { ok: true, deleted: false, deletedCount: 0 };
      }

      const remaining = managed.filter((item) => !item.id || !matchedIds.has(item.id));
      if (remaining.length === 0) {
        const { status, data } = await this.fetchJson(
          `${GITHUB_API_BASE}/gists/${encodeURIComponent(gist.id)}`,
          { method: "DELETE", headers: this.githubApiHeaders(activeAuth.accessToken) },
          "删除 GitHub 云端配置备份",
        );
        if (status !== 204 && (status < 200 || status >= 300) && status !== 404) {
          this.throwForGitHubApiStatus(status, data, "删除 GitHub 云端配置备份");
        }
        const { gistId: _removed, ...rest } = activeAuth;
        await this.saveAuth(rest);
        return { ok: true, deleted: true, deletedCount: matchedIds.size };
      }

      const files: Record<string, { content: string } | null> = {};
      for (const id of matchedIds) {
        files[githubSnapshotFilename(id)] = null;
      }
      files[GITHUB_SYNC_INDEX_FILENAME] = {
        content: JSON.stringify({ version: 1, snapshots: remaining }),
      };

      const latestId = managed[0]?.id;
      const nextLatestId = remaining[0]?.id;
      if (latestId && matchedIds.has(latestId) && nextLatestId) {
        const { rawContent } = await this.readEnvelopeFromGist(
          gist,
          githubSnapshotFilename(nextLatestId),
        );
        files[GITHUB_SYNC_GIST_FILENAME] = { content: rawContent };
      }

      const { status, data } = await this.fetchJson(
        `${GITHUB_API_BASE}/gists/${encodeURIComponent(gist.id)}`,
        {
          method: "PATCH",
          headers: this.githubApiHeaders(activeAuth.accessToken, true),
          body: JSON.stringify({
            description: GITHUB_SYNC_GIST_DESCRIPTION,
            files,
          }),
        },
        "删除指定的 GitHub 云端快照",
      );
      if (status < 200 || status >= 300) {
        this.throwForGitHubApiStatus(status, data, "删除指定的 GitHub 云端快照");
      }
      return { ok: true, deleted: true, deletedCount: matchedIds.size };
    });
  }
}
