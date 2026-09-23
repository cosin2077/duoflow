import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRemoteTaskStore } from "../../src/remote-control/task-coordinator.js";

test("Remote Control 完成 create、claim、accept 和 completed", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let counter = 0;
  const store = createRemoteTaskStore({ root, randomId: (prefix) => `${prefix}-${++counter}` });
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim({
    clientId: "client-a",
    leaderTabId: "tab-a",
    tabs: [{ tabId: "tab-a", host: "example.test" }],
  });
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "client-a",
    tabId: "tab-a",
    convId: "conv-a",
  });
  await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "running",
  });
  const completed = await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 2,
    type: "completed",
    result: "done",
  });
  assert.equal(completed.task.status, "completed");
  assert.equal(completed.task.result, "done");
});

test("任务输入拒绝未知动作和不安全 tab.open_run URL", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-validation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });
  await assert.rejects(
    store.create({ action: "unknown", input: { text: "run" } }),
    /不支持的 action/,
  );
  await assert.rejects(
    store.create({ action: "tab.open_run", input: { text: "run", url: "javascript:alert(1)" } }),
    /http\/https/,
  );
});

test("Client 上线后清除所有匹配排队任务的 waiting_target", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-target-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });
  await store.create({
    idempotencyKey: "first",
    action: "agent.run",
    target: { clientId: "client-a" },
    input: { text: "first" },
  });
  const second = await store.create({
    idempotencyKey: "second",
    action: "agent.run",
    target: { clientId: "client-a" },
    input: { text: "second" },
  });
  assert.equal(second.task.blockedReason, "waiting_target");
  await store.claim({ clientId: "client-a", leaderTabId: "tab-a", tabs: [{ tabId: "tab-a" }] });
  assert.equal((await store.get(second.task.taskId))?.blockedReason, "");
});

test("启动时忽略伪造 taskId，清理任务不能删除任务目录外文件", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "wa-remote-path-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const remoteRoot = path.join(base, "remote-control");
  const tasksDir = path.join(remoteRoot, "tasks");
  const victim = path.join(base, "victim.json");
  await mkdir(tasksDir, { recursive: true });
  await writeFile(victim, "keep", "utf8");
  await writeFile(
    path.join(tasksDir, "forged.json"),
    JSON.stringify({
      v: 1,
      taskId: "../../victim",
      status: "completed",
      finishedAt: 1,
      expiresAt: 1,
      stateDeadlineAt: null,
    }),
    "utf8",
  );

  const store = createRemoteTaskStore({ root: remoteRoot, now: () => 10 * 24 * 60 * 60 * 1000 });
  await store.sweep();

  await access(victim);
  assert.deepEqual(await store.get("../../victim"), null);
});
