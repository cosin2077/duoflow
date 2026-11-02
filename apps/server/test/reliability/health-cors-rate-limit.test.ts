import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

test("未知路由排空分段大请求体后返回完整 404，并复用连接", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-404-drain-"));
  const app = await buildApp({
    config: loadConfig([], { WA_ROOT: root }, { projectDir: root }),
    logger: false,
  });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(async () => {
    agent.destroy();
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  const port = address.port;
  for (let index = 0; index < 2; index += 1) {
    const request = http.request({
      host: "127.0.0.1",
      port,
      path: "/web-assist/api/missing",
      method: "POST",
      agent,
      headers: { "content-length": 1024 * 1024, "content-type": "application/octet-stream" },
    });
    let earlyStatus: number | undefined;
    request.on("response", (response) => {
      if (!request.writableEnded) earlyStatus = response.statusCode;
    });
    const responsePromise = once(request, "response");
    request.write(Buffer.alloc(1024));
    // 让请求先到达 404 handler，再继续上传；无 drain 的实现会提前关闭响应。
    await new Promise((resolve) => setTimeout(resolve, 30));
    request.end(Buffer.alloc(1024 * 1024 - 1024));
    const [response] = (await responsePromise) as [http.IncomingMessage];
    let body = "";
    for await (const chunk of response) body += String(chunk);
    assert.equal(response.statusCode, 404);
    assert.equal(earlyStatus, undefined, "404 must wait for the outstanding upload body");
    assert.equal(JSON.parse(body).code, "NOT_FOUND");
    assert.equal(request.writableFinished, true);
    if (index === 1) assert.equal(request.reusedSocket, true);
  }
});

test("live 无需鉴权，业务 health 仍受鉴权并声明协议版本", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-health-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root, WA_AUTH_TOKEN: "secret" }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  assert.equal(
    (await app.inject({ method: "GET", url: "/web-assist/api/health/live" })).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ method: "GET", url: "/web-assist/api/health/live?probe=1" })).statusCode,
    200,
  );
  assert.equal((await app.inject({ method: "GET", url: "/outside-api" })).statusCode, 404);
  assert.equal(
    (await app.inject({ method: "GET", url: "/remote/assist/api/health/live" })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "GET", url: "/remote/assist/api/health" })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "GET", url: "/web-assist/api/health" })).statusCode,
    401,
  );
  const health = await app.inject({
    method: "GET",
    url: "/web-assist/api/health",
    headers: { authorization: "Bearer secret" },
  });
  assert.equal(health.headers["cache-control"], "no-store");
  assert.ok(health.headers["x-request-id"]);
});

test("CORS 只回显 allow-list 中的精确 Origin", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-cors-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_CORS_ORIGINS: "https://allowed.test" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const allowed = await app.inject({
    method: "GET",
    url: "/web-assist/api/health/live",
    headers: { origin: "https://allowed.test" },
  });
  const denied = await app.inject({
    method: "GET",
    url: "/web-assist/api/health/live",
    headers: { origin: "https://denied.test" },
  });
  assert.equal(allowed.headers["access-control-allow-origin"], "https://allowed.test");
  assert.equal(allowed.headers["access-control-allow-methods"], "GET, POST, PUT, DELETE, OPTIONS");
  assert.equal(
    allowed.headers["access-control-allow-headers"],
    "content-type, authorization, x-request-id",
  );
  assert.equal(denied.headers["access-control-allow-origin"], undefined);
});

test("业务请求超过限流额度返回 429，live 不计入", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-rate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root, WA_RATE_LIMIT_MAX: "1" }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  await app.inject({ method: "GET", url: "/web-assist/api/health/live" });
  assert.equal(
    (await app.inject({ method: "GET", url: "/web-assist/api/health" })).statusCode,
    200,
  );
  assert.equal((await app.inject({ method: "GET", url: "/web-assist/api/tools" })).statusCode, 429);
});
