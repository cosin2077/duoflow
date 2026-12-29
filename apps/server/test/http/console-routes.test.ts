import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
    assert.match(res.body, /<meta name="duoflow-console-app" content="server-console">/);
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

test("Console 概览与远控透出 A2A 1.0 状态、节点版本与预约执行且保持 A2A Bearer-only 边界", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-a2a-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_TOKEN: "a2a-bearer-secret",
      WA_A2A_ORIGIN: "https://agent.example.org",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const loginRes = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "token", token: "a2a-bearer-secret" },
  });
  assert.equal(loginRes.statusCode, 200);
  const { csrfToken } = loginRes.json();
  const cookie = extractCookie(loginRes.headers["set-cookie"], "duoflow_console_sid");

  // 1. 注册一个支持 A2A 1.0 的节点和一个旧版节点，clients 列表应保留 a2aVersion
  const registerA2a = await app.inject({
    method: "POST",
    url: `${API}/remote-control/pull`,
    headers: { authorization: "Bearer a2a-bearer-secret" },
    payload: {
      registerOnly: true,
      endpoint: {
        a2aVersion: "1.0",
        clientId: "node-a2a",
        clientName: "Desktop A2A",
        documentId: "doc-1",
        documentSequence: 1,
        tab: {
          tabId: "tab-1",
          host: "example.com",
          url: "https://example.com/",
          title: "Example",
          state: "ready",
        },
      },
    },
  });
  assert.equal(registerA2a.statusCode, 200);

  const registerLegacy = await app.inject({
    method: "POST",
    url: `${API}/remote-control/pull`,
    headers: { authorization: "Bearer a2a-bearer-secret" },
    payload: {
      registerOnly: true,
      endpoint: {
        clientId: "node-legacy",
        clientName: "Legacy Node",
        documentId: "doc-2",
        documentSequence: 1,
        tab: {
          tabId: "tab-2",
          host: "example.org",
          url: "https://example.org/",
          title: "Legacy",
          state: "ready",
        },
      },
    },
  });
  assert.equal(registerLegacy.statusCode, 200);

  const clientsRes = await app.inject({
    method: "GET",
    url: `${API}/remote-control/clients`,
    headers: { cookie },
  });
  assert.equal(clientsRes.statusCode, 200);
  const clients = clientsRes.json().clients as Array<{ clientId: string; a2aVersion?: string }>;
  assert.equal(clients.find((c) => c.clientId === "node-a2a")?.a2aVersion, "1.0");
  assert.equal(clients.find((c) => c.clientId === "node-legacy")?.a2aVersion, undefined);

  // 2. 通过 Console Cookie + CSRF 创建预约远控任务（notBefore），并拒绝过期/超窗预约
  const futureNotBefore = Date.now() + 30 * 60 * 1000;
  const scheduledRes = await app.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    headers: { cookie, "x-duoflow-csrf": csrfToken },
    payload: {
      action: "tab.open_run",
      target: { clientId: "node-a2a", conversation: { mode: "new" } },
      input: { text: "check nightly build", url: "https://example.com/" },
      notBefore: futureNotBefore,
    },
  });
  assert.equal(scheduledRes.statusCode, 201);
  assert.equal(scheduledRes.json().task.blockedReason, `scheduled:${futureNotBefore}`);

  const pastRes = await app.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    headers: { cookie, "x-duoflow-csrf": csrfToken },
    payload: {
      action: "agent.run",
      target: { clientId: "node-a2a" },
      input: { text: "past schedule" },
      notBefore: Date.now() - 10_000,
    },
  });
  assert.equal(pastRes.statusCode, 400);

  // 3. 通过 A2A Bearer 入口创建一条 A2A 任务，核对 overview 统计与能力摘要
  const a2aTaskRes = await app.inject({
    method: "POST",
    url: `${API}/a2a/message:send`,
    headers: {
      authorization: "Bearer a2a-bearer-secret",
      "a2a-version": "1.0",
      "content-type": "application/a2a+json",
    },
    payload: {
      message: {
        messageId: "msg-console-a2a-1",
        role: "ROLE_USER",
        parts: [{ text: "read page title" }],
      },
      configuration: { returnImmediately: true },
      metadata: {
        duoflow: {
          clientId: "node-a2a",
          url: "https://example.com/",
          notBefore: futureNotBefore + 60_000,
        },
      },
    },
  });
  assert.equal(a2aTaskRes.statusCode, 200);

  // 4. Console Cookie 仍不得直接访问 A2A 端点（保持 Bearer-only 边界）
  const cookieA2aRes = await app.inject({
    method: "GET",
    url: `${API}/a2a/tasks`,
    headers: { cookie, "a2a-version": "1.0" },
  });
  assert.equal(cookieA2aRes.statusCode, 401);

  // 5. Console overview 准确汇总 A2A 开关、Card URL、A2A 节点数、A2A 任务数和预约数
  const overviewRes = await app.inject({
    method: "GET",
    url: `${API}/console/overview`,
    headers: { cookie },
  });
  assert.equal(overviewRes.statusCode, 200);
  const overview = overviewRes.json();
  assert.ok(overview.server.capabilities.includes("a2a_1_0"));
  assert.equal(overview.a2a.enabled, true);
  assert.equal(overview.a2a.origin, "https://agent.example.org");
  assert.equal(overview.a2a.cardUrl, "https://agent.example.org/.well-known/agent-card.json");
  assert.equal(overview.a2a.endpointUrl, "https://agent.example.org/duoflow/api/a2a");
  assert.equal(overview.a2a.nodeCount, 1);
  assert.equal(overview.a2a.taskCount, 1);
  assert.equal(overview.a2a.activeCount, 1);
  assert.equal(overview.a2a.scheduledCount, 2);
  assert.equal(overview.remote.a2aNodeCount, 1);
  assert.equal(overview.remote.scheduledCount, 2);
});

