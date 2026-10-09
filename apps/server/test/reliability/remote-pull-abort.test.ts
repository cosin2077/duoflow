import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp, drainApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

test("pull 查询后立即返回空任务，拒绝旧长轮询参数", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-http-pull-"));
  const config = loadConfig([], { WA_METRICS_TOKEN: "metrics-secret" }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(async () => {
    await drainApp(app);
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const endpoint = {
    clientId: "c",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "t" },
  };
  const response = await fetch(`${address}/web-assist/api/remote-control/pull`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint }),
    signal: AbortSignal.timeout(2000),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    task: null,
    claimToken: "",
    cancelCommands: [],
  });
  const retired = await app.inject({
    method: "POST",
    url: "/web-assist/api/remote-control/pull",
    payload: { endpoint, waitMs: 25000 },
  });
  assert.equal(retired.statusCode, 400);
  const metrics = await app.inject({
    method: "GET",
    url: "/web-assist/api/metrics",
    headers: { authorization: "Bearer metrics-secret" },
  });
  assert.match(metrics.body, /web_assist_remote_pulls_active 0\n/);
});
