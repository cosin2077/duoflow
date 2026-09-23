import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import {
  DriveAuthBrokerError,
  type DriveAuthBrokerLike,
} from "../../src/drive-auth/drive-auth-broker.js";

const API = "/web-assist/api";

function brokerStub(): DriveAuthBrokerLike {
  let polls = 0;
  return {
    complete: async () => {},
    fail: () => {},
    start: async (_owner, scope) => ({
      state: `state-${scope}-${"x".repeat(40)}`,
      authorizeUrl: "https://accounts.google.com/auth",
      scope:
        scope === "drive"
          ? "https://www.googleapis.com/auth/drive"
          : "https://www.googleapis.com/auth/drive.file",
      expiresAt: Date.now() + 600000,
    }),
    poll: async () => {
      polls += 1;
      return polls === 1
        ? { status: "pending" }
        : {
            status: "completed",
            token: {
              access_token: "access",
              refresh_token: "refresh",
              token_type: "Bearer",
              expires_in: 3600,
              scope: "https://www.googleapis.com/auth/drive.file",
            },
          };
    },
    refresh: async (_owner, scope, refreshToken) => ({
      access_token: `fresh-${scope}`,
      refresh_token: refreshToken,
      token_type: "Bearer",
      expires_in: 3600,
      scope:
        scope === "drive"
          ? "https://www.googleapis.com/auth/drive"
          : "https://www.googleapis.com/auth/drive.file",
    }),
  };
}

test("Drive OAuth BFF 绑定 Server 用户、scope 和 token 响应", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-drive-auth-routes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_USERS: "alice|password|token-alice" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false, driveAuthBroker: brokerStub() });
  t.after(() => app.close());
  const headers = { authorization: "Bearer token-alice" };

  const start = await app.inject({
    method: "POST",
    url: `${API}/drive/oauth/start`,
    headers,
    payload: { scope: "drive.file" },
  });
  assert.equal(start.statusCode, 200);
  assert.equal(start.json().scope, "https://www.googleapis.com/auth/drive.file");
  const state = start.json().state;

  const pending = await app.inject({
    method: "GET",
    url: `${API}/drive/oauth/poll?state=${encodeURIComponent(state)}`,
    headers,
  });
  assert.deepEqual(pending.json(), { ok: true, status: "pending" });
  const done = await app.inject({
    method: "GET",
    url: `${API}/drive/oauth/poll?state=${encodeURIComponent(state)}`,
    headers,
  });
  assert.equal(done.statusCode, 200);
  assert.equal(done.json().access_token, "access");
  assert.equal(done.json().refresh_token, "refresh");

  const refresh = await app.inject({
    method: "POST",
    url: `${API}/drive/oauth/refresh`,
    headers,
    payload: { scope: "drive", refreshToken: "refresh" },
  });
  assert.equal(refresh.statusCode, 200);
  assert.equal(refresh.json().scope, "https://www.googleapis.com/auth/drive");
});

test("未配置 Drive OAuth broker 时不注册 BFF 路由或 capability", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-drive-auth-no-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root, WA_AUTH_TOKEN: "token" }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const response = await app.inject({
    method: "POST",
    url: `${API}/drive/oauth/start`,
    headers: { authorization: "Bearer token" },
    payload: { scope: "drive.file" },
  });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().code, "NOT_FOUND");
  const health = await app.inject({
    method: "GET",
    url: `${API}/health`,
    headers: { authorization: "Bearer token" },
  });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().capabilities.includes("drive_auth_managed"), false);
});

test("Drive OAuth 回调允许失败结果并保持未认证入口", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-drive-auth-callback-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let failedState = "";
  const broker: DriveAuthBrokerLike = {
    start: async () => ({
      state: `state-${"x".repeat(40)}`,
      authorizeUrl: "https://accounts.google.com/auth",
      scope: "https://www.googleapis.com/auth/drive.file",
      expiresAt: Date.now() + 600000,
    }),
    complete: async () => {
      throw new Error("unexpected complete");
    },
    fail: (state) => {
      failedState = state;
    },
    poll: async () => ({ status: "pending" }),
    refresh: async () => ({
      access_token: "fresh",
      token_type: "Bearer",
      scope: "https://www.googleapis.com/auth/drive.file",
    }),
  };
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_USERS: "alice|password|token-alice" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false, driveAuthBroker: broker });
  t.after(() => app.close());
  const state = `state-${"x".repeat(40)}`;
  const response = await app.inject({
    method: "GET",
    url: `${API}/drive/oauth/callback?state=${state}&error=authorization_failed`,
  });
  assert.equal(response.statusCode, 200);
  assert.equal(failedState, state);
});

test("Drive OAuth BFF 暴露已脱敏的 broker 诊断错误", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-drive-auth-route-error-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const broker: DriveAuthBrokerLike = {
    start: async () => {
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_SCOPE_NOT_ALLOWED",
        "当前 Drive OAuth 客户端未允许所请求权限",
        403,
      );
    },
    complete: async () => {},
    fail: () => {},
    poll: async () => ({ status: "pending" }),
    refresh: async () => {
      throw new DriveAuthBrokerError(
        "DRIVE_AUTH_REAUTH_REQUIRED",
        "Drive OAuth 刷新凭据已失效，请重新授权",
        502,
      );
    },
  };
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_USERS: "alice|password|token-alice" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false, driveAuthBroker: broker });
  t.after(() => app.close());
  const headers = { authorization: "Bearer token-alice" };

  const start = await app.inject({
    method: "POST",
    url: `${API}/drive/oauth/start`,
    headers,
    payload: { scope: "drive" },
  });
  assert.equal(start.statusCode, 403);
  assert.deepEqual(start.json(), {
    ok: false,
    code: "DRIVE_AUTH_SCOPE_NOT_ALLOWED",
    error: "当前 Drive OAuth 客户端未允许所请求权限",
    requestId: start.json().requestId,
  });

  const refresh = await app.inject({
    method: "POST",
    url: `${API}/drive/oauth/refresh`,
    headers,
    payload: { scope: "drive.file", refreshToken: "expired" },
  });
  assert.equal(refresh.statusCode, 502);
  assert.equal(refresh.json().code, "DRIVE_AUTH_REAUTH_REQUIRED");
  assert.equal(refresh.json().error, "Drive OAuth 刷新凭据已失效，请重新授权");
});
