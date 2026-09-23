import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

const API = "/web-assist/api";

test("错误类型、null 与数组请求体统一返回 INVALID_REQUEST", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-request-validation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const cases = [
    { route: "/remote-control/clients/disconnect", body: { clientId: 123 } },
    { route: "/fs/write", body: { path: {}, content: [] } },
    { route: "/tts/edge", body: { text: ["hello"] } },
  ] as const;

  for (const item of cases) {
    const response = await app.inject({
      method: "POST",
      url: `${API}${item.route}`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify(item.body),
    });
    assert.equal(response.statusCode, 400, `${item.route} 应拒绝错误类型`);
    const body = response.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, "INVALID_REQUEST");
    assert.equal(typeof body.requestId, "string");
    assert.doesNotMatch(body.error, /Users\/|node_modules|\bat\s+\S+\.(?:ts|js):\d+/);
  }
});

test("合法请求保持响应形状", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-request-shape-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const disconnected = await app.inject({
    method: "POST",
    url: `${API}/remote-control/clients/disconnect`,
    payload: { clientId: "client-a" },
  });
  assert.equal(disconnected.statusCode, 200);
  assert.deepEqual(disconnected.json(), { ok: true, disconnected: true, changed: 0 });
});
