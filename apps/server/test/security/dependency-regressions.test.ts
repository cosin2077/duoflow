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

type App = Awaited<ReturnType<typeof createApp>>;

// light-my-request's declared inject() return (`void & Promise<Response> & Chain`)
// does not unwrap through await in every call position, so normalize to the
// response fields these tests use. Casts are type-level only.
type InjectResponse = { statusCode: number; body: string };
function inject(
  app: App,
  opts: { method?: string; url: string; headers?: Record<string, string>; payload?: unknown },
): Promise<InjectResponse> {
  return app.inject(opts as never) as unknown as Promise<InjectResponse>;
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
