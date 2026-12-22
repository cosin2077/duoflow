import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { SERVER_VERSION } from "../../src/version.js";

const API = "/duoflow/api";

function extractCookie(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const item of list) {
    const first = item.split(";", 1)[0] ?? "";
    if (first.startsWith(`${name}=`)) return first;
  }
  return "";
}

test("Console UI HTML 与静态资源可访问、包含安全响应头且支持所有挂载路径", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "secret-token", WA_ROOT_API_ALIAS: "true" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  for (const [url, expectedBase] of [
    ["/", "/console"],
    ["/duoflow/console", "/duoflow/console"],
    ["/duoflow/console/", "/duoflow/console"],
    ["/console", "/console"],
    ["/duoflow/api/console", "/duoflow/api/console"],
    ["/api/console", "/api/console"],
  ] as const) {
    const res = await app.inject({ method: "GET", url });
    assert.equal(res.statusCode, 200, `${url} 应返回 200`);
    assert.match(String(res.headers["content-type"]), /^text\/html/);
    assert.match(String(res.headers["content-security-policy"]), /script-src 'self'/);
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.match(res.body, new RegExp(`content="${expectedBase}"`));
    assert.match(
      res.body,
      new RegExp(`href="${expectedBase}/assets/console\\.css\\?v=${SERVER_VERSION}"`),
    );
    assert.match(
      res.body,
      new RegExp(`src="${expectedBase}/assets/app\\.js\\?v=${SERVER_VERSION}"`),
    );
  }

  const cssRes = await app.inject({ method: "GET", url: "/duoflow/console/assets/console.css" });
  assert.equal(cssRes.statusCode, 200);
  assert.match(String(cssRes.headers["content-type"]), /^text\/css/);
  assert.match(cssRes.body, /--bg-app/);

  const appJsRes = await app.inject({ method: "GET", url: "/api/console/assets/app.js" });
  assert.equal(appJsRes.statusCode, 200);
  assert.match(String(appJsRes.headers["content-type"]), /^application\/javascript/);
  assert.match(appJsRes.body, /renderOverviewView/);

  const missingAsset = await app.inject({
    method: "GET",
    url: "/duoflow/console/assets/../package.json",
  });
  assert.equal(missingAsset.statusCode, 404);

  const unknownAsset = await app.inject({
    method: "GET",
    url: "/duoflow/console/assets/nonexistent.js",
  });
  assert.equal(unknownAsset.statusCode, 404);
});