test("Console 登录会话跨服务重启持久化（30 天 Cookie），登出后重启仍失效且不可经由文件接口读取", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-persist-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "persist-secret-token" },
    { projectDir: root },
  );

  // 1. 首次启动并登录，确认 Cookie 为 30 天（2592000 秒）且带 Expires
  const app1 = await buildApp({ config, logger: false });
  const loginRes = await app1.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "token", token: "persist-secret-token" },
  });
  assert.equal(loginRes.statusCode, 200);
  const csrfToken = loginRes.json().csrfToken as string;
  const setCookie = String(loginRes.headers["set-cookie"] ?? "");
  assert.match(setCookie, /Max-Age=2592000/);
  assert.match(setCookie, /Expires=/);
  const cookie = extractCookie(loginRes.headers["set-cookie"], "duoflow_console_sid");
  assert.ok(cookie.startsWith("duoflow_console_sid="));
  await app1.close();

  // 2. 重启后仍保持已登录状态，auth/me 刷新持久化 Cookie，overview 与写操作均可正常使用
  const app2 = await buildApp({ config, logger: false });
  const meAfterRestart = await app2.inject({
    method: "GET",
    url: `${API}/console/auth/me`,
    headers: { cookie },
  });
  assert.equal(meAfterRestart.statusCode, 200);
  assert.equal(meAfterRestart.json().authenticated, true);
  assert.equal(meAfterRestart.json().csrfToken, csrfToken);
  assert.match(String(meAfterRestart.headers["set-cookie"] ?? ""), /Max-Age=/);

  const overviewAfterRestart = await app2.inject({
    method: "GET",
    url: `${API}/console/overview`,
    headers: { cookie },
  });
  assert.equal(overviewAfterRestart.statusCode, 200);

  // 文件工作区不得读取会话持久化文件
  const readSessionFile = await app2.inject({
    method: "POST",
    url: `${API}/fs/read`,
    headers: { authorization: "Bearer persist-secret-token" },
    payload: { path: "duoflow-data/console-sessions.json" },
  });
  assert.equal(readSessionFile.statusCode, 403);
  assert.equal(readSessionFile.json().code, "SENSITIVE_FILE");

  // 3. 登出并重启后，旧 Cookie 彻底失效
  const logoutRes = await app2.inject({
    method: "POST",
    url: `${API}/console/auth/logout`,
    headers: { cookie, "x-duoflow-csrf": csrfToken },
  });
  assert.equal(logoutRes.statusCode, 200);
  assert.match(String(logoutRes.headers["set-cookie"] ?? ""), /Max-Age=0/);
  await app2.close();

  const app3 = await buildApp({ config, logger: false });
  t.after(() => app3.close());
  const overviewAfterLogoutRestart = await app3.inject({
    method: "GET",
    url: `${API}/console/overview`,
    headers: { cookie },
  });
  assert.equal(overviewAfterLogoutRestart.statusCode, 401);
});

