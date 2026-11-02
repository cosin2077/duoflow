import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  RemoteEventRequestSchema,
  RemotePullRequestSchema,
  RemoteTaskCreateSchema,
} from "../../../../packages/contracts/src/remote-control.js";
import { buildApp, drainApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

const API = "/web-assist/api";
const authorization = { authorization: "Bearer secret" };

// 契约包 RemoteEndpointSchema 要求完整 tab；server 侧 tab 是宽松的。
// 契约包放过的载荷必须被 server 接受（server 可以更宽松，不能更严格）。
const endpoint = {
  clientId: "c",
  clientName: "",
  documentId: "document",
  documentSequence: 1,
  tab: {
    tabId: "t",
    host: "example.test",
    url: "",
    title: "",
    state: "idle",
    activeConvId: "",
    recentConversations: [],
  },
};

async function startApp(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-parity-"));
  const config = loadConfig([], { WA_AUTH_TOKEN: "secret" }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(async () => {
    await drainApp(app);
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  return app;
}

// 契约包与 server 曾各写一份协议并漂移（waitMs / TTL 默认值 / result 上限）。
// 这些用例锁定“契约包校验通过 ⇔ server 路由接受”，任何一侧改动都会在这里失败。
test("契约包 RemotePullRequestSchema 的产物被 server pull 路由接受", async (t) => {
  const app = await startApp(t);
  const payload = RemotePullRequestSchema.parse({ endpoint, registerOnly: true });
  const response = await app.inject({
    method: "POST",
    url: `${API}/remote-control/pull`,
    payload,
    headers: authorization,
  });
  assert.equal(response.statusCode, 200);
});

test("契约包已移除 waitMs，server 仍以 400 拒绝该退役字段", async (t) => {
  const app = await startApp(t);
  assert.equal("waitMs" in RemotePullRequestSchema.shape, false);
  const retired = await app.inject({
    method: "POST",
    url: `${API}/remote-control/pull`,
    payload: { endpoint, waitMs: 25_000 },
    headers: authorization,
  });
  assert.equal(retired.statusCode, 400);
});

test("契约包 RemoteTaskCreateSchema 的过期默认值与 server 路由一致", async (t) => {
  const app = await startApp(t);
  const payload = RemoteTaskCreateSchema.parse({ action: "agent.run", input: { text: "run" } });
  assert.equal(payload.expiresInMs, 60 * 60_000);
  const response = await app.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    payload,
    headers: authorization,
  });
  assert.equal(response.statusCode, 201);
  const body = response.json() as { task: { expiresAt: number; createdAt: number } };
  assert.equal(body.task.expiresAt - body.task.createdAt, 60 * 60_000);
});

test("契约包 RemoteEventRequestSchema 的 result 上限就是 server 的运行上限", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-event-parity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createRemoteTaskStore } = await import("../../src/remote-control/task-coordinator.js");
  const store = createRemoteTaskStore({ root });
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim(endpoint);
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "c",
    tabId: "t",
    convId: "conv",
    documentId: "document",
  });
  const payload = RemoteEventRequestSchema.parse({
    executionToken: accepted.executionToken,
    sequence: 1,
    type: "completed",
    result: "a".repeat(64 * 1024),
  });
  const transitioned = await store.transition(
    created.task.taskId,
    accepted.executionToken,
    payload,
  );
  assert.equal(transitioned.task.status, "completed");
  assert.equal(transitioned.task.result.length, 64 * 1024);

  await assert.rejects(
    store.transition(created.task.taskId, accepted.executionToken, {
      ...payload,
      sequence: 2,
      result: "a".repeat(64 * 1024 + 1),
    }),
    /超过/,
  );
});

test("契约包 pull 的严格模式与 server 一致，多余字段两侧都拒绝", async (t) => {
  const app = await startApp(t);
  assert.equal(RemotePullRequestSchema.safeParse({ endpoint, extra: 1 }).success, false);
  const withExtra = await app.inject({
    method: "POST",
    url: `${API}/remote-control/pull`,
    payload: { endpoint, extra: 1 },
    headers: authorization,
  });
  assert.equal(withExtra.statusCode, 400);
});
