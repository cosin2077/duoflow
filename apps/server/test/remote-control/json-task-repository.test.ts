import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { JsonRemoteTaskRepository } from "../../src/remote-control/json-task-repository.js";
import type { RemoteTask } from "../../src/remote-control/model.js";

function task(taskId = "rt-one"): RemoteTask {
  return {
    taskId,
    idempotencyKey: "key-one",
    action: "agent.run",
    target: { clientId: "", tabId: "", host: "", conversation: { mode: "last", id: "" } },
    input: { text: "run", url: "" },
    resolvedClientId: "",
    resolvedTabId: "",
    resolvedConvId: "",
    status: "queued",
    blockedReason: "waiting_target",
    claim: null,
    execution: null,
    opening: null,
    result: "",
    error: "",
    requestHash: "hash",
    createdAt: 1,
    updatedAt: 1,
    expiresAt: 2,
    stateDeadlineAt: null,
    finishedAt: null,
  };
}

test("JsonRemoteTaskRepository 保持 taskId.json 布局并可保存、加载、删除", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-json-task-repo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = new JsonRemoteTaskRepository(root);

  await repository.save(task());
  assert.equal(
    JSON.parse(await readFile(path.join(root, "tasks", "rt-one.json"), "utf8")).taskId,
    "rt-one",
  );
  assert.deepEqual(await repository.loadAll(), [task()]);
  await repository.delete("rt-one");
  assert.deepEqual(await repository.loadAll(), []);
});

test("JsonRemoteTaskRepository 隔离文件名不匹配和损坏任务且不允许 taskId 越界", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-json-task-invalid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tasks = path.join(root, "tasks");
  await mkdir(tasks, { recursive: true });
  await writeFile(path.join(tasks, "forged.json"), JSON.stringify(task("different")), "utf8");
  await writeFile(path.join(tasks, "broken.json"), "{", "utf8");
  const warnings: string[] = [];
  const repository = new JsonRemoteTaskRepository(root, {
    warn: (message) => warnings.push(message),
  });

  // 坏文件只淘汰它自己：加载返回其余任务而不是整体失败。
  assert.deepEqual(await repository.loadAll(), []);
  assert.equal(warnings.length, 2);
  const quarantined = await readdir(path.join(tasks, ".corrupt"));
  assert.equal(quarantined.length, 2);
  assert.ok(quarantined.some((name) => name.endsWith("-forged.json")));
  assert.ok(quarantined.some((name) => name.endsWith("-broken.json")));
  assert.equal((await readdir(tasks)).filter((name) => name.endsWith(".json")).length, 0);

  await assert.rejects(repository.save(task("../../escape")), /taskId/);
  await assert.rejects(repository.delete("../../escape"), /taskId/);
});

test("JsonRemoteTaskRepository 一个坏文件不影响其他任务加载，且隔离后不再重复告警", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-json-task-partial-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = new JsonRemoteTaskRepository(root);
  await repository.save(task("rt-keep"));
  const tasks = path.join(root, "tasks");
  await writeFile(
    path.join(tasks, "rt-broken.json"),
    JSON.stringify({ taskId: "rt-broken" }),
    "utf8",
  );
  const warnings: string[] = [];
  const warned = new JsonRemoteTaskRepository(root, { warn: (message) => warnings.push(message) });

  assert.deepEqual(
    (await warned.loadAll()).map((loaded) => loaded.taskId),
    ["rt-keep"],
  );
  assert.equal(warnings.length, 1);
  // 隔离后第二次加载不再看到坏文件，因此不再告警：这就是"不阻塞启动"的可重试形态。
  assert.deepEqual(
    (await warned.loadAll()).map((loaded) => loaded.taskId),
    ["rt-keep"],
  );
  assert.equal(warnings.length, 1);
});
