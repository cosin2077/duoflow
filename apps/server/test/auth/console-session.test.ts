import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthConfig } from "../../src/auth/auth-tenant.js";
import {
  CONSOLE_SESSION_COOKIE,
  CONSOLE_SESSION_TTL_MS,
  createConsoleSessionStore,
} from "../../src/auth/console-session.js";

function makeRequest(cookie?: string, headers: Record<string, string> = {}): FastifyRequest {
  return {
    headers: {
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    protocol: "http",
  } as unknown as FastifyRequest;
}

function makeReplyCapture(): { reply: FastifyReply; getSetCookie: () => string } {
  let setCookie = "";
  const reply = {
    header(name: string, value: unknown) {
      if (name.toLowerCase() === "set-cookie") setCookie = String(value);
      return reply;
    },
  } as unknown as FastifyReply;
  return { reply, getSetCookie: () => setCookie };
}

test("ConsoleSessionStore 默认签发 30 天持久化 Cookie 且落盘不保存明文 Session ID", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "wa-console-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storageFile = path.join(dir, "console-sessions.json");
  let currentTime = Date.UTC(2026, 0, 1, 0, 0, 0);
  const adminUser = { username: "admin", password: "pw1", token: "tok1" };
  const authConfig: AuthConfig = {
    users: [adminUser],
    multiUser: true,
  };

  const store1 = createConsoleSessionStore(authConfig, {
    storageFile,
    now: () => currentTime,
  });
  const session = store1.create(adminUser);
  await store1.flush();

  assert.equal(CONSOLE_SESSION_TTL_MS, 30 * 24 * 60 * 60 * 1000);
  assert.equal(session.expiresAt, currentTime + CONSOLE_SESSION_TTL_MS);

  const capture = makeReplyCapture();
  store1.setCookie(
    makeRequest(undefined, { "x-forwarded-proto": "https" }),
    capture.reply,
    session,
  );
  const cookieHeader = capture.getSetCookie();
  assert.match(cookieHeader, /Max-Age=2592000/);
  assert.match(cookieHeader, /Expires=Sat, 31 Jan 2026 00:00:00 GMT/);
  assert.match(cookieHeader, /HttpOnly/);
  assert.match(cookieHeader, /SameSite=Lax/);
  assert.match(cookieHeader, /Secure/);

  // 落盘文件权限为 0600，且不包含原始 Cookie 值（仅存 SHA-256 哈希）。
  const fileStat = await stat(storageFile);
  assert.equal(fileStat.mode & 0o777, 0o600);
  const rawDisk = await readFile(storageFile, "utf8");
  assert.equal(rawDisk.includes(session.id), false);

  // 模拟服务重启：新实例可恢复会话，且 2 天后访问会自动滑动续期 30 天。
  currentTime += 2 * 24 * 60 * 60 * 1000;
  const store2 = createConsoleSessionStore(authConfig, {
    storageFile,
    now: () => currentTime,
  });
  const req = makeRequest(`${CONSOLE_SESSION_COOKIE}=${session.id}`);
  const resolved = store2.resolveUser(req);
  assert.ok(resolved);
  assert.equal(resolved.user.username, "admin");
  assert.equal(resolved.session.csrfToken, session.csrfToken);
  assert.equal(resolved.session.expiresAt, currentTime + CONSOLE_SESSION_TTL_MS);
  await store2.flush();

  // 再次重启，确认滑动续期后的过期时间已持久化（原 30 天过后仍有效）。
  currentTime += 29 * 24 * 60 * 60 * 1000;
  const store3 = createConsoleSessionStore(authConfig, {
    storageFile,
    now: () => currentTime,
  });
  assert.ok(store3.resolveUser(req));

  // 超过 30 天无访问后失效。
  currentTime += CONSOLE_SESSION_TTL_MS + 1000;
  assert.equal(store3.resolveUser(req), null);
});

test("ConsoleSessionStore 在凭据轮换或损坏落盘文件时安全失效/降级", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "wa-console-session-rot-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storageFile = path.join(dir, "console-sessions.json");
  const baseTime = Date.UTC(2026, 0, 1, 0, 0, 0);

  const adminV1 = { username: "admin", password: "pw1", token: "tok1" };
  const authV1: AuthConfig = {
    users: [adminV1],
    multiUser: true,
  };
  const store1 = createConsoleSessionStore(authV1, {
    storageFile,
    now: () => baseTime,
  });
  const session = store1.create(adminV1);
  await store1.flush();

  // 密码或 Token 轮换后重启，旧持久化会话立即失效。
  const authV2: AuthConfig = {
    users: [{ username: "admin", password: "pw2", token: "tok1" }],
    multiUser: true,
  };
  const store2 = createConsoleSessionStore(authV2, {
    storageFile,
    now: () => baseTime + 1000,
  });
  assert.equal(store2.resolveUser(makeRequest(`${CONSOLE_SESSION_COOKIE}=${session.id}`)), null);

  // 损坏的会话文件不会导致启动崩溃，仅发出告警。
  await writeFile(storageFile, "{not valid json", "utf8");
  const warnings: string[] = [];
  const store3 = createConsoleSessionStore(authV2, {
    storageFile,
    now: () => baseTime + 2000,
    warn: (msg) => warnings.push(msg),
  });
  assert.equal(warnings.length, 1);
  assert.equal(store3.resolveUser(makeRequest(`${CONSOLE_SESSION_COOKIE}=${session.id}`)), null);
});