test("tenant collaboration, durable access controls and explicit parent links", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-collaboration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: "admin|super-pass|admin-token\noperator|op-pass|op-token",
      WA_A2A_ORIGIN: "https://agent.example.org",
    },
    { projectDir: root },
  );
  let app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const login = await app.inject({
    method: "POST",
    url: API + "/console/auth/login",
    payload: { mode: "password", username: "admin", password: "super-pass" },
  });
  const cookie = extractCookie(login.headers["set-cookie"], "duoflow_console_sid");
  const session = { cookie, "x-duoflow-csrf": login.json().csrfToken };
  const admin = { authorization: "Bearer admin-token" };
  const other = { authorization: "Bearer op-token" };
  const get = async (headers: typeof admin) =>
    (await app.inject({ url: API + "/console/collaboration", headers })).json();
  const create = (clientId: string, headers = admin, parentTaskId?: string) =>
    app.inject({
      method: "POST",
      url: API + "/remote-control/tasks",
      headers,
      payload: {
        action: "agent.run",
        target: { clientId },
        input: { text: "test instruction" },
        parentTaskId,
      },
    });
  const first = (await create("desktop")).json().task;
  const send = (messageId: string, parentTaskId: string) =>
    app.inject({
      method: "POST",
      url: API + "/a2a/message:send",
      headers: { ...admin, "a2a-version": "1.0" },
      payload: {
        message: { messageId, role: "ROLE_USER", parts: [{ text: "check" }] },
        configuration: { returnImmediately: true },
        metadata: {
          duoflow: {
            controllerId: "desktop",
            clientId: "laptop",
            url: "https://example.test",
            parentTaskId,
          },
        },
      },
    });
  const second = await send("m1", first.taskId);
  assert.equal(second.statusCode, 200);
  const child = second.json().task.id;
  assert.equal((await send("m1", child)).statusCode, 409);
  assert.equal((await create("desktop", other, first.taskId)).statusCode, 400);
  assert.equal((await get(other)).nodes.length, 0);
  const third = (await create("desktop", admin, child)).json().task;
  const access = {
    revision: 0,
    remote: true,
    a2a: true,
    rpc: true,
    devices: [{ clientId: "laptop", remote: false, a2a: false, rpc: false }],
  };
  const save = (headers: Record<string, string>) =>
    app.inject({ method: "PUT", url: API + "/console/access", headers, payload: access });
  assert.equal((await save({ cookie })).statusCode, 403);
  assert.equal((await save(admin)).statusCode, 403);
  assert.equal((await save(session)).statusCode, 200);
  assert.equal((await save(session)).statusCode, 409);
  assert.equal((await send("m2", first.taskId)).statusCode, 403);
  assert.equal((await create("", admin)).statusCode, 403);
  assert.equal((await create("laptop", other)).statusCode, 201);
  assert.equal(
    (
      await app.inject({
        url: API + "/remote-control/clients/laptop/conversations",
        headers: admin,
      })
    ).statusCode,
    403,
  );
  await app.close();
  app = await buildApp({ config, logger: false });
  const data = await get(admin);
  assert.equal(data.access.revision, 1);
  assert.equal(data.nodes.length, 3);
  assert.equal(data.nodes[1].controllerId, "desktop");
  assert.equal(data.nodes[1].parentTaskId, first.taskId);
  assert.equal(data.nodes[2].parentTaskId, child);
  assert.equal(data.nodes[2].taskId, third.taskId);
  assert.equal(JSON.stringify(data).includes("test instruction"), false);
  assert.equal((await create("laptop")).statusCode, 403);
  assert.equal((await create("desktop")).statusCode, 201);
});

