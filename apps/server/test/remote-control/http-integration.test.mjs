import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const SERVER_JS = new URL("../../dist/main.js", import.meta.url).pathname;
const BASE = "/duoflow/api";
const { createRemoteTaskStore } = await import("../../dist/remote-control/task-coordinator.js");
const { JsonRemoteTaskRepository } = await import(
  "../../dist/remote-control/json-task-repository.js"
);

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
      if (response.status !== 503) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error("server 未在超时内就绪");
}

async function startServer(t, env = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-server-remote-test-"));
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
  const headers = env.WA_AUTH_TOKEN ? { authorization: `Bearer ${env.WA_AUTH_TOKEN}` } : {};
  await waitForServer(url, headers);
  t.after(async () => {
    child.kill("SIGTERM");
    await rm(root, { recursive: true, force: true });
  });
  return { url, root, child };
}

function post(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function createTask(url, headers = {}, patch = {}) {
  const response = await post(
    `${url}/remote-control/tasks`,
    {
      idempotencyKey: "task-one",
      action: "agent.run",
      target: {
        clientId: "client-a",
        host: "example.test",
        conversation: { mode: "last", id: "" },
      },
      input: { text: "检查当前页面" },
      expiresInMs: 60_000,
      ...patch,
    },
    headers,
  );
  return { response, body: await response.json() };
}

test("Remote Control 完成 create -> pull -> accept -> running -> completed", async (t) => {
  const { url } = await startServer(t);
  const health = await (await fetch(`${url}/health`)).json();
  assert.ok(health.capabilities.includes("remote_control"));

  const created = await createTask(url);
  assert.equal(created.response.status, 201);
  assert.equal(created.body.task.status, "queued");

  const pulledResponse = await post(`${url}/remote-control/pull`, {
    endpoint: {
      clientId: "client-a",
      clientName: "Browser A",
      documentId: "document",
      documentSequence: 1,
      tab: { tabId: "tab-a", host: "example.test", state: "idle" },
    },
  });
  const pulled = await pulledResponse.json();
  assert.equal(pulledResponse.status, 200);
  assert.equal(pulled.task.taskId, created.body.task.taskId);
  assert.equal(pulled.task.status, "claimed");
  assert.ok(pulled.claimToken);

  const acceptedResponse = await post(
    `${url}/remote-control/tasks/${created.body.task.taskId}/accept`,
    {
      claimToken: pulled.claimToken,
      clientId: "client-a",
      tabId: "tab-a",
      convId: "conv-a",
      documentId: "document",
      documentSequence: 1,
    },
  );
  const accepted = await acceptedResponse.json();
  assert.equal(acceptedResponse.status, 200);
  assert.equal(accepted.task.status, "dispatched");
  assert.ok(accepted.executionToken);

  const running = await post(`${url}/remote-control/tasks/${created.body.task.taskId}/event`, {
    executionToken: accepted.executionToken,
    sequence: 1,
    type: "running",
  });
  assert.equal(running.status, 200);

  const completed = await post(`${url}/remote-control/tasks/${created.body.task.taskId}/event`, {
    executionToken: accepted.executionToken,
    sequence: 2,
    type: "completed",
    result: "页面检查完成",
  });
  assert.equal(completed.status, 200);

  const finalResponse = await fetch(`${url}/remote-control/tasks/${created.body.task.taskId}`);
  const final = await finalResponse.json();
  assert.equal(final.task.status, "completed");
  assert.equal(final.task.result, "页面检查完成");
});

test("Server /tools 声明可校验的 xDuoFlow 能力元数据", async (t) => {
  const { url } = await startServer(t);
  const response = await fetch(`${url}/tools`);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(body.tools.length > 0);
  for (const tool of body.tools) {
    assert.ok(tool.xDuoFlow && typeof tool.xDuoFlow === "object", tool.function?.name);
    assert.match(
      tool.xDuoFlow.risk,
      /^(READ|PAGE_REVERSIBLE|PAGE_COMMIT|PERSISTENT_WRITE|NAVIGATION|CODE_EXEC|PRIVILEGED_IO)$/,
    );
    assert.match(
      tool.xDuoFlow.outputTrust,
      /^(trusted-status|page|web|cross-tab|server|attachment)$/,
    );
    assert.ok(tool.xDuoFlow.timeoutMs >= 1000 && tool.xDuoFlow.timeoutMs <= 900000);
  }
});

test("Remote Control 创建接口按 idempotencyKey 去重并拒绝冲突输入", async (t) => {
  const { url } = await startServer(t);
  const first = await createTask(url);
  const duplicate = await createTask(url);
  const conflict = await createTask(url, {}, { input: { text: "不同任务" } });

  assert.equal(first.response.status, 201);
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.body.task.taskId, first.body.task.taskId);
  assert.equal(conflict.response.status, 409);
});

