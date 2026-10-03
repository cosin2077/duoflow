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
  await store.claim({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a" },
  });
  assert.equal((await store.get(second.task.taskId))?.blockedReason, "");
});

test("启动时拒绝伪造 taskId，清理任务不能删除任务目录外文件", async (t) => {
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
      taskId: "../../victim",
      status: "completed",
      finishedAt: 1,
      expiresAt: 1,
      stateDeadlineAt: null,
    }),
    "utf8",
  );

  const store = createRemoteTaskStore({ root: remoteRoot, now: () => 10 * 24 * 60 * 60 * 1000 });
  await assert.rejects(store.sweep(), /无法加载任务文件/);
  await access(victim);
});

async function memoryStore() {
  const tasks = new Map<string, import("../../src/remote-control/model.js").RemoteTask>();
  let timestamp = 1_000_000;
  let counter = 0;
  const store = createRemoteTaskStore({
    root: "/unused",
    now: () => timestamp,
    randomId: (prefix) => `${prefix}-${++counter}`,
    repository: {
      ready: async () => undefined,
      loadAll: async () => [...tasks.values()].map((task) => structuredClone(task)),
      save: async (task) => {
        tasks.set(task.taskId, structuredClone(task));
      },
      delete: async (id) => {
        tasks.delete(id);
      },
    },
  });
  const endpoint = (tabId = "tab-a", documentId = "document") => ({
    clientId: "browser",
    documentId,
    documentSequence: documentId === "document" ? 1 : 2,
    tab: { tabId, host: "example.test", url: "https://example.test/a" },
  });
  return {
    store,
    tasks,
    endpoint,
    advance: (ms: number) => {
      timestamp += ms;
    },
  };
}

test("已接纳的本地 queued 保持 dispatched 且不再次认领", async () => {
  const { store, endpoint } = await memoryStore();
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim(endpoint());
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "browser",
    tabId: "tab-a",
    documentId: "document",
    documentSequence: 1,
    convId: "conv",
  });
  const queued = await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 1,
    type: "queued",
  });
  assert.equal(queued.task.status, "dispatched");
  assert.equal(queued.task.execution?.phase, "queued");
  assert.equal((await store.claim(endpoint("tab-b"))).task, null);
  await store.transition(created.task.taskId, accepted.executionToken, {
    sequence: 2,
    type: "running",
  });
  await store.shutdown();
});

test("事件 sequence 缺口明确拒绝，不能跳过未持久化事件", async () => {
  const { store, endpoint } = await memoryStore();
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim(endpoint());
  const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
    clientId: "browser",
    tabId: "tab-a",
    documentId: "document",
    documentSequence: 1,
    convId: "conv",
  });
  await assert.rejects(
    store.transition(created.task.taskId, accepted.executionToken, {
      sequence: 2,
      type: "running",
    }),
    /必须连续/,
  );
  assert.equal((await store.get(created.task.taskId))?.execution?.lastSequence, 0);
  await store.shutdown();
});

test("文档序号允许新文档接管；旧登记和 disconnect 不影响新文档", async () => {
  const { store, endpoint } = await memoryStore();
  await store.claim(endpoint(), 0);
  await store.claim(endpoint("tab-a", "new-document"));
  await assert.rejects(store.claim(endpoint()), /旧文档不能重新登记/);
  await assert.rejects(store.claim({ ...endpoint(), documentId: "forged" }), /旧文档不能重新登记/);
  await store.disconnect("browser", "tab-a", "document");
  assert.equal((await store.clients())[0]?.tabs[0]?.tabId, "tab-a");
  await store.shutdown();
});

test("同一端点只有一个长轮询，中止后新文档可登记", async () => {
  const { store, endpoint } = await memoryStore();
  const controller = new AbortController();
  const pending = store.claim(endpoint(), 5000, controller.signal);
  for (let attempt = 0; attempt < 100 && !(await store.stats()).activeLongPolls; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 1));
  await assert.rejects(store.claim(endpoint()), /已有长轮询/);
  controller.abort();
  await pending;
  await store.claim(endpoint("tab-a", "new-document"));
  await store.shutdown();
});
test("新文档序号中止旧 poll；旧请求不能认领随后创建的任务", async () => {
  const { store, endpoint } = await memoryStore();
  const old = store.claim(endpoint(), 5000);
  for (let count = 0; count < 100 && !(await store.stats()).activeLongPolls; count++)
    await new Promise((resolve) => setTimeout(resolve, 1));
  await store.claim(endpoint("tab-a", "next"), 0, undefined, true);
  assert.equal((await old).task, null);
  const created = await store.create({ action: "agent.run", input: { text: "new document" } });
  await assert.rejects(store.claim(endpoint()), /旧文档不能重新登记/);
  assert.equal((await store.claim(endpoint("tab-a", "next"))).task?.taskId, created.task.taskId);
  await store.shutdown();
});