test("Console 鉴权：Basic/Token 登录、HttpOnly Cookie、CSRF 校验、任务列表与登出", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-auth-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: "admin|super-pass|admin-token\noperator|op-pass|op-token",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  // 1. 未登录时 auth/me 返回 authenticated: false，overview 返回 401
  const meAnon = await app.inject({ method: "GET", url: `${API}/console/auth/me` });
  assert.equal(meAnon.statusCode, 200);
  assert.equal(meAnon.json().authenticated, false);
  assert.equal(meAnon.json().authRequired, true);
  assert.equal(meAnon.json().multiUser, true);

  const overviewAnon = await app.inject({ method: "GET", url: `${API}/console/overview` });
  assert.equal(overviewAnon.statusCode, 401);

  // 2. 错误密码登录返回 401
  const badLogin = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "password", username: "admin", password: "wrong" },
  });
  assert.equal(badLogin.statusCode, 401);

  // 3. 正确密码登录返回 200 + HttpOnly Cookie + csrfToken
  const loginRes = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "password", username: "admin", password: "super-pass" },
  });
  assert.equal(loginRes.statusCode, 200);
  const loginBody = loginRes.json();
  assert.equal(loginBody.authenticated, true);
  assert.equal(loginBody.supportsPassword, true);
  assert.equal(loginBody.supportsToken, true);
  assert.equal(loginBody.user.username, "admin");
  assert.ok(typeof loginBody.csrfToken === "string" && loginBody.csrfToken.length >= 32);
  const setCookie = String(loginRes.headers["set-cookie"] ?? "");
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const adminCookie = extractCookie(loginRes.headers["set-cookie"], "duoflow_console_sid");
  assert.ok(adminCookie.startsWith("duoflow_console_sid="));

  const meAuthed = await app.inject({
    method: "GET",
    url: `${API}/console/auth/me`,
    headers: { cookie: adminCookie },
  });
  assert.equal(meAuthed.statusCode, 200);
  assert.equal(meAuthed.json().authenticated, true);
  assert.equal(meAuthed.json().supportsPassword, true);
  assert.equal(meAuthed.json().supportsToken, true);

  // 4. 携带 Cookie 调用 GET overview / tasks / trajectories 成功
  const overviewRes = await app.inject({
    method: "GET",
    url: `${API}/console/overview`,
    headers: { cookie: adminCookie },
  });
  assert.equal(overviewRes.statusCode, 200);
  const overview = overviewRes.json();
  assert.equal(overview.ok, true);
  assert.equal(overview.server.version, SERVER_VERSION);
  assert.equal(overview.server.username, "admin");
  assert.equal(overview.remote.onlineClients, 0);
  assert.equal(overview.trajectories.total, 0);

  // 5. Cookie 写操作缺少 x-duoflow-csrf 返回 403 CSRF_FAILED
  const noCsrfTask = await app.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    headers: { cookie: adminCookie },
    payload: {
      action: "agent.run",
      target: { clientId: "client-1" },
      input: { text: "check status" },
    },
  });
  assert.equal(noCsrfTask.statusCode, 403);
  assert.equal(noCsrfTask.json().code, "CSRF_FAILED");

  // 6. 携带正确 x-duoflow-csrf 创建远控任务成功，并可在 GET /remote-control/tasks 检索到
  const createTask = await app.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    headers: {
      cookie: adminCookie,
      "x-duoflow-csrf": loginBody.csrfToken,
    },
    payload: {
      action: "agent.run",
      target: { clientId: "client-1" },
      input: { text: "check status" },
    },
  });
  assert.equal(createTask.statusCode, 201);
  const createdTaskId = createTask.json().task.taskId;

  const listTasks = await app.inject({
    method: "GET",
    url: `${API}/remote-control/tasks?clientId=client-1&status=queued&limit=10`,
    headers: { cookie: adminCookie },
  });
  assert.equal(listTasks.statusCode, 200);
  assert.equal(listTasks.json().tasks.length, 1);
  assert.equal(listTasks.json().tasks[0].taskId, createdTaskId);

  // 7. 另一位用户用 Token 登录，无法看到 admin 的任务（多租户隔离）
  const opLogin = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "token", token: "op-token" },
  });
  assert.equal(opLogin.statusCode, 200);
  assert.equal(opLogin.json().user.username, "operator");
  const opCookie = extractCookie(opLogin.headers["set-cookie"], "duoflow_console_sid");

  const opTasks = await app.inject({
    method: "GET",
    url: `${API}/remote-control/tasks`,
    headers: { cookie: opCookie },
  });
  assert.equal(opTasks.statusCode, 200);
  assert.equal(opTasks.json().tasks.length, 0);

  // 8. 登出需校验 CSRF；携带正确 CSRF 登出后 Cookie 失效
  const badLogout = await app.inject({
    method: "POST",
    url: `${API}/console/auth/logout`,
    headers: { cookie: adminCookie },
  });
  assert.equal(badLogout.statusCode, 403);

  const logoutRes = await app.inject({
    method: "POST",
    url: `${API}/console/auth/logout`,
    headers: {
      cookie: adminCookie,
      "x-duoflow-csrf": loginBody.csrfToken,
    },
  });
  assert.equal(logoutRes.statusCode, 200);
  assert.equal(logoutRes.json().authenticated, false);

  const afterLogout = await app.inject({
    method: "GET",
    url: `${API}/console/overview`,
    headers: { cookie: adminCookie },
  });
  assert.equal(afterLogout.statusCode, 401);
});

test("Console 回环无鉴权开发模式自动签发会话", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-noauth-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const meRes = await app.inject({ method: "GET", url: `${API}/console/auth/me` });
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.json().authenticated, true);
  assert.equal(meRes.json().authRequired, false);
  assert.ok(meRes.json().csrfToken);
});
