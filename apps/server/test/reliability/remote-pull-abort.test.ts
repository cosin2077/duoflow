import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp, drainApp, METRICS_SNAPSHOT_TTL_MS } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

test("HTTP 客户端中止连接后，服务器释放长轮询", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-http-abort-"));
  const config = loadConfig([], { WA_METRICS_TOKEN: "metrics-secret" }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(async () => {
    await drainApp(app);
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const pull = fetch(`${address}/web-assist/api/remote-control/pull`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: controller.signal,
    body: JSON.stringify({
      endpoint: {
        clientId: "c",
        documentId: "d",
        documentSequence: 1,
        tab: {
          tabId: "t",
          host: "localhost",
          url: "http://localhost/",
          title: "",
          state: "idle",
          activeConvId: "",
          recentConversations: [],
        },
      },
      waitMs: 25_000,
    }),
  }).catch(() => null);
  async function readActive(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, METRICS_SNAPSHOT_TTL_MS + 20));
    const metrics = await app.inject({
      method: "GET",
      url: "/web-assist/api/metrics",
      headers: { authorization: "Bearer metrics-secret" },
    });
    assert.equal(metrics.statusCode, 200);
    return metrics.body;
  }
  assert.match(await readActive(), /web_assist_remote_long_polls_active 1\n/);
  controller.abort();
  await pull;
  assert.match(await readActive(), /web_assist_remote_long_polls_active 0\n/);
});