test("Remote Control 任务按鉴权用户隔离且取消 queued 任务", async (t) => {
  const users = "alice|alice-pass|token-a\nbob|bob-pass|token-b";
  const { url } = await startServer(t, { WA_AUTH_USERS: users });
  const alice = { authorization: "Bearer token-a" };
  const bob = { authorization: "Bearer token-b" };

  const created = await createTask(url, alice);
  assert.equal(created.response.status, 201);
  assert.equal(
    (await fetch(`${url}/remote-control/tasks/${created.body.task.taskId}`, { headers: bob }))
      .status,
    404,
  );

  const bobPull = await post(
    `${url}/remote-control/pull`,
    {
      endpoint: {
        clientId: "client-b",
        documentId: "document",
        documentSequence: 1,
        tab: { tabId: "tab-b", host: "example.test" },
      },
    },
    bob,
  );
  assert.equal((await bobPull.json()).task, null);

  const cancelledResponse = await post(
    `${url}/remote-control/tasks/${created.body.task.taskId}/cancel`,
    {},
    alice,
  );
  const cancelled = await cancelledResponse.json();
  assert.equal(cancelled.task.status, "cancelled");
});

test("Remote Control 拒绝未知动作、非法 URL 和超限文本", async (t) => {
  const { url } = await startServer(t);
  const unknown = await createTask(url, {}, { action: "tool.execute" });
  const unsafeUrl = await createTask(
    url,
    {},
    {
      idempotencyKey: "unsafe-url",
      action: "tab.open_run",
      input: { text: "运行", url: "javascript:alert(1)" },
    },
  );
  const oversized = await createTask(
    url,
    {},
    {
      idempotencyKey: "oversized",
      input: { text: "x".repeat(32 * 1024 + 1) },
    },
  );

  assert.equal(unknown.response.status, 400);
  assert.equal(unsafeUrl.response.status, 400);
  assert.equal(oversized.response.status, 400);
});

test("RemoteTaskStore 竞争认领一次，claim 过期后允许重新认领且旧 token 失效", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-claim-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1_000_000;
  let counter = 0;
  const store = createRemoteTaskStore({
    root,
    now: () => clock,
    randomId: (prefix) => `${prefix}-${++counter}`,
  });
  const created = await store.create({
    action: "agent.run",
    target: { clientId: "client-a", conversation: { mode: "last" } },
    input: { text: "run" },
  });
  const client = {
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a", host: "example.test" },
  };
  const [first, competing] = await Promise.all([
    store.claim(client),
    store.claim({ ...client, tab: { tabId: "tab-b", host: "example.test" } }),
  ]);
  const claimed = first.task ? first : competing;
  const empty = first.task ? competing : first;
  assert.equal(claimed.task.taskId, created.task.taskId);
  assert.equal(empty.task, null);

  clock += 30_001;
  const reclaimed = await store.claim(client);
  assert.equal(reclaimed.task.taskId, created.task.taskId);
  assert.notEqual(reclaimed.claimToken, claimed.claimToken);
  await assert.rejects(
    store.accept(created.task.taskId, claimed.claimToken, {
      clientId: "client-a",
      tabId: "tab-a",
      convId: "conv-a",
      documentId: "document",
      documentSequence: 1,
    }),
    /claimToken 无效/,
  );
});

