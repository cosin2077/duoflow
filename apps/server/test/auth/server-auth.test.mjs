import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const SERVER_JS = new URL("../../dist/main.js", import.meta.url).pathname;
const BASE = "/web-assist/api";

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

async function waitForServer(url, headers = {}, timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(`${url}/health`, { headers });
      if (response.status !== 503) return response;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("server 未在超时内就绪");
}

async function startServer(t, { env = {}, headers = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-server-auth-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER_JS, "--port", String(port), "--root", root], {
    env: {
      ...process.env,
      WA_AUTH_USERS: "",
      WA_AUTH_TOKEN: "",
      WA_AUTH_USERNAME: "",
      WA_AUTH_PASSWORD: "",
      ...env,
    },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}${BASE}`;
  await waitForServer(url, headers);
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(root, { recursive: true, force: true });
  });
  return { url, root };
}

function basic(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

test("未配置鉴权时保持本地访问，能力包含 Archive v5", async (t) => {
  const { url } = await startServer(t);
  const response = await fetch(`${url}/health`);
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.ok, true);
  assert.ok(health.capabilities.includes("archive_v5"));
  assert.equal(health.capabilities.includes("config"), false);

  const tools = await (await fetch(`${url}/tools`)).json();
  const names = tools.tools.map((item) => item.function.name);
  assert.equal(names.includes("conversation_search"), false);
  assert.equal(names.includes("conversation_get"), false);
});

test("Bearer Token 覆盖 health 与业务 API，缺失或错误凭据返回 401", async (t) => {
  const auth = { authorization: "Bearer token-secret" };
  const { url } = await startServer(t, { env: { WA_AUTH_TOKEN: "token-secret" }, headers: auth });

  assert.equal((await fetch(`${url}/health`)).status, 401);
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: "Bearer wrong" } })).status,
    401,
  );
  assert.equal((await fetch(`${url}/health`, { headers: auth })).status, 200);
  assert.equal((await fetch(`${url}/tools`, { headers: auth })).status, 200);
});

test("Basic 支持 Unicode 凭据", async (t) => {
  const authorization = basic("用户", "密 码");
  const { url } = await startServer(t, {
    env: { WA_AUTH_USERNAME: "用户", WA_AUTH_PASSWORD: "密 码" },
    headers: { authorization },
  });

  assert.equal((await fetch(`${url}/health`, { headers: { authorization } })).status, 200);
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: basic("用户", "错误") } })).status,
    401,
  );
});

test("Bearer 与 Basic 同时配置时任一种成功即可", async (t) => {
  const env = { WA_AUTH_TOKEN: "token-secret", WA_AUTH_USERNAME: "name", WA_AUTH_PASSWORD: "pass" };
  const { url } = await startServer(t, { env, headers: { authorization: "Bearer token-secret" } });

  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: "Bearer token-secret" } })).status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: basic("name", "pass") } })).status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: "Bearer wrong" } })).status,
    401,
  );
});

test("多用户模式支持各自的 Bearer 和 Basic 凭据", async (t) => {
  const users = "alice|alice-pass|token-a\nbob|bob-pass|token-b";
  const { url } = await startServer(t, { env: { WA_AUTH_USERS: users } });

  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: "Bearer token-a" } })).status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: "Bearer token-b" } })).status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: basic("alice", "alice-pass") } }))
      .status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: basic("bob", "wrong") } })).status,
    401,
  );
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: basic("unknown", "bob-pass") } }))
      .status,
    401,
  );
});

test(".env 默认读取且已有环境变量优先", async (t) => {
  const envFile = path.join(await mkdtemp(path.join(tmpdir(), "wa-env-test-")), ".env");
  await writeFile(
    envFile,
    "WA_AUTH_USERS=env-user|env-pass|env-token\nsecond|second-pass|second-token\n",
    {
      mode: 0o600,
    },
  );
  const root = path.dirname(envFile);
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [SERVER_JS, "--env-file", envFile, "--port", String(port), "--root", root],
    {
      env: {
        ...process.env,
        WA_AUTH_USERS: undefined,
        WA_AUTH_TOKEN: "",
        WA_AUTH_USERNAME: "",
        WA_AUTH_PASSWORD: "",
      },
      stdio: "ignore",
    },
  );
  const url = `http://127.0.0.1:${port}${BASE}`;
  await waitForServer(url, { authorization: "Bearer env-token" });
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(root, { recursive: true, force: true });
  });
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: "Bearer env-token" } })).status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/health`, { headers: { authorization: "Bearer second-token" } })).status,
    200,
  );
});

test("多用户配置重复用户名或 Token 时启动失败", async () => {
  const invalid = "same|pass|token\nsame|pass2|token-2";
  const child = spawn(process.execPath, [SERVER_JS, "--port", String(await freePort())], {
    env: {
      ...process.env,
      WA_AUTH_USERS: invalid,
      WA_AUTH_TOKEN: "",
      WA_AUTH_USERNAME: "",
      WA_AUTH_PASSWORD: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.notEqual(code, 0);
  assert.match(stderr, /重复用户名/);
});
