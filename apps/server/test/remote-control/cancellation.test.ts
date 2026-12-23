import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { RemoteTask } from "../../src/remote-control/model.js";
import { createRemoteTaskStore } from "../../src/remote-control/task-coordinator.js";

const client = { clientId: "c", documentId: "document", documentSequence: 1, tab: { tabId: "t" } };

async function fixture(t: TestContext, now?: () => number) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-cancel-"));
  const store = createRemoteTaskStore({ root, ...(now ? { now } : {}) });
  t.after(async () => {
    await store.shutdown();
    await rm(root, { recursive: true, force: true });
  });
  const created = await store.create({ action: "agent.run", input: { text: "fixture" } });
  const claimed = await store.claim(client);
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "c",
    tabId: "t",
    convId: "v",
    documentId: "document",
    documentSequence: 1,
  });
  return { store, taskId: created.task.taskId, token: accepted.executionToken };
}

test("失联任务的取消意图跨 sweep、disconnect 和 uncertain 事件保留", async (t) => {
  let now = 1_000_000;
  const { store, taskId, token } = await fixture(t, () => now);
  now += 301_000;
  assert.equal((await store.cancel(taskId)).status, "cancel_requested");
  await store.sweep();
  await store.disconnect(client.clientId);
  await store.transition(taskId, token, { sequence: 1, type: "uncertain" });
  const pulled = await store.claim(client);
  assert.equal(pulled.cancelCommands[0]?.taskId, taskId);
  await store.transition(taskId, token, { sequence: 2, type: "cancelled" });
  assert.equal((await store.claim(client)).cancelCommands.length, 0);
});

test("uncertain 事件不能覆盖终态及结果", async (t) => {
  const { store, taskId, token } = await fixture(t);
  await store.transition(taskId, token, { sequence: 1, type: "completed", result: "done" });
  await assert.rejects(
    store.transition(taskId, token, { sequence: 2, type: "uncertain" }),
    /已结束|不接受/,
  );
  assert.equal((await store.get(taskId))?.result, "done");
});

test("取消在下一次短轮询中返回，并在确认前重复返回", async (t) => {
  const { store, taskId, token } = await fixture(t);
  assert.equal((await store.claim(client)).task, null);
  await store.cancel(taskId);
  assert.equal((await store.claim(client)).cancelCommands[0]?.taskId, taskId);
  assert.equal((await store.claim(client)).cancelCommands[0]?.taskId, taskId);
  await store.transition(taskId, token, { sequence: 1, type: "cancelled" });
  assert.equal((await store.claim(client)).cancelCommands.length, 0);
});

test("已中止的 pull 不认领任务；新请求可以正常连接", async (t) => {
  const { store } = await fixture(t);
  await store.disconnect(client.clientId);
  const controller = new AbortController();
  controller.abort();
  const created = await store.create({ action: "agent.run", input: { text: "later" } });
  assert.equal((await store.claim(client, { signal: controller.signal })).task, null);
  assert.equal((await store.get(created.task.taskId))?.status, "queued");
  assert.deepEqual(await store.clients(), []);
  assert.equal((await store.stats()).activePulls, 0);
  assert.equal((await store.claim(client)).task?.taskId, created.task.taskId);
});

test("Remote Control 为 uncertain 和 cancel_requested 限定迟到窗口并释放 active limit", async (t) => {
  let now = 1_000_000;
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-deadline-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root, now: () => now });
  const first = await store.create({ action: "agent.run", input: { text: "uncertain" } });
  const claim = await store.claim(client);
  const accepted = await store.accept(first.task.taskId, claim.claimToken, {
    clientId: "c",
    tabId: "t",
    convId: "v",
    documentId: "document",
    documentSequence: 1,
  });

  await store.disconnect("c");
  assert.equal((await store.get(first.task.taskId))?.stateDeadlineAt, now + 5 * 60 * 1000);
  now += 5 * 60 * 1000 - 1;
  const late = await store.transition(first.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "completed",
    result: "late",
  });
  assert.equal(late.task.status, "completed");
  assert.equal(late.task.stateDeadlineAt, null);

  const second = await store.create({ action: "agent.run", input: { text: "cancel" } });
  const secondClaim = await store.claim(client);
  const secondAccepted = await store.accept(second.task.taskId, secondClaim.claimToken, {
    clientId: "c",
    tabId: "t",
    convId: "v",
    documentId: "document",
    documentSequence: 1,
  });
  await store.cancel(second.task.taskId);
  now += 5 * 60 * 1000 + 1;
  const expiredCancel = await store.get(second.task.taskId);
  assert.equal(expiredCancel?.status, "uncertain");
  assert.equal(expiredCancel?.finishedAt, now);
  const attention = await store.page({ group: "attention" });
  assert.equal(attention.summary.activeCount, 0);
  assert.equal(attention.summary.attentionCount, 1);
  assert.equal(attention.tasks[0]?.taskId, second.task.taskId);
  assert.equal((await store.page({ group: "active" })).total, 0);
  assert.match(expiredCancel?.error ?? "", /取消请求超时/);
  assert.match(expiredCancel?.blockedReason ?? "", /超过 5 分钟/);
  await assert.rejects(
    store.transition(second.task.taskId, secondAccepted.executionToken, {
      sequence: 1,
      type: "cancelled",
    }),
    /已结束|不接受/,
  );

  const restarted = createRemoteTaskStore({ root, now: () => now });
  assert.equal((await restarted.get(second.task.taskId))?.status, "uncertain");
  assert.equal((await restarted.get(second.task.taskId))?.finishedAt, now);
  await restarted.shutdown();

  let quotaNow = 2_000_000;
  const persisted = new Map<string, RemoteTask>();
  const quotaStore = createRemoteTaskStore({
    root: "/unused",
    now: () => quotaNow,
    repository: {
      ready: async () => undefined,
      loadAll: async () => [...persisted.values()].map((task) => structuredClone(task)),
      save: async (task) => {
        persisted.set(task.taskId, structuredClone(task));
      },
      delete: async (taskId) => {
        persisted.delete(taskId);
      },
    },
  });
  for (let index = 0; index < 1000; index += 1) {
    await quotaStore.create({ action: "agent.run", input: { text: `quota-${index}` } });
  }
  const quotaClaim = await quotaStore.claim(client);
  const quotaTask = quotaClaim.task;
  assert.ok(quotaTask);
  const quotaAccepted = await quotaStore.accept(quotaTask.taskId, quotaClaim.claimToken, {
    clientId: "c",
    tabId: "t",
    convId: "v",
    documentId: "document",
    documentSequence: 1,
  });
  await quotaStore.disconnect("c");
  quotaNow += 5 * 60 * 1000 + 1;
  const admitted = await quotaStore.create({
    action: "agent.run",
    input: { text: "after-timeout" },
  });
  assert.equal(admitted.created, true);
  assert.equal((await quotaStore.get(quotaTask.taskId))?.status, "uncertain");
  await assert.rejects(
    quotaStore.transition(quotaTask.taskId, quotaAccepted.executionToken, {
      sequence: 1,
      type: "completed",
    }),
    /已结束|不接受/,
  );
  await quotaStore.shutdown();
});
