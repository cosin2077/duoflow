import crypto from "node:crypto";
import fs from "node:fs";
import type { FastifyReply, FastifyRequest } from "fastify";
import { errorMessage, isNodeError } from "../shared/errors.js";
import { durableWriteFile } from "../storage/durable-file.js";
import type { AuthConfig, AuthUser } from "./auth-tenant.js";

export const CONSOLE_SESSION_COOKIE = "duoflow_console_sid";
export const CONSOLE_CSRF_HEADER = "x-duoflow-csrf";
export const CONSOLE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const DEFAULT_REFRESH_THRESHOLD_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 512;
const SESSION_FILE_VERSION = 1;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export interface ConsoleSessionRecord {
  readonly id: string;
  readonly idHash: string;
  readonly username: string;
  readonly csrfToken: string;
  readonly createdAt: number;
  expiresAt: number;
}

interface StoredConsoleSession {
  readonly idHash: string;
  readonly username: string;
  readonly csrfToken: string;
  readonly fingerprint: string;
  readonly createdAt: number;
  expiresAt: number;
}

interface PersistedSessionFile {
  readonly version: number;
  readonly sessions: readonly StoredConsoleSession[];
}

export interface ConsoleSessionStoreOptions {
  readonly storageFile?: string;
  readonly ttlMs?: number;
  readonly refreshThresholdMs?: number;
  readonly now?: () => number;
  readonly warn?: (message: string) => void;
}

export interface ConsoleSessionStore {
  create(user: AuthUser): ConsoleSessionRecord;
  get(request: FastifyRequest): ConsoleSessionRecord | null;
  resolveUser(request: FastifyRequest): { user: AuthUser; session: ConsoleSessionRecord } | null;
  resolveUserFromCookieHeader(
    cookieHeader: string | undefined,
  ): { user: AuthUser; session: ConsoleSessionRecord } | null;
  /** Non-sliding session validity check for active WebSockets (never extends expiresAt). */
  isSessionHashValid(idHash: string): boolean;
  /** Subscribe to explicit session revocations (logout, credential mismatch, expiry eviction). */
  onRevoked(listener: (idHash: string) => void): () => void;
  verifyCsrf(request: FastifyRequest, session: ConsoleSessionRecord): boolean;
  destroy(request: FastifyRequest): void;
  setCookie(request: FastifyRequest, reply: FastifyReply, session: ConsoleSessionRecord): void;
  clearCookie(request: FastifyRequest, reply: FastifyReply): void;
  flush(): Promise<void>;
}

function secureEqual(actual: string, expected: string): boolean {
  const actualHash = crypto.createHash("sha256").update(actual, "utf8").digest();
  const expectedHash = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

function hashSessionId(sid: string): string {
  return crypto.createHash("sha256").update(sid, "utf8").digest("hex");
}

function userCredentialFingerprint(user: AuthUser): string {
  return crypto
    .createHash("sha256")
    .update(`${user.username}\0${user.password ?? ""}\0${user.token ?? ""}`, "utf8")
    .digest("hex");
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name && value) cookies[name] = value;
  }
  return cookies;
}

function isSecureRequest(request: FastifyRequest): boolean {
  const forwarded = request.headers["x-forwarded-proto"];
  if (typeof forwarded === "string") {
    const first = forwarded.split(",", 1)[0]?.trim().toLowerCase();
    if (first === "https") return true;
  }
  return request.protocol === "https";
}

function isValidStoredSession(value: unknown): value is StoredConsoleSession {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.idHash === "string" &&
    SHA256_HEX_RE.test(candidate.idHash) &&
    typeof candidate.username === "string" &&
    candidate.username.length > 0 &&
    typeof candidate.csrfToken === "string" &&
    candidate.csrfToken.length >= 16 &&
    typeof candidate.fingerprint === "string" &&
    SHA256_HEX_RE.test(candidate.fingerprint) &&
    typeof candidate.createdAt === "number" &&
    Number.isFinite(candidate.createdAt) &&
    typeof candidate.expiresAt === "number" &&
    Number.isFinite(candidate.expiresAt)
  );
}