test("GET /console/clients merges online, persistent offline, and legacy trajectories, and supports CSRF-protected archival", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-clients-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_USERS: "admin|super-pass|admin-token" },
    { projectDir: root },
  );
  let app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const loginRes = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "password", username: "admin", password: "super-pass" },
  });
  assert.equal(loginRes.statusCode, 200);
  const csrfToken = loginRes.json().csrfToken as string;
  const cookie = extractCookie(loginRes.headers["set-cookie"], "duoflow_console_sid");
  const bearer = { authorization: "Bearer admin-token" };
  const session = { cookie, "x-duoflow-csrf": csrfToken };

  // 1. Register an online client "Mac Chrome"
  const regOnline = await app.inject({
    method: "POST",
    url: `${API}/remote-control/pull`,
    headers: bearer,
    payload: {
      registerOnly: true,
      endpoint: {
        a2aVersion: "1.0",
        clientId: "ext:mac-live",
        clientName: "Mac Chrome",
        documentId: "doc-mac-1",
        documentSequence: 1,
        tab: {
          tabId: "tab-1",
          host: "example.com",
          url: "https://example.com/",
          title: "Example",
          state: "ready",
        },
      },
    },
  });
  assert.equal(regOnline.statusCode, 200);

  // 2. Register and then disconnect a second client "Linux Laptop"
  const regOffline = await app.inject({
    method: "POST",
    url: `${API}/remote-control/pull`,
    headers: bearer,
    payload: {
      registerOnly: true,
      endpoint: {
        clientId: "ext:linux-off",
        clientName: "Linux Laptop",
        documentId: "doc-lin-1",
        documentSequence: 1,
        tab: {
          tabId: "tab-2",
          host: "news.ycombinator.com",
          url: "https://news.ycombinator.com/",
          title: "HN",
          state: "ready",
        },
      },
    },
  });
  assert.equal(regOffline.statusCode, 200);
  const discOffline = await app.inject({
    method: "POST",
    url: `${API}/remote-control/clients/disconnect`,
    headers: bearer,
    payload: { clientId: "ext:linux-off" },
  });
  assert.equal(discOffline.statusCode, 200);

  // 3. Upload a legacy name-only trajectory matching "Mac Chrome" (should merge into ext:mac-live)
  //    and another legacy name-only trajectory for "Legacy Helium" (should become synthetic name:Legacy Helium)
  const makeTrace = (runId: string, clientName: string) => ({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "completed",
    runs: [
      {
        runId,
        traceId: `trace_${runId}`,
        scriptVersion: "0.100.5",
        origin: "https://example.com",
        mode: "guarded",
        source: "user",
        input: { prompt: "hi" },
        startedAt: 1_764_000_000_000,
        endedAt: 1_764_000_001_000,
        durationMs: 1000,
        outcome: "completed",
        taskOutcome: "completed",
        taskOutcomes: [],
        recordingComplete: true,
        calls: [],
        tools: [],
        errors: [],
        metrics: {
          durationMs: 1000,
          modelWorkMs: 500,
          modelCalls: 1,
          toolCalls: 0,
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
        },
      },
    ],
    meta: {
      runId,
      traceId: `trace_${runId}`,
      conversationId: `conv_${runId}`,
      title: `Run ${runId}`,
      origin: "https://example.com",
      clientName,
      extensionVersion: "0.100.5",
    },
  });

  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `${API}/trajectories`,
        headers: bearer,
        payload: makeTrace("r1", "Mac Chrome"),
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `${API}/trajectories`,
        headers: bearer,
        payload: makeTrace("r2", "Legacy Helium"),
      })
    ).statusCode,
    200,
  );

  // 4. GET /console/clients returns all 3 devices (1 online + 2 offline, with legacy Mac merged)
  const listRes = await app.inject({
    method: "GET",
    url: `${API}/console/clients`,
    headers: { cookie },
  });
  assert.equal(listRes.statusCode, 200);
  const listBody = listRes.json();
  assert.equal(listBody.onlineCount, 1);
  assert.equal(listBody.offlineCount, 2);
  assert.equal(listBody.totalCount, 3);
  assert.equal(listBody.archivedCount, 0);

  const mac = listBody.clients.find((c: { clientId: string }) => c.clientId === "ext:mac-live");
  const linux = listBody.clients.find((c: { clientId: string }) => c.clientId === "ext:linux-off");
  const helium = listBody.clients.find(
    (c: { clientId: string }) => c.clientId === "name:Legacy Helium",
  );
  assert.ok(mac);
  assert.equal(mac.online, true);
  assert.equal(mac.synthetic, false);
  assert.equal(mac.trajectoryCount, 1);
  assert.equal(mac.extensionVersion, "0.100.5");

  assert.ok(linux);
  assert.equal(linux.online, false);
  assert.equal(linux.synthetic, false);
  assert.ok(linux.lastDisconnectedAt > 0);

  assert.ok(helium);
  assert.equal(helium.online, false);
  assert.equal(helium.synthetic, true);
  assert.equal(helium.trajectoryCount, 1);

  // Overview includes onlineClients / offlineClients / totalClients / archivedClients
  const ovRes = await app.inject({
    method: "GET",
    url: `${API}/console/overview`,
    headers: { cookie },
  });
  assert.equal(ovRes.statusCode, 200);
  assert.equal(ovRes.json().remote.onlineClients, 1);
  assert.equal(ovRes.json().remote.offlineClients, 2);
  assert.equal(ovRes.json().remote.totalClients, 3);
  assert.equal(ovRes.json().remote.archivedClients, 0);

  // 5. Archiving requires CSRF, rejects online device with 409, and succeeds for offline device
  const noCsrf = await app.inject({
    method: "POST",
    url: `${API}/console/clients/ext:linux-off/archive`,
    headers: { cookie },
    payload: { archived: true },
  });
  assert.equal(noCsrf.statusCode, 403);

  const archiveOnline = await app.inject({
    method: "POST",
    url: `${API}/console/clients/ext:mac-live/archive`,
    headers: session,
    payload: { archived: true },
  });
  assert.equal(archiveOnline.statusCode, 409);

  const archiveOffline = await app.inject({
    method: "POST",
    url: `${API}/console/clients/ext:linux-off/archive`,
    headers: session,
    payload: { archived: true },
  });
  assert.equal(archiveOffline.statusCode, 200);
  assert.equal(archiveOffline.json().client.archived, true);

  // 6. Restart server — persistent directory & archive state survive restart
  await app.close();
  app = await buildApp({ config, logger: false });

  const afterRestart = await app.inject({
    method: "GET",
    url: `${API}/console/clients`,
    headers: bearer,
  });
  assert.equal(afterRestart.statusCode, 200);
  const bodyAfter = afterRestart.json();
  assert.equal(bodyAfter.onlineCount, 0);
  assert.equal(bodyAfter.offlineCount, 2); // mac-live (now offline) + name:Legacy Helium
  assert.equal(bodyAfter.archivedCount, 1); // linux-off
  const linuxAfter = bodyAfter.clients.find(
    (c: { clientId: string }) => c.clientId === "ext:linux-off",
  );
  assert.equal(linuxAfter.archived, true);

  // Restore linux-off
  const relogin = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "password", username: "admin", password: "super-pass" },
  });
  const cookie2 = extractCookie(relogin.headers["set-cookie"], "duoflow_console_sid");
  const restoreRes = await app.inject({
    method: "POST",
    url: `${API}/console/clients/ext:linux-off/archive`,
    headers: { cookie: cookie2, "x-duoflow-csrf": relogin.json().csrfToken },
    payload: { archived: false },
  });
  assert.equal(restoreRes.statusCode, 200);
  assert.equal(restoreRes.json().client.archived, undefined);
});

