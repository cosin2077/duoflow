import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { FastifyReply, FastifyRequest } from "fastify";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { MAX_ARCHIVE_CHUNK_BODY_BYTES } from "../../src/shared/archive-limits.js";

const API = "/web-assist/api";
const TOKEN = "wp4a-synthetic-token";
const headers = { authorization: `Bearer ${TOKEN}` };

// GHSA-p68q-wchp-6fh7 的修复只存在于 fastify >= 5.12.6（package.json 锁定的版本）。
// 旧版在「未注册方法 + 非法百分号编码 URL」时会进入 404 路由的 badUrl 分支：
// 该分支既不返回响应也不触发 error handler，请求因此永不 settle，整轮
// node --test 无法退出（实测挂死 > 8 分钟）。这里先断言运行时版本，让依赖
// 漂移变成一个立刻失败且信息明确的断言，而不是一次静默挂起。
const REQUIRED_FASTIFY = "5.12.6";
const fastifyVersion = (await import("fastify/package.json", { with: { type: "json" } })).default
  .version as string;

test("运行时 fastify 版本包含 GHSA-p68q-wchp-6fh7 修复", () => {
  const actual = fastifyVersion.split(".").map((part) => Number.parseInt(part, 10));
  const required = REQUIRED_FASTIFY.split(".").map((part) => Number.parseInt(part, 10));
  // 固定三段式版本；缺失段按 0 处理，避免为通过类型检查加非空断言。
  const at = (parts: number[], index: number): number => parts[index] ?? 0;
  const atLeast =
    at(actual, 0) > at(required, 0) ||
    (at(actual, 0) === at(required, 0) && at(actual, 1) > at(required, 1)) ||
    (at(actual, 0) === at(required, 0) &&
      at(actual, 1) === at(required, 1) &&
      at(actual, 2) >= at(required, 2));
  assert.ok(
    atLeast,
    `fastify ${fastifyVersion} 低于 package.json 锁定的 ${REQUIRED_FASTIFY}：` +
      "旧版对「未注册方法 + 非法编码 URL」不返回响应，会让本轮测试永久挂起。" +
      "请按 lockfile 重新安装依赖。",
  );
});

type App = Awaited<ReturnType<typeof createApp>>;

// light-my-request's declared inject() return (`void & Promise<Response> & Chain`)
// does not unwrap through await in every call position, so normalize to the
// response fields these tests use. Casts are type-level only.
type InjectResponse = { statusCode: number; body: string };
// 非法编码 URL 在 fastify 5.12.1 的 404 badUrl 分支里既不回包也不报错，
// inject() 会永不 settle 并拖住整轮 node --test。给每次注入加显式期限，
// 让这种情况变成一条定位明确的失败，而不是一次静默挂起。
const INJECT_TIMEOUT_MS = 5_000;
function inject(
  app: App,
  opts: { method?: string; url: string; headers?: Record<string, string>; payload?: unknown },
): Promise<InjectResponse> {
  const pending = app.inject(opts as never) as unknown as Promise<InjectResponse>;
  return new Promise<InjectResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `inject 在 ${INJECT_TIMEOUT_MS}ms 内没有 settle：${opts.method ?? "GET"} ${opts.url}` +
            "（请求既无响应也无错误，通常是 fastify 的 badUrl 分支缺陷）",
        ),
      );
    }, INJECT_TIMEOUT_MS);
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function createApp(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-dependency-regression-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root, WA_AUTH_TOKEN: TOKEN }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  return app;
}

test("malformed URLs cannot invoke an authenticated encapsulated fallback", async (t) => {
  const app = await createApp(t);
  let fallbackCalls = 0;
  // GHSA-p68q-wchp-6fh7: an unregistered method plus malformed URL used to
  // skip both onRequest and the last encapsulated not-found preHandler.
  app.register(
    async (privateApp) => {
      privateApp.setNotFoundHandler(
        {
          preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
            if (req.headers.authorization !== headers.authorization) {
              await reply.code(401).send({ ok: false });
            }
          },
        },
        async () => {
          fallbackCalls += 1;
          return { protectedFallback: true };
        },
      );
    },
    { prefix: `${API}/private` },
  );
  for (const method of ["GET", "TRACE"] as const) {
    for (const suffix of ["%", "%ZZ", "%E0%A4%A", "%C0%AF"]) {
      for (const authorization of [undefined, "Bearer wrong", headers.authorization]) {
        const response = await inject(app, {
          method,
          url: `${API}/public/${suffix}`,
          headers: authorization ? { authorization } : {},
        });
        // Patched Fastify rejects bad encodings before the auth lifecycle.
        assert.ok([400, 401, 404].includes(response.statusCode));
        assert.equal(response.body.includes("protectedFallback"), false);
      }
    }
  }
  assert.equal(fallbackCalls, 0);
  const control = await inject(app, { url: `${API}/private/missing`, headers });
  assert.equal(JSON.parse(control.body).protectedFallback, true);
  assert.equal(fallbackCalls, 1);
});

test("encoded business paths require Bearer auth on a real loopback server", async (t) => {
  const app = await createApp(t);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  const send = (url: string, authorization?: string): Promise<number> =>
    new Promise((resolve, reject) => {
      // Keep the raw request target: fetch would normalize encoded dot segments.
      const req = request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: url,
          headers: authorization ? { authorization } : {},
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.end();
    });
  for (const url of [
    `${API}/health`,
    `${API}/%68ealth`,
    `${API}/health/%2e%2e/tools`,
    `${API}/health%2flive`,
    `${API}/backups/chunks/%252e%252e`,
    `${API}/missing`,
  ]) {
    assert.ok([401, 404].includes(await send(url)), url);
    assert.ok([401, 404].includes(await send(url, "Bearer wrong")), url);
  }
  assert.equal(await send(`${API}/health`, headers.authorization), 200);
  assert.equal(await send(`${API}/tools`, headers.authorization), 200);
  assert.equal(await send(`${API}/health/live`), 200);
});

test("schema array bounds and HTTP body limits reject oversized input", async (t) => {
  const app = await createApp(t);
  const send = (payload: unknown) =>
    inject(app, { method: "POST", url: `${API}/backups/chunks/check`, headers, payload });
  assert.equal((await send({ hashes: [] })).statusCode, 200);
  const tooMany = await send({ hashes: Array(10_001).fill("a".repeat(64)) });
  assert.equal(tooMany.statusCode, 400);
  const tooLarge = await send({ hashes: ["a".repeat(MAX_ARCHIVE_CHUNK_BODY_BYTES)] });
  assert.equal(tooLarge.statusCode, 413);
  assert.equal((await inject(app, { url: `${API}/health`, headers })).statusCode, 200);
});