test("RemoteTaskStore 在线 Client 保留每个 Tab 最近 20 条会话元数据", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-clients-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });
  const recentConversations = Array.from({ length: 21 }, (_, index) => ({
    id: `conv-${index}`,
    title: `会话 ${index}`,
    updatedAt: 1_000 + index,
  }));

  await store.claim({
    clientId: "client-a",
    clientName: "Browser A",
    documentId: "document",
    documentSequence: 1,
    tab: {
      tabId: "tab-a",
      host: "example.test",
      activeConvId: "conv-20",
      recentConversations,
    },
  });

  const clients = await store.clients();
  assert.equal(clients[0].tabs[0].recentConversations.length, 20);
  assert.deepEqual(clients[0].tabs[0].recentConversations[0], recentConversations[0]);
  assert.deepEqual(clients[0].tabs[0].recentConversations[19], recentConversations[19]);
});

test("RemoteTaskStore 事件 sequence 幂等，拒绝同序不同内容与乱序事件", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-event-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let counter = 0;
  const store = createRemoteTaskStore({ root, randomId: (prefix) => `${prefix}-${++counter}` });
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  });
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-a",
    convId: "conv-a",
    documentId: "document",
    documentSequence: 1,
  });

  const first = await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "running",
  });
  const duplicate = await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "running",
  });
  assert.equal(first.duplicate, false);
  assert.equal(duplicate.duplicate, true);
  await assert.rejects(
    store.transition(created.task.taskId, accepted.executionToken, {
      sequence: 1,
      type: "failed",
      error: "different",
    }),
    /重复或乱序/,
  );
  await assert.rejects(
    store.transition(created.task.taskId, accepted.executionToken, {
      sequence: 0,
      type: "completed",
      result: "done",
    }),
    /正整数/,
  );
});

test("RemoteTaskStore accept 响应丢失后可用原 claim 幂等取回执行 token", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-accept-retry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let counter = 0;
  const store = createRemoteTaskStore({ root, randomId: (prefix) => `${prefix}-${++counter}` });
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a", host: "example.test" },
  });
  const target = { clientId: "client-a", tabId: "tab-a", convId: "conv-a", documentId: "document" };

  const first = await store.accept(created.task.taskId, claimed.claimToken, target);
  const retried = await store.accept(created.task.taskId, claimed.claimToken, target);

  assert.equal(retried.executionToken, first.executionToken);
  assert.equal(retried.task.status, "dispatched");
  assert.equal(retried.task.execution.token, undefined);
  assert.equal(retried.task.execution.claimToken, undefined);
  await assert.rejects(
    store.accept(created.task.taskId, "different-claim", target),
    /claimToken 无效|已不再可接受/,
  );
  await assert.rejects(
    store.accept(created.task.taskId, claimed.claimToken, {
      ...target,
      convId: "conv-b",
      documentId: "document",
    }),
    /claimToken 无效|已不再可接受|目标不一致/,
  );
});

test("RemoteTaskStore 进入 running 后仍可幂等恢复同一次 accept", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-running-accept-retry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  });
  const target = { clientId: "client-a", tabId: "tab-a", convId: "conv-a", documentId: "document" };
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, target);
  await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "running",
  });

  const recovered = await store.accept(created.task.taskId, claimed.claimToken, target);

  assert.equal(recovered.executionToken, accepted.executionToken);
  assert.equal(recovered.task.status, "running");
});

test("RemoteTaskStore transition 写盘失败不提前改内存或把重试误判为 duplicate", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-persist-failure-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let failWrites = false;
  const realRepository = new JsonRemoteTaskRepository(root);
  const repository = {
    ready: () => realRepository.ready(),
    loadAll: () => realRepository.loadAll(),
    delete: (taskId) => realRepository.delete(taskId),
    async save(task) {
      if (failWrites) throw new Error("injected persist failure");
      return realRepository.save(task);
    },
  };
  const store = createRemoteTaskStore({ root, repository });
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  });
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-a",
    convId: "conv-a",
    documentId: "document",
    documentSequence: 1,
  });

  failWrites = true;
  await assert.rejects(
    store.transition(created.task.taskId, accepted.executionToken, {
      sequence: 1,
      type: "running",
    }),
    /injected persist failure/,
  );
  failWrites = false;

  const afterFailure = await store.get(created.task.taskId);
  assert.equal(afterFailure.status, "dispatched");
  assert.equal(afterFailure.execution.lastSequence, 0);
  const retried = await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "running",
  });
  assert.equal(retried.duplicate, false);
  assert.equal(retried.task.status, "running");
});

