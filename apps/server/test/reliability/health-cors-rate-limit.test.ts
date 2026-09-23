import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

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
  assert.equal(health.json().protocolVersion, 1);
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
