import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import Fastify from "fastify";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

test("application access logs omit OAuth callback query values", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "duoflow-oauth-log-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  let captured = "";
  const stream = new Writable({
    write(chunk, _encoding, done) {
      captured += String(chunk);
      done();
    },
  });
  const sink = Fastify({ logger: { stream } });
  t.after(() => sink.close());
  const config = loadConfig([], { WA_ROOT: root });
  const app = await buildApp({ config, logger: sink.log });
  t.after(() => app.close());
  const callback = `${config.basePath}/api/drive/oauth/callback`;
  await app.inject(`${callback}?state=fixture-private-state&handoff_code=fixture-private-code`);
  assert.ok(captured.includes(callback));
  assert.ok(!captured.includes("fixture-private-state"));
  assert.ok(!captured.includes("fixture-private-code"));
});