export function createConsoleSessionStore(
  authConfig: AuthConfig,
  options: ConsoleSessionStoreOptions = {},
): ConsoleSessionStore {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? CONSOLE_SESSION_TTL_MS;
  const refreshThresholdMs =
    options.refreshThresholdMs ?? Math.min(DEFAULT_REFRESH_THRESHOLD_MS, Math.floor(ttlMs / 4));
  const storageFile = options.storageFile;
  const warn = options.warn;

  const sessions = new Map<string, StoredConsoleSession>();
  let dirty = false;
  let persistPromise: Promise<void> | null = null;

  const findMatchingUser = (stored: StoredConsoleSession): AuthUser | null => {
    const user = authConfig.users.find((candidate) => candidate.username === stored.username);
    if (!user) return null;
    if (!secureEqual(stored.fingerprint, userCredentialFingerprint(user))) return null;
    return user;
  };

  const serializeSessions = (): string => {
    const payload: PersistedSessionFile = {
      version: SESSION_FILE_VERSION,
      sessions: [...sessions.values()],
    };
    return `${JSON.stringify(payload)}\n`;
  };

  const schedulePersist = (): void => {
    if (!storageFile) return;
    dirty = true;
    if (persistPromise) return;
    const run = async (): Promise<void> => {
      try {
        while (dirty) {
          dirty = false;
          await durableWriteFile(storageFile, serializeSessions(), { mode: 0o600 });
        }
      } catch (error) {
        warn?.(`Console 会话持久化失败：${errorMessage(error)}`);
      } finally {
        persistPromise = null;
        if (dirty) schedulePersist();
      }
    };
    persistPromise = run();
  };

  const revokedListeners = new Set<(idHash: string) => void>();
  const notifyRevoked = (idHash: string): void => {
    for (const listener of revokedListeners) {
      try {
        listener(idHash);
      } catch {
        // Isolate listener failures.
      }
    }
  };

  const deleteSessionHash = (idHash: string, notifyEvenIfMissing = false): boolean => {
    const deleted = sessions.delete(idHash);
    if (deleted || notifyEvenIfMissing) {
      notifyRevoked(idHash);
    }
    return deleted;
  };

  const prune = (timestamp: number): boolean => {
    let changed = false;
    for (const [idHash, record] of sessions) {
      if (record.expiresAt <= timestamp) {
        deleteSessionHash(idHash);
        changed = true;
      }
    }
    while (sessions.size > MAX_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      if (!oldestKey) break;
      deleteSessionHash(oldestKey);
      changed = true;
    }
    return changed;
  };

  const loadFromDisk = (): void => {
    if (!storageFile) return;
    let raw: string;
    try {
      raw = fs.readFileSync(storageFile, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return;
      warn?.(`读取 Console 会话文件失败：${errorMessage(error)}`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch (error) {
      warn?.(`解析 Console 会话文件失败，已忽略损坏数据：${errorMessage(error)}`);
      return;
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      (parsed as Record<string, unknown>).version !== SESSION_FILE_VERSION ||
      !Array.isArray((parsed as Record<string, unknown>).sessions)
    ) {
      warn?.("Console 会话文件格式不兼容，已忽略旧数据");
      return;
    }
    const timestamp = now();
    const rawEntries = (parsed as { sessions: unknown[] }).sessions;
    const valid: StoredConsoleSession[] = [];
    let dropped = false;
    for (const entry of rawEntries) {
      if (!isValidStoredSession(entry)) {
        dropped = true;
        continue;
      }
      if (entry.expiresAt <= timestamp || !findMatchingUser(entry)) {
        dropped = true;
        continue;
      }
      valid.push({ ...entry });
    }
    valid.sort((a, b) => a.expiresAt - b.expiresAt);
    const kept = valid.length > MAX_SESSIONS ? valid.slice(valid.length - MAX_SESSIONS) : valid;
    if (kept.length < valid.length) dropped = true;
    for (const entry of kept) {
      sessions.set(entry.idHash, entry);
    }
    if (dropped) schedulePersist();
  };

  loadFromDisk();

  const getByCookieHeader = (
    cookieHeader: string | undefined,
  ): { stored: StoredConsoleSession; session: ConsoleSessionRecord } | null => {
    const cookies = parseCookieHeader(cookieHeader);
    const sid = cookies[CONSOLE_SESSION_COOKIE];
    if (!sid || sid.length < 32 || sid.length > 128) return null;
    const idHash = hashSessionId(sid);
    const stored = sessions.get(idHash);
    if (!stored) return null;
    const timestamp = now();
    if (stored.expiresAt <= timestamp) {
      deleteSessionHash(idHash);
      schedulePersist();
      return null;
    }
    const nextExpiresAt = timestamp + ttlMs;
    if (nextExpiresAt - stored.expiresAt >= refreshThresholdMs) {
      stored.expiresAt = nextExpiresAt;
      // Refresh insertion order so active sessions are not evicted before idle ones.
      sessions.delete(idHash);
      sessions.set(idHash, stored);
      schedulePersist();
    }
    return {
      stored,
      session: {
        id: sid,
        idHash: stored.idHash,
        username: stored.username,
        csrfToken: stored.csrfToken,
        createdAt: stored.createdAt,
        expiresAt: stored.expiresAt,
      },
    };
  };

  const getByRequest = (
    request: FastifyRequest,
  ): { stored: StoredConsoleSession; session: ConsoleSessionRecord } | null =>
    getByCookieHeader(request.headers.cookie);

  const resolveFromCookieHeader = (
    cookieHeader: string | undefined,
  ): { user: AuthUser; session: ConsoleSessionRecord } | null => {
    const resolved = getByCookieHeader(cookieHeader);
    if (!resolved) return null;
    const user = findMatchingUser(resolved.stored);
    if (!user) {
      deleteSessionHash(resolved.stored.idHash);
      schedulePersist();
      return null;
    }
    return { user, session: resolved.session };
  };

  return {
    create(user) {
      const timestamp = now();
      prune(timestamp);
      const id = crypto.randomBytes(32).toString("base64url");
      const idHash = hashSessionId(id);
      const csrfToken = crypto.randomBytes(24).toString("base64url");
      const stored: StoredConsoleSession = {
        idHash,
        username: user.username,
        csrfToken,
        fingerprint: userCredentialFingerprint(user),
        createdAt: timestamp,
        expiresAt: timestamp + ttlMs,
      };
      sessions.set(idHash, stored);
      prune(timestamp);
      schedulePersist();
      return {
        id,
        idHash,
        username: stored.username,
        csrfToken: stored.csrfToken,
        createdAt: stored.createdAt,
        expiresAt: stored.expiresAt,
      };
    },
    get(request) {
      return getByRequest(request)?.session ?? null;
    },
    resolveUser(request) {
      return resolveFromCookieHeader(request.headers.cookie);
    },
    resolveUserFromCookieHeader(cookieHeader) {
      return resolveFromCookieHeader(cookieHeader);
    },
    isSessionHashValid(idHash) {
      if (!idHash) return false;
      const stored = sessions.get(idHash);
      if (!stored) return false;
      const timestamp = now();
      if (stored.expiresAt <= timestamp) {
        deleteSessionHash(idHash);
        schedulePersist();
        return false;
      }
      const user = findMatchingUser(stored);
      if (!user) {
        deleteSessionHash(idHash);
        schedulePersist();
        return false;
      }
      return true;
    },
    onRevoked(listener) {
      revokedListeners.add(listener);
      return () => {
        revokedListeners.delete(listener);
      };
    },
    verifyCsrf(request, session) {
      const supplied = request.headers[CONSOLE_CSRF_HEADER];
      if (typeof supplied !== "string" || !supplied) return false;
      return secureEqual(supplied, session.csrfToken);
    },
    destroy(request) {
      const cookies = parseCookieHeader(request.headers.cookie);
      const sid = cookies[CONSOLE_SESSION_COOKIE];
      if (!sid) return;
      const idHash = hashSessionId(sid);
      if (deleteSessionHash(idHash, true)) {
        schedulePersist();
      }
    },
    setCookie(request, reply, session) {
      const remainingSeconds = Math.max(1, Math.round((session.expiresAt - now()) / 1000));
      const attrs = [
        `${CONSOLE_SESSION_COOKIE}=${session.id}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${remainingSeconds}`,
        `Expires=${new Date(session.expiresAt).toUTCString()}`,
      ];
      if (isSecureRequest(request)) attrs.push("Secure");
      reply.header("set-cookie", attrs.join("; "));
    },
    clearCookie(request, reply) {
      const attrs = [
        `${CONSOLE_SESSION_COOKIE}=`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=0",
        "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      ];
      if (isSecureRequest(request)) attrs.push("Secure");
      reply.header("set-cookie", attrs.join("; "));
    },
    async flush() {
      while (persistPromise || dirty) {
        if (!persistPromise && dirty) schedulePersist();
        if (persistPromise) await persistPromise;
      }
    },
  };
}