test("online devices keep stable name order across alternating heartbeats", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "duoflow-console-stable-sort-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "stable-token" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const bearer = { authorization: "Bearer stable-token" };
  let seq = 1;
  const register = (clientId: string, clientName: string) =>
    app.inject({
      method: "POST",
      url: `${API}/remote-control/pull`,
      headers: bearer,
      payload: {
        registerOnly: true,
        endpoint: {
          clientId,
          clientName,
          documentId: `doc-${clientId}`,
          documentSequence: seq++,
          tab: {
            tabId: `tab-${clientId}`,
            host: "example.com",
            url: "https://example.com/",
            title: "Example",
            state: "ready",
          },
        },
      },
    });

  // Register Zebra first, then Alpha later (so Alpha has newer lastSeenAt)
  assert.equal((await register("ext:zebra", "DuoFlow Browser · Zebra")).statusCode, 200);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal((await register("ext:alpha", "DuoFlow Browser · Alpha")).statusCode, 200);

  const list1 = (
    await app.inject({ method: "GET", url: `${API}/console/clients`, headers: bearer })
  ).json();
  assert.deepEqual(
    list1.clients.map((c: { clientId: string }) => c.clientId),
    ["ext:alpha", "ext:zebra"],
  );

  // Now Zebra heartbeats AFTER Alpha — order must stay stably Alpha then Zebra
  await new Promise((r) => setTimeout(r, 15));
  assert.equal((await register("ext:zebra", "DuoFlow Browser · Zebra")).statusCode, 200);

  const list2 = (
    await app.inject({ method: "GET", url: `${API}/console/clients`, headers: bearer })
  ).json();
  assert.deepEqual(
    list2.clients.map((c: { clientId: string }) => c.clientId),
    ["ext:alpha", "ext:zebra"],
  );
});

