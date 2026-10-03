import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("JsonRemoteTaskRepository 拒绝文件名不匹配和损坏任务且不允许 taskId 越界", async (t) => {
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

  await assert.rejects(repository.loadAll(), /无法加载任务文件/);
  assert.equal(warnings.length, 1);
  await assert.rejects(repository.save(task("../../escape")), /taskId/);
  await assert.rejects(repository.delete("../../escape"), /taskId/);
});