test("accept 不能把 claim 换给其他 Tab", async () => {
  const { store, endpoint } = await memoryStore();
  const created = await store.create({ action: "agent.run", input: { text: "run" } });
  const claimed = await store.claim(endpoint());
  await store.claim(endpoint("tab-b"));
  await assert.rejects(
    store.accept(created.task.taskId, claimed.claimToken, {
      clientId: "browser",
      tabId: "tab-b",
      documentId: "document",
      documentSequence: 1,
      convId: "conv",
    }),
    /claim 不一致/,
  );
  await store.shutdown();
});

test("开页持久化一次，经目标登记和 handoff 后才 accept", async () => {
  const { store, endpoint } = await memoryStore();
  const created = await store.create({
    action: "tab.open_run",
    input: { text: "run", url: "https://example.test/a" },
  });
  const claimed = await store.claim(endpoint());
  assert.equal(
    (await store.open(created.task.taskId, claimed.claimToken, endpoint())).duplicate,
    false,
  );
  assert.equal(
    (await store.open(created.task.taskId, claimed.claimToken, endpoint())).duplicate,
    true,
  );
  await store.claim(endpoint("destination"), 0, undefined, true);
  const handoff = await store.handoff(created.task.taskId, endpoint("destination"));
  const accepted = await store.accept(created.task.taskId, handoff.claimToken, {
    clientId: "browser",
    tabId: "destination",
    documentId: "document",
    documentSequence: 1,
    convId: "conv",
  });
  assert.equal(accepted.task.status, "dispatched");
  assert.equal(accepted.task.execution?.tabId, "destination");
  assert.equal(typeof accepted.executionId, "string");
  await store.shutdown();
});

test("开页交接只允许一个目标 Tab，错误 origin 和过期不能接管", async () => {
  const { store, endpoint, advance } = await memoryStore();
  const created = await store.create({
    action: "tab.open_run",
    input: { text: "run", url: "https://example.test/a" },
  });
  const claimed = await store.claim(endpoint());
  await store.open(created.task.taskId, claimed.claimToken, endpoint());
  await store.claim(endpoint("destination"), 0, undefined, true);
  const bad = { ...endpoint("bad"), tab: { tabId: "bad", url: "https://different.test/a" } };
  await store.claim(bad, 0, undefined, true);
  await assert.rejects(store.handoff(created.task.taskId, bad), /不匹配/);
  await store.handoff(created.task.taskId, endpoint("destination"));
  advance(120_001);
  assert.equal((await store.get(created.task.taskId))?.status, "uncertain");
  assert.equal((await store.claim(endpoint())).task, null);
  await store.shutdown();
});

test("导航与恢复绑定原物理 Tab、目标 URL 和当前登记文档", async () => {
  const { store, endpoint } = await memoryStore();
  const created = await store.create({ action: "agent.run", input: { text: "navigate" } });
  const claim = await store.claim(endpoint());
  const accepted = await store.accept(created.task.taskId, claim.claimToken, {
    clientId: "browser",
    tabId: "tab-a",
    documentId: "document",
    documentSequence: 1,
    convId: "conv",
  });
  await store.navigate(
    created.task.taskId,
    accepted.executionToken,
    "https://target.test/path?q=1",
  );
  await store.disconnect("browser", "tab-a", "document");
  const destination = {
    clientId: "browser",
    documentId: "next",
    documentSequence: 2,
    tab: { tabId: "tab-a", url: "https://target.test/path?q=1", host: "target.test" },
  };
  await store.claim(destination, 0, undefined, true);
  const bad = { ...destination, tab: { ...destination.tab, tabId: "other" } };
  await store.claim(bad, 0, undefined, true);
  await assert.rejects(
    store.resume(created.task.taskId, accepted.executionToken, bad, "next-conv"),
    /不匹配/,
  );
  const resumed = await store.resume(
    created.task.taskId,
    accepted.executionToken,
    destination,
    "next-conv",
  );
  assert.equal(resumed.resolvedConvId, "next-conv");
  assert.equal(resumed.execution?.navigation, null);
  assert.equal(resumed.execution?.id, accepted.executionId);
  await store.shutdown();
});