test("RemoteTaskStore create 写盘失败不留下内存任务或占用 idempotencyKey", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-create-failure-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let failWrites = true;
  let counter = 0;
  const realRepository = new JsonRemoteTaskRepository(root);
  const repository = {
    ready: () => realRepository.ready(),
    loadAll: () => realRepository.loadAll(),
    delete: (taskId) => realRepository.delete(taskId),
    async save(task) {
      if (failWrites) throw new Error("injected create persist failure");
      return realRepository.save(task);
    },
  };
  const store = createRemoteTaskStore({
    root,
    repository,
    randomId: (prefix) => `${prefix}-${++counter}`,
  });
  const input = {
    idempotencyKey: "retry-after-persist-failure",
    action: "agent.run",
    input: { text: "run" },
  };

  await assert.rejects(store.create(input), /injected create persist failure/);
  assert.equal(await store.get("rt-1"), null);

  failWrites = false;
  const retried = await store.create(input);
  assert.equal(retried.created, true);
  assert.equal(retried.task.taskId, "rt-2");
});

test("RemoteTaskStore 执行 Client 失联满 5 分钟后才标记 uncertain", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-stale-window-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1_000_000;
  const store = createRemoteTaskStore({ root, now: () => clock });
  const created = await store.create({ action: "agent.run", input: { text: "long run" } });
  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  });
  await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-a",
    convId: "conv-a",
    documentId: "document",
    documentSequence: 1,
  });

  clock += 2 * 60 * 1000 + 1;
  assert.equal((await store.get(created.task.taskId)).status, "dispatched");
  clock += 3 * 60 * 1000;
  assert.equal((await store.get(created.task.taskId)).status, "uncertain");
});

test("RemoteTaskStore 执行 Tab 仍在线但 5 分钟无事件时仍标记 uncertain", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-stale-online-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1_000_000;
  const store = createRemoteTaskStore({ root, now: () => clock });
  const created = await store.create({ action: "agent.run", input: { text: "stuck run" } });
  const client = {
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  };
  const claimed = await store.claim(client);
  await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-a",
    convId: "conv-a",
    documentId: "document",
    documentSequence: 1,
  });

  clock += 4 * 60 * 1000;
  await store.claim(client);
  clock += 60 * 1000;

  assert.equal((await store.get(created.task.taskId)).status, "uncertain");
});

test("RemoteTaskStore 无可用目标时记录 waiting_target，成功 claim 后清除", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-waiting-target-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });
  const created = await store.create({
    action: "agent.run",
    target: { clientId: "client-a", tabId: "tab-a" },
    input: { text: "run" },
  });
  assert.equal(created.task.blockedReason, "waiting_target");

  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  });
  assert.equal(claimed.task.blockedReason, "");
});

test("RemoteTaskStore 取消直达执行 Tab，其他 Tab 不收到取消凭据", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-target-tab-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });
  const created = await store.create({
    action: "agent.run",
    input: { text: "long run" },
    target: { tabId: "tab-b" },
  });
  const a = {
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  };
  const b = {
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-b" },
  };
  assert.equal((await store.claim(a)).task, null);
  const claimed = await store.claim(b);
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-b",
    documentId: "document",
    documentSequence: 1,
    convId: "conv-b",
  });
  await store.cancel(created.task.taskId);
  assert.deepEqual((await store.claim(a)).cancelCommands, []);
  assert.deepEqual((await store.claim(b)).cancelCommands, [
    { taskId: created.task.taskId, executionToken: accepted.executionToken, tabId: "tab-b" },
  ]);
});

