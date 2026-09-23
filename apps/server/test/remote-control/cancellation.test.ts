import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { RemoteTask } from "../../src/remote-control/model.js";
import { createRemoteTaskStore } from "../../src/remote-control/task-coordinator.js";

const client = { clientId: "c", leaderTabId: "t", tabs: [{ tabId: "t" }] };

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
  });
  return { store, taskId: created.task.taskId, token: accepted.executionToken };
}

async function waitForPoll(store: Awaited<ReturnType<typeof fixture>>["store"]) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await store.stats()).activeLongPolls) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("long poll did not start");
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

test("取消立即返回正在等待的 pull", async (t) => {
  const { store, taskId } = await fixture(t);
  const pull = store.claim(client, 2000);
  await waitForPoll(store);
  const start = performance.now();
  await store.cancel(taskId);
  assert.equal((await pull).cancelCommands[0]?.taskId, taskId);
  assert.ok(performance.now() - start < 1000, "取消不应等到 pull deadline");
});

test("未确认取消按长轮询周期重传，不让客户端空转", async (t) => {
  const { store, taskId } = await fixture(t);
  await store.cancel(taskId);
  assert.equal((await store.claim(client)).cancelCommands[0]?.taskId, taskId);
  const start = performance.now();
  const repeated = await store.claim(client, 300);
  assert.equal(repeated.cancelCommands[0]?.taskId, taskId);
  assert.ok(performance.now() - start >= 200, "重复取消不能立即返回形成空转");
});

test("disconnect 终止旧 pull，旧请求不会重新登记或抢回任务", async (t) => {
  const { store } = await fixture(t);
  const pull = store.claim(client, 300);
  await waitForPoll(store);
  await store.disconnect(client.clientId);
  await pull;
  assert.deepEqual(await store.clients(), []);
  assert.equal((await store.stats()).activeLongPolls, 0);
  await store.claim(client);
  assert.equal((await store.clients()).length, 1, "新请求仍能重新连接");
});

test("请求中止释放 pull，不再认领后续任务", async (t) => {
  const { store } = await fixture(t);
  const controller = new AbortController();
  const pull = store.claim(client, 300, controller.signal);
  await waitForPoll(store);
  controller.abort();
  const created = await store.create({ action: "agent.run", input: { text: "later" } });
  assert.equal((await pull).task, null);
  assert.equal((await store.get(created.task.taskId))?.status, "queued");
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
  });
  await store.cancel(second.task.taskId);
  now += 5 * 60 * 1000 + 1;
  const expiredCancel = await store.get(second.task.taskId);
  assert.equal(expiredCancel?.status, "cancelled");
  assert.equal(expiredCancel?.finishedAt, now);
  assert.match(expiredCancel?.error ?? "", /取消请求超时/);
  assert.match(expiredCancel?.blockedReason ?? "", /超过 5 分钟/);
  await assert.rejects(
    store.transition(second.task.taskId, secondAccepted.executionToken, {
      sequence: 1,
      type: "cancelled",
    }),
    /已结束|不接受/,
  );

  const legacy = await store.create({ action: "agent.run", input: { text: "legacy" } });
  const legacyClaim = await store.claim(client);
  const legacyAccepted = await store.accept(legacy.task.taskId, legacyClaim.claimToken, {
    clientId: "c",
    tabId: "t",
    convId: "v",
  });
  await store.disconnect("c");
  const file = path.join(root, "tasks", `${legacy.task.taskId}.json`);
  const stored = JSON.parse(await readFile(file, "utf8"));
  delete stored.stateDeadlineAt;
  await writeFile(file, JSON.stringify(stored), "utf8");
  now = stored.updatedAt + 5 * 60 * 1000 + 1;
  const restarted = createRemoteTaskStore({ root, now: () => now });
  assert.equal((await restarted.get(legacy.task.taskId))?.status, "failed");
  await assert.rejects(
    restarted.transition(legacy.task.taskId, legacyAccepted.executionToken, {
      sequence: 1,
      type: "completed",
    }),
    /已结束|不接受/,
  );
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
  });
  await quotaStore.disconnect("c");
  quotaNow += 5 * 60 * 1000 + 1;
  const admitted = await quotaStore.create({
    action: "agent.run",
    input: { text: "after-timeout" },
  });
  assert.equal(admitted.created, true);
  assert.equal((await quotaStore.get(quotaTask.taskId))?.status, "failed");
  await assert.rejects(
    quotaStore.transition(quotaTask.taskId, quotaAccepted.executionToken, {
      sequence: 1,
      type: "completed",
    }),
    /已结束|不接受/,
  );
  await quotaStore.shutdown();
});
