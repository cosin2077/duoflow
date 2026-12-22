import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthConfig, AuthUser } from "./auth-tenant.js";

export const CONSOLE_SESSION_COOKIE = "duoflow_console_sid";
export const CONSOLE_CSRF_HEADER = "x-duoflow-csrf";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 512;

export interface ConsoleSessionRecord {
  readonly id: string;
  readonly username: string;
  readonly csrfToken: string;
  readonly createdAt: number;
  expiresAt: number;
}

export interface ConsoleSessionStore {
  create(user: AuthUser): ConsoleSessionRecord;
  get(request: FastifyRequest): ConsoleSessionRecord | null;
  resolveUser(request: FastifyRequest): { user: AuthUser; session: ConsoleSessionRecord } | null;
  verifyCsrf(request: FastifyRequest, session: ConsoleSessionRecord): boolean;
  destroy(request: FastifyRequest): void;
  setCookie(request: FastifyRequest, reply: FastifyReply, session: ConsoleSessionRecord): void;
  clearCookie(request: FastifyRequest, reply: FastifyReply): void;
}

function secureEqual(actual: string, expected: string): boolean {
  const actualHash = crypto.createHash("sha256").update(actual, "utf8").digest();
  const expectedHash = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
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

export function createConsoleSessionStore(
  authConfig: AuthConfig,
  now: () => number = Date.now,
): ConsoleSessionStore {
  const sessions = new Map<string, ConsoleSessionRecord>();

  const prune = (timestamp: number): void => {
    for (const [id, record] of sessions) {
      if (record.expiresAt <= timestamp) sessions.delete(id);
    }
    while (sessions.size > MAX_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      if (!oldestKey) break;
      sessions.delete(oldestKey);
    }
  };

  const getByRequest = (request: FastifyRequest): ConsoleSessionRecord | null => {
    const cookies = parseCookieHeader(request.headers.cookie);
    const sid = cookies[CONSOLE_SESSION_COOKIE];
    if (!sid || sid.length < 32 || sid.length > 128) return null;
    const record = sessions.get(sid);
    if (!record) return null;
    const timestamp = now();
    if (record.expiresAt <= timestamp) {
      sessions.delete(sid);
      return null;
    }
    record.expiresAt = timestamp + SESSION_TTL_MS;
    return record;
  };

  return {
    create(user) {
      const timestamp = now();
      prune(timestamp);
      const id = crypto.randomBytes(32).toString("base64url");
      const csrfToken = crypto.randomBytes(24).toString("base64url");
      const record: ConsoleSessionRecord = {
        id,
        username: user.username,
        csrfToken,
        createdAt: timestamp,
        expiresAt: timestamp + SESSION_TTL_MS,
      };
      sessions.set(id, record);
      return record;
    },
    get(request) {
      return getByRequest(request);
    },
    resolveUser(request) {
      const session = getByRequest(request);
      if (!session) return null;
      const user = authConfig.users.find((candidate) => candidate.username === session.username);
      if (!user) {
        sessions.delete(session.id);
        return null;
      }
      return { user, session };
    },
    verifyCsrf(request, session) {
      const supplied = request.headers[CONSOLE_CSRF_HEADER];
      if (typeof supplied !== "string" || !supplied) return false;
      return secureEqual(supplied, session.csrfToken);
    },
    destroy(request) {
      const cookies = parseCookieHeader(request.headers.cookie);
      const sid = cookies[CONSOLE_SESSION_COOKIE];
      if (sid) sessions.delete(sid);
    },
    setCookie(request, reply, session) {
      const maxAge = Math.floor(SESSION_TTL_MS / 1000);
      const attrs = [
        `${CONSOLE_SESSION_COOKIE}=${session.id}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${maxAge}`,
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
      ];
      if (isSecureRequest(request)) attrs.push("Secure");
      reply.header("set-cookie", attrs.join("; "));
    },
  };
}