test("Console 启动加载态、异步骨架屏与总览看板动效/图标资源完整输出", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-polish-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const htmlRes = await app.inject({ method: "GET", url: "/duoflow/console" });
  assert.equal(htmlRes.statusCode, 200);
  assert.match(htmlRes.body, /class="df-boot"[^>]*role="status"/);
  assert.match(htmlRes.body, /class="df-boot-card"/);
  assert.match(htmlRes.body, /class="df-boot-orb"/);
  assert.match(htmlRes.body, /class="df-boot-bar"/);

  const [cssRes, collabRes, overviewRes, utilsRes, i18nRes, appRes] = await Promise.all([
    app.inject({ method: "GET", url: "/duoflow/console/assets/console.css" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/view-collaboration.js" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/view-overview.js" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/utils.js" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/i18n.js" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/app.js" }),
  ]);

  assert.equal(cssRes.statusCode, 200);
  for (const selector of [
    ".df-boot-card",
    ".df-loading-card",
    ".df-loading-inline",
    ".df-skeleton {",
    ".df-inspector-skeleton",
    ".df-card-header-nowrap .df-card-title",
    ".df-ov-hero",
    ".df-kpi-icon",
    ".df-enter-card",
  ]) {
    assert.ok(cssRes.body.includes(selector), `console.css 应包含 ${selector}`);
  }
  assert.match(
    cssRes.body,
    /\.df-loading-badge\s*\{[^}]*border-radius:\s*999px/s,
    ".df-loading-badge 应为圆形以配合旋转光环",
  );
  assert.match(
    cssRes.body,
    /\.df-loading-badge-ring\s*\{[^}]*border-radius:\s*999px/s,
    ".df-loading-badge-ring 应为圆形以防方角突出",
  );
  assert.match(
    cssRes.body,
    /@keyframes df-loading-rail\s*\{\s*0%\s*\{[^}]*\}\s*100%\s*\{[^}]*translateX\(310%\)/s,
    "顶部进度条应完整滑出右边界",
  );
  assert.match(
    cssRes.body,
    /\.df-btn\.is-refreshing svg\s*\{[^}]*linear infinite/s,
    "刷新按钮旋转应使用 linear 匀速动画",
  );
  assert.doesNotMatch(
    cssRes.body,
    /background-size:\s*480px 100%/,
    "骨架屏 shimmer 应使用百分比尺寸避免宽容器重复条纹",
  );

  assert.equal(collabRes.statusCode, 200);
  assert.match(collabRes.body, /renderLoadingState\(/);
  assert.doesNotMatch(collabRes.body, /slot\.textContent\s*=\s*t\("common\.loading"\)/);

  assert.equal(overviewRes.statusCode, 200);
  assert.match(overviewRes.body, /id="ov-hero"/);
  assert.match(overviewRes.body, /animateCountValue\(/);
  assert.match(overviewRes.body, /df-kpi-icon/);

  assert.equal(utilsRes.statusCode, 200);
  assert.match(utilsRes.body, /export function renderLoadingState/);
  assert.match(utilsRes.body, /export function animateCountValue/);

  assert.equal(i18nRes.statusCode, 200);
  assert.match(i18nRes.body, /"loading\.boot"/);
  assert.match(i18nRes.body, /"fleet\.registeredTabs"/);
  assert.equal(appRes.statusCode, 200);
  assert.match(appRes.body, /t\("loading\.boot"\)/);

  const remoteRes = await app.inject({
    method: "GET",
    url: "/duoflow/console/assets/view-remote.js",
  });
  assert.equal(remoteRes.statusCode, 200);
  assert.match(remoteRes.body, /data-toggle-agent-tabs=/);
  assert.match(remoteRes.body, /df-agent-tabs-drawer/);
  assert.ok(
    cssRes.body.includes(".df-agent-tabs-drawer"),
    "console.css 应包含 .df-agent-tabs-drawer",
  );
  assert.ok(
    cssRes.body.includes(".df-agent-tabs-toggle"),
    "console.css 应包含 .df-agent-tabs-toggle",
  );
  assert.ok(
    cssRes.body.includes("--sidebar-collapsed-width"),
    "console.css 应定义折叠侧栏宽度 token",
  );
  assert.ok(
    cssRes.body.includes(".df-shell.is-sidebar-collapsed"),
    "console.css 应支持桌面端侧栏折叠样式",
  );
  assert.ok(cssRes.body.includes(".df-sidebar-toggle"), "console.css 应包含侧栏折叠切换按钮样式");
  assert.match(
    cssRes.body,
    /\.df-composer-bar-left\s*\{[^}]*flex:\s*1 1 auto;/s,
    "远控输入工具栏左侧应使用 flex: 1 1 auto 避免与右侧定时/发送按钮重叠",
  );
  assert.match(appRes.body, /df-sidebar-toggle/);
  assert.match(appRes.body, /df\.console\.sidebarCollapsed/);
  assert.match(i18nRes.body, /"nav\.collapseSidebar"/);
  assert.match(i18nRes.body, /"nav\.expandSidebar"/);
  assert.match(i18nRes.body, /"shortcuts\.toggleSidebar"/);
});

test("Console 独立 Admin Logo 与多端 Favicon 资源与 Client 端区分", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-brand-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root, WA_ROOT_API_ALIAS: "true" }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const htmlRes = await app.inject({ method: "GET", url: "/duoflow/console" });
  assert.equal(htmlRes.statusCode, 200);
  assert.match(
    htmlRes.body,
    /<meta name="duoflow-admin-logo" content="\/duoflow\/console\/assets\/admin-logo\.svg\?v=/,
  );
  assert.match(
    htmlRes.body,
    /<link rel="icon" type="image\/svg\+xml" href="\/duoflow\/console\/assets\/admin-favicon\.svg\?v=/,
  );
  assert.match(
    htmlRes.body,
    /<link rel="alternate icon" type="image\/png" sizes="64x64" href="\/duoflow\/console\/assets\/admin-icon\.png\?v=/,
  );
  assert.match(
    htmlRes.body,
    /<link rel="apple-touch-icon" sizes="180x180" href="\/duoflow\/console\/assets\/admin-apple-touch-icon\.png\?v=/,
  );
  assert.match(htmlRes.body, /class="df-boot-logo" src="data:image\/svg\+xml;base64,/);

  const [logoSvg, favSvg, iconPng, applePng, rootIco, consoleIco] = await Promise.all([
    app.inject({ method: "GET", url: "/duoflow/console/assets/admin-logo.svg" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/admin-favicon.svg" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/admin-icon.png" }),
    app.inject({ method: "GET", url: "/duoflow/console/assets/admin-apple-touch-icon.png" }),
    app.inject({ method: "GET", url: "/favicon.ico" }),
    app.inject({ method: "GET", url: "/duoflow/console/favicon.ico" }),
  ]);

  assert.equal(logoSvg.statusCode, 200);
  assert.match(String(logoSvg.headers["content-type"]), /^image\/svg\+xml/);
  assert.match(logoSvg.body, /<svg[^>]+viewBox="0 0 64 64"/);

  assert.equal(favSvg.statusCode, 200);
  assert.match(String(favSvg.headers["content-type"]), /^image\/svg\+xml/);
  assert.match(favSvg.body, /<svg[^>]+viewBox="0 0 64 64"/);

  assert.equal(iconPng.statusCode, 200);
  assert.equal(iconPng.headers["content-type"], "image/png");
  assert.deepEqual(iconPng.rawPayload.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  assert.equal(applePng.statusCode, 200);
  assert.equal(applePng.headers["content-type"], "image/png");
  assert.deepEqual(applePng.rawPayload.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  for (const icoRes of [rootIco, consoleIco]) {
    assert.equal(icoRes.statusCode, 200);
    assert.equal(icoRes.headers["content-type"], "image/x-icon");
    assert.deepEqual(icoRes.rawPayload.subarray(0, 4), Buffer.from([0x00, 0x00, 0x01, 0x00]));
  }
});

test("Console 前端 ES 模块静态资源全部可访问且所有具名导入均匹配导出", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-esm-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const assetsDir = fileURLToPath(new URL("../../assets/console", import.meta.url));
  const jsFiles = (await readdir(assetsDir)).filter((name) => name.endsWith(".js")).sort();
  assert.ok(jsFiles.length > 0);

  const sources = new Map<string, string>();
  const exportsByFile = new Map<string, Set<string>>();

  for (const file of jsFiles) {
    const res = await app.inject({ method: "GET", url: `/duoflow/console/assets/${file}` });
    assert.equal(res.statusCode, 200, `${file} 必须通过静态资源路由可访问`);
    assert.match(String(res.headers["content-type"]), /^application\/javascript/);

    const src = await readFile(path.join(assetsDir, file), "utf8");
    sources.set(file, src);
    const exported = new Set<string>();
    for (const match of src.matchAll(
      /export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g,
    )) {
      if (match[1]) exported.add(match[1]);
    }
    for (const match of src.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const part of (match[1] ?? "").split(",")) {
        const name = part
          .trim()
          .split(/\s+as\s+/)
          .pop()
          ?.trim();
        if (name) exported.add(name);
      }
    }
    exportsByFile.set(file, exported);
  }

  const brokenImports: string[] = [];
  for (const [file, src] of sources) {
    for (const match of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']\.\/([^"']+)["']/g)) {
      const target = match[2] ?? "";
      const targetExports = exportsByFile.get(target);
      if (!targetExports) {
        brokenImports.push(`${file} -> missing module ./${target}`);
        continue;
      }
      for (const part of (match[1] ?? "").split(",")) {
        const imported = part
          .trim()
          .split(/\s+as\s+/)[0]
          ?.trim();
        if (imported && !targetExports.has(imported)) {
          brokenImports.push(`${file} imports '${imported}' missing from ./${target}`);
        }
      }
    }
  }

  assert.deepEqual(brokenImports, []);
});