test("RemoteTaskStore 已 accept 的任务不因创建 TTL 直接失败，并允许 uncertain 后提交迟到终态", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-late-result-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1_000_000;
  let counter = 0;
  const store = createRemoteTaskStore({
    root,
    now: () => clock,
    randomId: (prefix) => `${prefix}-${++counter}`,
  });
  const created = await store.create({
    action: "agent.run",
    input: { text: "long run" },
    expiresInMs: 1_000,
  });
  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a", host: "example.test" },
  });
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-a",
    convId: "conv-a",
    documentId: "document",
    documentSequence: 1,
  });

  clock += 1_001;
  assert.equal((await store.get(created.task.taskId)).status, "dispatched");
  assert.equal((await store.disconnect("client-a")).changed, 1);
  assert.equal((await store.get(created.task.taskId)).status, "uncertain");

  const completed = await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "completed",
    result: "late but valid",
  });
  assert.equal(completed.task.status, "completed");
  assert.equal(completed.task.result, "late but valid");
});

test("RemoteTaskStore 重建后恢复持久任务和 idempotencyKey", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-restart-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let counter = 0;
  const input = {
    idempotencyKey: "persist-on-restart",
    action: "agent.run",
    target: { conversation: { mode: "new" } },
    input: { text: "persist" },
    expiresInMs: 60_000,
  };
  const firstStore = createRemoteTaskStore({
    root,
    randomId: (prefix) => `${prefix}-${++counter}`,
  });
  const created = await firstStore.create(input);
  const restartedStore = createRemoteTaskStore({
    root,
    randomId: (prefix) => `${prefix}-${++counter}`,
  });
  const loaded = await restartedStore.get(created.task.taskId);
  const duplicate = await restartedStore.create(input);
  assert.equal(loaded.taskId, created.task.taskId);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.task.taskId, created.task.taskId);
});

test("RemoteTaskStore 清理保留超过 7 天的终态任务和幂等索引", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-store-terminal-cleanup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1_000_000;
  let counter = 0;
  const store = createRemoteTaskStore({
    root,
    now: () => clock,
    randomId: (prefix) => `${prefix}-${++counter}`,
  });
  const input = { idempotencyKey: "cleanup-key", action: "agent.run", input: { text: "run" } };
  const created = await store.create(input);
  const claimed = await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  });
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-a",
    convId: "conv-a",
    documentId: "document",
    documentSequence: 1,
  });
  await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "completed",
    result: "done",
  });

  clock += 7 * 24 * 60 * 60 * 1000 + 1;
  await store.sweep();
  assert.equal(await store.get(created.task.taskId), null);
  const recreated = await store.create(input);
  assert.equal(recreated.created, true);
  assert.notEqual(recreated.task.taskId, created.task.taskId);
});

test("task groups filter before pagination and total covers every matching task", async (t) => {
  const { url } = await startServer(t);
  const first = (await createTask(url)).body.task;
  const second = (await createTask(url, {}, { idempotencyKey: "next" })).body.task;
  await post(`${url}/remote-control/tasks/${second.taskId}/cancel`, {});
  const list = async (query) =>
    (await fetch(`${url}/remote-control/tasks?limit=1&${query}`)).json();
  const page = await list("source=remote");
  assert.equal(page.total, 2);
  assert.equal(page.tasks.length, 1);
  assert.equal((await list("offset=1")).tasks[0].taskId, first.taskId);
  assert.equal((await list("group=active")).tasks[0].taskId, first.taskId);
  assert.equal((await list("group=history")).tasks[0].taskId, second.taskId);
  assert.equal((await list("source=a2a")).total, 0);
  assert.equal((await list("taskId=" + first.taskId)).total, 1);
  assert.equal((await list("group=scheduled")).total, 0);
});

test("POST /remote-control/tasks accepts X-DuoFlow-Session header and ephemeral flag", async (t) => {
  const { url } = await startServer(t);
  const res = await fetch(`${url}/remote-control/tasks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-duoflow-session": "header-session-42",
    },
    body: JSON.stringify({
      action: "agent.run",
      ephemeral: true,
      target: { clientId: "client-a" },
      input: { text: "Check header session" },
    }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.task.target.conversation.mode, "session");
  assert.equal(body.task.target.conversation.sessionKey, "header-session-42");
  assert.equal(body.task.target.conversation.ephemeral, true);
});
