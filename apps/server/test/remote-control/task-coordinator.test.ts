import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { RemoteTask } from "../../src/remote-control/model.js";
import { createRemoteTaskStore } from "../../src/remote-control/task-coordinator.js";
import type { RemoteTaskRepository } from "../../src/remote-control/task-repository.js";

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

  // 伪造的 taskId 只让那一份文件被隔离，不应毒化整个 store。
  const store = createRemoteTaskStore({ root: remoteRoot, now: () => 10 * 24 * 60 * 60 * 1000 });
  assert.deepEqual(await store.sweep(), { changed: 0 });
  assert.deepEqual(await store.get("forged"), null);
  await access(victim);
  await store.shutdown();
});

function flakyRepository(): RemoteTaskRepository {
  let attempts = 0;
  return {
    ready: async () => undefined,
    loadAll: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("injected load failure");
      return [];
    },
    save: async () => undefined,
    delete: async () => undefined,
  };
}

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
  await store.claim(endpoint());
  await store.claim(endpoint("tab-a", "new-document"));
  await assert.rejects(store.claim(endpoint()), /旧文档不能重新登记/);
  await assert.rejects(store.claim({ ...endpoint(), documentId: "forged" }), /旧文档不能重新登记/);
  await store.disconnect("browser", "tab-a", "document");
  assert.equal((await store.clients())[0]?.tabs[0]?.tabId, "tab-a");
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
  await store.claim(endpoint("destination"), { registerOnly: true });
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
  await store.claim(endpoint("destination"), { registerOnly: true });
  const bad = { ...endpoint("bad"), tab: { tabId: "bad", url: "https://different.test/a" } };
  await store.claim(bad, { registerOnly: true });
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
  await store.claim(destination, { registerOnly: true });
  const bad = { ...destination, tab: { ...destination.tab, tabId: "other" } };
  await store.claim(bad, { registerOnly: true });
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

test("initialize 失败不缓存 rejection：坏文件隔离后同一 store 能自愈", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-heal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tasksDir = path.join(root, "tasks");
  await mkdir(tasksDir, { recursive: true });
  // 让 loadAll 本身失败（目录不可读）：模拟瞬时 IO 故障而不是坏文件。
  await rm(tasksDir, { recursive: true, force: true });
  const store = createRemoteTaskStore({ root, repository: flakyRepository() });
  await assert.rejects(store.get("rt-1"), /injected load failure/);
  // 第二次调用必须重试而不是复用上一次的 rejection。
  assert.equal(await store.get("rt-1"), null);
  await store.shutdown();
});

test("终态任务超过上限时按 finishedAt 从最旧开始淘汰", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-terminal-cap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1_000_000;
  let counter = 0;
  const store = createRemoteTaskStore({
    root,
    now: () => clock,
    randomId: (prefix) => `${prefix}-${++counter}`,
  });
  const endpoint = {
    clientId: "browser",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a", host: "example.test", url: "https://example.test/a" },
  };
  const terminalIds: string[] = [];
  for (let index = 0; index < 1001; index += 1) {
    clock += 1;
    const created = await store.create({ action: "agent.run", input: { text: `cap-${index}` } });
    const claimed = await store.claim(endpoint);
    assert.equal(claimed.task?.taskId, created.task.taskId);
    const accepted = await store.accept(created.task.taskId, claimed.claimToken, {
      clientId: "browser",
      tabId: "tab-a",
      convId: "conv",
      documentId: "document",
      documentSequence: 1,
    });
    await store.transition(created.task.taskId, accepted.executionToken, {
      sequence: 1,
      type: "completed",
      result: "done",
    });
    terminalIds.push(created.task.taskId);
  }
  await store.sweep();

  const oldest = terminalIds[0] ?? "";
  const newest = terminalIds[terminalIds.length - 1] ?? "";
  assert.equal(await store.get(oldest), null);
  assert.equal((await store.get(newest))?.status, "completed");
  const remaining = (await store.stats()).statusCounts.completed ?? 0;
  assert.equal(remaining, 1000);
  assert.ok(!(await readdir(path.join(root, "tasks"))).includes(`${oldest}.json`));
  await store.shutdown();
});

test("sweep 只克隆需要变更的任务，无需变更时不产生持久化写入", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-sweep-clone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let saves = 0;
  let loads = 0;
  const persisted = new Map<string, RemoteTask>();
  const store = createRemoteTaskStore({
    root: "/unused",
    now: () => 1_000_000,
    randomId: (prefix) => `${prefix}-${persisted.size + 1}`,
    repository: {
      ready: async () => undefined,
      loadAll: async () => {
        loads += 1;
        return [...persisted.values()].map((task) => structuredClone(task));
      },
      save: async (task) => {
        saves += 1;
        persisted.set(task.taskId, structuredClone(task));
      },
      delete: async (taskId) => {
        persisted.delete(taskId);
      },
    },
  });
  for (let index = 0; index < 5; index += 1) {
    await store.create({ action: "agent.run", input: { text: `idle-${index}` } });
  }
  const savesAfterCreate = saves;
  assert.equal(loads, 1);

  const realClone = globalThis.structuredClone;
  let clones = 0;
  globalThis.structuredClone = ((...args: Parameters<typeof realClone>) => {
    clones += 1;
    return realClone(...args);
  }) as typeof globalThis.structuredClone;
  t.after(() => {
    globalThis.structuredClone = realClone;
  });
  // 5 个任务都处于无需变更的 queued 状态且未过期：sweep 不应克隆任何一个。
  const swept = await store.sweep();
  assert.deepEqual(swept, { changed: 0 });
  assert.equal(clones, 0);
  assert.equal(saves, savesAfterCreate);
  await store.shutdown();
});

test("sweep 降频后过期任务不再被认领", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-expired-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let counter = 0;
  const store = createRemoteTaskStore({ root, randomId: (prefix) => `${prefix}-${++counter}` });
  t.after(() => store.shutdown());

  const endpoint = () => ({
    clientId: "client-a",
    documentId: "document",
    documentSequence: 1,
    tab: { tabId: "tab-a", host: "example.test" },
  });

  // 先触发一次 sweep，让 lastSweepAt 落地；此后 60s 内的请求不会再全量扫描。
  await store.sweep();
  await store.create({
    action: "agent.run",
    input: { text: "run" },
    expiresInMs: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  // 过期任务必须认领不到：sweep 降频不能放宽 expiresAt 语义。
  const claimed = await store.claim(endpoint());
  assert.equal(claimed.task, null, "过期任务不得被认领");
});

test("scheduled A2A remains visible behind thirty newer tasks", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-scheduled-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });
  const scheduled = await store.create(
    { action: "agent.run", input: { text: "later" } },
    "a2a",
    Date.now() + 3600000,
  );
  for (let i = 0; i < 30; i++)
    await store.create({ action: "agent.run", input: { text: String(i) } });
  const page = await store.page({ group: "scheduled", source: "a2a", limit: 30 });
  assert.equal(page.summary.scheduledCount, 1);
  assert.equal((await store.page({ source: "remote" })).summary.scheduledCount, 0);
  assert.equal(page.total, 1);
  assert.equal(page.tasks[0]?.taskId, scheduled.task.taskId);
  assert.equal((await store.page({ limit: 1 })).summary.scheduledCount, 1);
});

test("sessionKey normalizes conversation.mode to session, preserves ephemeral, and persists across reload", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-remote-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createRemoteTaskStore({ root });

  // 1. Shorthand top-level sessionKey defaults conversation.mode to "session"
  const created = await store.create({
    action: "tab.open_run",
    sessionKey: "admissions-flow-1",
    ephemeral: true,
    target: { clientId: "client-1" },
    input: { url: "https://apply.example.edu", text: "Check status" },
  });
  assert.equal(created.task.target.conversation.mode, "session");
  assert.equal(created.task.target.conversation.sessionKey, "admissions-flow-1");
  assert.equal(created.task.target.conversation.ephemeral, true);

  // 2. Explicit mode="session" without sessionKey is rejected
  await assert.rejects(
    store.create({
      action: "agent.run",
      target: { clientId: "client-1", conversation: { mode: "session" } },
      input: { text: "Check" },
    }),
    /sessionKey/,
  );

  // 3. Omitting sessionKey/ephemeral keeps the exact legacy wire shape (no extra undefined keys)
  const legacy = await store.create({
    action: "agent.run",
    target: { clientId: "client-1" },
    input: { text: "Legacy" },
  });
  assert.deepEqual(legacy.task.target.conversation, { mode: "last", id: "" });
  assert.equal("sessionKey" in legacy.task.target.conversation, false);
  assert.equal("ephemeral" in legacy.task.target.conversation, false);

  await store.shutdown();

  // 4. Reloading from JsonRemoteTaskRepository preserves sessionKey & ephemeral
  const reloaded = createRemoteTaskStore({ root });
  t.after(() => reloaded.shutdown());
  const loaded = await reloaded.get(created.task.taskId);
  assert.equal(loaded?.target.conversation.mode, "session");
  assert.equal(loaded?.target.conversation.sessionKey, "admissions-flow-1");
  assert.equal(loaded?.target.conversation.ephemeral, true);
});

test("agent.steer 放行 waiting_model/waiting_tool 等活跃运行态并拒绝 idle", async () => {
  const { store, endpoint } = await memoryStore();
  await store.replaceClientEndpoints("browser", [
    {
      ...endpoint("tab-a", "doc-a"),
      tab: { tabId: "tab-a", host: "example.test", url: "https://example.test/a", state: "idle" },
    },
  ]);

  const steerIdle = await store.create({
    action: "agent.steer",
    target: { clientId: "browser", tabId: "tab-a", conversation: { mode: "id", id: "conv-1" } },
    input: { text: "steer while idle" },
  });
  assert.equal(steerIdle.task.blockedReason, "waiting_target");
  assert.deepEqual(await store.claimForClient("browser"), []);

  for (const activeState of ["waiting_model", "waiting_tool", "waiting_document", "paused"]) {
    await store.upsertEndpoint({
      ...endpoint("tab-a", "doc-a"),
      tab: {
        tabId: "tab-a",
        host: "example.test",
        url: "https://example.test/a",
        state: activeState,
        activeConvId: "conv-1",
      },
    });
    const steer = await store.create({
      action: "agent.steer",
      target: { clientId: "browser", tabId: "tab-a", conversation: { mode: "id", id: "conv-1" } },
      input: { text: `steer during ${activeState}` },
    });
    assert.equal(steer.task.blockedReason, "", `expected ${activeState} to match agent.steer`);
    const claimed = await store.claimForClient("browser");
    assert.ok(
      claimed.some((item) => item.task.taskId === steer.task.taskId),
      `expected ${activeState} steer to be claimed`,
    );
  }
});

test("同会话多条 agent.run 按 FIFO 串行排队，且不阻塞 agent.steer 或其他会话", async () => {
  const { store, endpoint, advance } = await memoryStore();
  await store.replaceClientEndpoints("browser", [
    {
      ...endpoint("tab-a", "doc-a"),
      tab: { tabId: "tab-a", host: "example.test", url: "https://example.test/a", state: "idle" },
    },
  ]);

  // 一次性连续发送 3 条同一会话的 agent.run + 1 条不同会话的 agent.run
  const t1 = await store.create({
    action: "agent.run",
    target: { clientId: "browser", tabId: "tab-a", conversation: { mode: "id", id: "conv-1" } },
    input: { text: "turn 1" },
  });
  advance(10);
  const t2 = await store.create({
    action: "agent.run",
    target: { clientId: "browser", tabId: "tab-a", conversation: { mode: "id", id: "conv-1" } },
    input: { text: "turn 2" },
  });
  advance(10);
  const t3 = await store.create({
    action: "agent.run",
    target: { clientId: "browser", tabId: "tab-a", conversation: { mode: "id", id: "conv-1" } },
    input: { text: "turn 3" },
  });
  advance(10);
  const other = await store.create({
    action: "agent.run",
    target: { clientId: "browser", tabId: "tab-a", conversation: { mode: "id", id: "conv-2" } },
    input: { text: "other conv" },
  });

  // 首次 claimForClient 只能认领 conv-1 的第 1 条 + conv-2 的独立任务；t2/t3 保持 queued
  const firstBatch = await store.claimForClient("browser");
  assert.deepEqual(
    firstBatch.map((item) => item.task.taskId),
    [t1.task.taskId, other.task.taskId],
  );
  assert.equal((await store.get(t2.task.taskId))?.status, "queued");
  assert.equal((await store.get(t3.task.taskId))?.status, "queued");

  // t1 进入运行态，端点上报 waiting_model
  const firstClaimed = firstBatch[0];
  assert.ok(firstClaimed);
  const acc1 = await store.accept(t1.task.taskId, firstClaimed.claimToken, {
    clientId: "browser",
    tabId: "tab-a",
    documentId: "doc-a",
    convId: "conv-1",
  });
  await store.transition(t1.task.taskId, acc1.executionToken, { sequence: 1, type: "running" });
  advance(100);
  await store.upsertEndpoint({
    ...endpoint("tab-a", "doc-a"),
    tab: {
      tabId: "tab-a",
      host: "example.test",
      url: "https://example.test/a",
      state: "waiting_model",
      activeConvId: "conv-1",
    },
  });

  // 中途插话 agent.steer 立即被认领，同时 t2 仍然排队不冲突
  const steer = await store.create({
    action: "agent.steer",
    target: { clientId: "browser", tabId: "tab-a", conversation: { mode: "id", id: "conv-1" } },
    input: { text: "顺便补充一点" },
  });
  const midBatch = await store.claimForClient("browser");
  assert.deepEqual(
    midBatch.map((item) => item.task.taskId),
    [steer.task.taskId],
  );
  assert.equal((await store.get(t2.task.taskId))?.status, "queued");

  // t1 完成（即使旧 endpoint 快照仍停留在 waiting_model），t2 立即按 FIFO 出队认领
  advance(100);
  await store.transition(t1.task.taskId, acc1.executionToken, {
    sequence: 2,
    type: "completed",
    result: "done 1",
  });
  const secondBatch = await store.claimForClient("browser");
  assert.deepEqual(
    secondBatch.map((item) => item.task.taskId),
    [t2.task.taskId],
  );
  assert.equal((await store.get(t3.task.taskId))?.status, "queued");

  // t2 完成后 t3 出队
  const secondClaimed = secondBatch[0];
  assert.ok(secondClaimed);
  const acc2 = await store.accept(t2.task.taskId, secondClaimed.claimToken, {
    clientId: "browser",
    tabId: "tab-a",
    documentId: "doc-a",
    convId: "conv-1",
  });
  await store.transition(t2.task.taskId, acc2.executionToken, { sequence: 1, type: "running" });
  advance(100);
  await store.transition(t2.task.taskId, acc2.executionToken, {
    sequence: 2,
    type: "completed",
    result: "done 2",
  });
  const thirdBatch = await store.claimForClient("browser");
  assert.deepEqual(
    thirdBatch.map((item) => item.task.taskId),
    [t3.task.taskId],
  );
});

test("本地侧边栏正在运行同一会话时，远程 agent.run 等待其返回 idle 后再认领", async () => {
  const { store, endpoint, advance } = await memoryStore();
  await store.replaceClientEndpoints("browser", [
    {
      ...endpoint("tab-a", "doc-a"),
      tab: {
        tabId: "tab-a",
        host: "example.test",
        url: "https://example.test/a",
        state: "waiting_model",
        activeConvId: "conv-manual",
      },
    },
  ]);

  const queued = await store.create({
    action: "agent.run",
    target: {
      clientId: "browser",
      tabId: "tab-a",
      conversation: { mode: "id", id: "conv-manual" },
    },
    input: { text: "wait for manual run" },
  });
  assert.deepEqual(await store.claimForClient("browser"), []);
  assert.equal((await store.get(queued.task.taskId))?.status, "queued");

  advance(500);
  await store.upsertEndpoint({
    ...endpoint("tab-a", "doc-a"),
    tab: {
      tabId: "tab-a",
      host: "example.test",
      url: "https://example.test/a",
      state: "idle",
      activeConvId: "conv-manual",
    },
  });
  const claimed = await store.claimForClient("browser");
  assert.deepEqual(
    claimed.map((item) => item.task.taskId),
    [queued.task.taskId],
  );
});

test("P1: 连续两次 claimForClient 未 accept 时，mode=last（无 tabId）与 mode=session 保留 claim 作用域锁不重复认领", async () => {
  const { store, endpoint, advance } = await memoryStore();
  await store.upsertEndpoint(endpoint("tab-a", "doc-a"));

  const t1 = await store.create({
    action: "agent.run",
    target: { clientId: "browser", conversation: { mode: "last" } },
    input: { text: "last-1" },
  });
  const t2 = await store.create({
    action: "agent.run",
    target: { clientId: "browser", conversation: { mode: "last" } },
    input: { text: "last-2" },
  });

  const first = await store.claimForClient("browser");
  assert.deepEqual(
    first.map((item) => item.task.taskId),
    [t1.task.taskId],
  );
  // 未 accept 时第二次 WS claimForClient 与 HTTP claim 均不得把 t2 派发到同一个 tab-a
  assert.deepEqual(await store.claimForClient("browser"), []);
  assert.equal((await store.claim(endpoint("tab-a", "doc-a"))).task, null);
  assert.equal((await store.get(t2.task.taskId))?.status, "queued");

  // 无 target.clientId 的 mode=session 在 claimed 状态同样通过 claim.clientId 锁定同会话
  const s1 = await store.create({
    action: "agent.run",
    target: { conversation: { mode: "session", sessionKey: "shared-sess" } },
    input: { text: "sess-1" },
  });
  const s2 = await store.create({
    action: "agent.run",
    target: { clientId: "browser", conversation: { mode: "session", sessionKey: "shared-sess" } },
    input: { text: "sess-2" },
  });
  const sessFirst = await store.claimForClient("browser");
  assert.deepEqual(
    sessFirst.map((item) => item.task.taskId),
    [s1.task.taskId],
  );
  assert.deepEqual(await store.claimForClient("browser"), []);
  assert.equal((await store.get(s2.task.taskId))?.status, "queued");

  // claim 过期回收后可重新按 FIFO 认领 t1 与 s1
  advance(31_000);
  const reclaimed = await store.claimForClient("browser");
  assert.deepEqual(
    reclaimed.map((item) => item.task.taskId),
    [t1.task.taskId, s1.task.taskId],
  );
});

test("P2: 同 sessionKey / convId 队头指向离线 Tab 时，WS 与 HTTP 均保持 FIFO、不饿死无关队列且放行 agent.steer", async () => {
  const { store, endpoint } = await memoryStore();
  await store.upsertEndpoint(endpoint("tab-a", "doc-a"));

  // 同 sessionKey：队头指向离线 Tab，后续指向在线 tab-a
  const sessBlockedHead = await store.create({
    action: "agent.run",
    target: {
      clientId: "browser",
      tabId: "offline",
      conversation: { mode: "session", sessionKey: "same" },
    },
    input: { text: "sess-head-offline" },
  });
  const sessSecondOnline = await store.create({
    action: "agent.run",
    target: {
      clientId: "browser",
      tabId: "tab-a",
      conversation: { mode: "session", sessionKey: "same" },
    },
    input: { text: "sess-second-online" },
  });
  // 同 convId：队头指向离线 Tab，后续指向在线 tab-a
  const convBlockedHead = await store.create({
    action: "agent.run",
    target: {
      clientId: "browser",
      tabId: "offline",
      conversation: { mode: "id", id: "conv-fifo" },
    },
    input: { text: "conv-head-offline" },
  });
  const convSecondOnline = await store.create({
    action: "agent.run",
    target: {
      clientId: "browser",
      tabId: "tab-a",
      conversation: { mode: "id", id: "conv-fifo" },
    },
    input: { text: "conv-second-online" },
  });
  // 无关 sessionKey（公平性验证）
  const unrelatedSession = await store.create({
    action: "agent.run",
    target: {
      clientId: "browser",
      tabId: "tab-a",
      conversation: { mode: "session", sessionKey: "other" },
    },
    input: { text: "sess-other" },
  });

  // WS 路径：仅认领无关 session，blocked sessionKey 与 convId 的后续任务不得越位
  const wsClaim = await store.claimForClient("browser");
  assert.deepEqual(
    wsClaim.map((item) => item.task.taskId),
    [unrelatedSession.task.taskId],
  );
  assert.equal((await store.get(sessSecondOnline.task.taskId))?.status, "queued");
  assert.equal((await store.get(convSecondOnline.task.taskId))?.status, "queued");

  // HTTP 路径：同样不得跳过离线队头去认领 sessSecondOnline 或 convSecondOnline
  assert.equal((await store.claim(endpoint("tab-a", "doc-a"))).task, null);

  // HTTP 路径公平性：新提交的无关 session 任务可立即通过 HTTP claim 认领
  const unrelatedHttp = await store.create({
    action: "agent.run",
    target: {
      clientId: "browser",
      tabId: "tab-a",
      conversation: { mode: "session", sessionKey: "other-http" },
    },
    input: { text: "sess-other-http" },
  });
  const httpFair = await store.claim(endpoint("tab-a", "doc-a"));
  assert.equal(httpFair.task?.taskId, unrelatedHttp.task.taskId);

  // agent.steer 即使同 sessionKey 队头阻塞，只要端点可插话也立即放行（WS 与 HTTP）
  await store.upsertEndpoint({
    ...endpoint("tab-a", "doc-a"),
    tab: {
      tabId: "tab-a",
      host: "example.test",
      url: "https://example.test/a",
      state: "waiting_model",
      activeConvId: "conv-fifo",
    },
  });
  const steerWs = await store.create({
    action: "agent.steer",
    target: {
      clientId: "browser",
      tabId: "tab-a",
      conversation: { mode: "session", sessionKey: "same" },
    },
    input: { text: "steer-ws" },
  });
  const wsSteerClaim = await store.claimForClient("browser");
  assert.deepEqual(
    wsSteerClaim.map((item) => item.task.taskId),
    [steerWs.task.taskId],
  );
  const steerHttp = await store.create({
    action: "agent.steer",
    target: {
      clientId: "browser",
      tabId: "tab-a",
      conversation: { mode: "id", id: "conv-fifo" },
    },
    input: { text: "steer-http" },
  });
  const httpSteerClaim = await store.claim({
    ...endpoint("tab-a", "doc-a"),
    tab: {
      tabId: "tab-a",
      host: "example.test",
      url: "https://example.test/a",
      state: "waiting_model",
      activeConvId: "conv-fifo",
    },
  });
  assert.equal(httpSteerClaim.task?.taskId, steerHttp.task.taskId);

  // 离线 Tab 上线后，队头任务 sessBlockedHead 与 convBlockedHead 优先于后续任务被认领
  await store.upsertEndpoint(endpoint("offline", "doc-offline"));
  const headClaim = await store.claimForClient("browser");
  assert.deepEqual(
    headClaim.map((item) => item.task.taskId),
    [sessBlockedHead.task.taskId, convBlockedHead.task.taskId],
  );
  assert.equal((await store.get(sessSecondOnline.task.taskId))?.status, "queued");
  assert.equal((await store.get(convSecondOnline.task.taskId))?.status, "queued");
});

test("TaskCoordinator: 含冒号 clientId (ext:uuid) 的 sessionKey 与 last 通配队头阻塞互不穿透", async (t) => {
  const { store } = await memoryStore();
  t.after(() => store.shutdown());

  const makeEp = (clientId: string, tabId: string, host = "example.test") => ({
    clientId,
    clientName: clientId,
    documentId: `doc-${clientId}-${tabId}`,
    documentSequence: 1,
    tab: { tabId, host, url: `https://${host}/${tabId}`, state: "idle" },
  });

  await store.upsertEndpoint(makeEp("plain", "tab-a"));
  await store.upsertEndpoint(makeEp("ext:uuid:1", "tab-a"));

  // 1. 未指定 clientId 的 sessionKey 队头指向 offline，第二条指向 tab-a；
  //    plain 与含冒号 ext:uuid:1 均不得越过队头认领 rt-2（WS 与 HTTP 均拦截）。
  await store.create({
    action: "agent.run",
    target: { tabId: "offline", conversation: { mode: "session", sessionKey: "team:ns:same" } },
    input: { text: "head-offline" },
  });
  const secondSession = await store.create({
    action: "agent.run",
    target: { tabId: "tab-a", conversation: { mode: "session", sessionKey: "team:ns:same" } },
    input: { text: "second-online" },
  });

  assert.deepEqual(await store.claimForClient("plain"), []);
  assert.deepEqual(await store.claimForClient("ext:uuid:1"), []);
  assert.equal((await store.claim(makeEp("ext:uuid:1", "tab-a"))).task, null);
  assert.equal((await store.get(secondSession.task.taskId))?.status, "queued");

  // 2. 定向其他 client (ext:other) 的同 sessionKey 队头不应误伤 ext:uuid:1 的独立队列
  await store.create({
    action: "agent.run",
    target: {
      clientId: "ext:other",
      tabId: "offline",
      conversation: { mode: "session", sessionKey: "isolated:key" },
    },
    input: { text: "other-client-head" },
  });
  const ownClientTask = await store.create({
    action: "agent.run",
    target: {
      clientId: "ext:uuid:1",
      tabId: "tab-a",
      conversation: { mode: "session", sessionKey: "isolated:key" },
    },
    input: { text: "own-client-run" },
  });
  const claimedOwn = await store.claimForClient("ext:uuid:1");
  assert.deepEqual(
    claimedOwn.map((c) => c.task.taskId),
    [ownClientTask.task.taskId],
  );

  // 3. 未指定 clientId 的 mode=last 队头指向 tab-b (host=other.test)，第二条指向 ext:uuid:1 的 tab-b (host=example.test)；
  //    ext:uuid:1 不得因冒号拆分失效而跳过通配 last 队头。
  await store.upsertEndpoint(makeEp("ext:uuid:1", "tab-b", "example.test"));
  await store.create({
    action: "agent.run",
    target: { tabId: "tab-b", host: "other.test", conversation: { mode: "last" } },
    input: { text: "last-head-unmatched-host" },
  });
  const lastSecond = await store.create({
    action: "agent.run",
    target: {
      clientId: "ext:uuid:1",
      tabId: "tab-b",
      host: "example.test",
      conversation: { mode: "last" },
    },
    input: { text: "last-second" },
  });
  assert.deepEqual(await store.claimForClient("ext:uuid:1"), []);
  assert.equal((await store.claim(makeEp("ext:uuid:1", "tab-b", "example.test"))).task, null);
  assert.equal((await store.get(lastSecond.task.taskId))?.status, "queued");
});

test("TaskCoordinator: 同毫秒逆序随机 ID 保持真实入队 FIFO 顺序，并在持久化重启后不退化", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "duoflow-rc-fifo-seq-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fixedNow = 1_000_000;
  let seq = 0;
  const store1 = createRemoteTaskStore({
    root: dir,
    now: () => fixedNow,
    randomId: (prefix) => `${prefix}-${100 - ++seq}`,
  });

  const createdIds: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await store1.create({
      action: "agent.run",
      target: {
        clientId: "ext:uuid",
        tabId: "tab-a",
        conversation: { mode: "session", sessionKey: "fifo-tie" },
      },
      input: { text: `step-${i}` },
    });
    createdIds.push(res.task.taskId);
    // 内部 queueSeq 不应泄漏到公开任务结构
    assert.equal("queueSeq" in res.task, false);
  }
  assert.deepEqual(createdIds, ["rt-99", "rt-98", "rt-97", "rt-96", "rt-95", "rt-94"]);
  await store1.shutdown();

  // 模拟服务重启：从同一目录重新加载，并在同一毫秒再写入字典序更小的 ID (rt-01)
  const store2 = createRemoteTaskStore({
    root: dir,
    now: () => fixedNow,
    randomId: (prefix) => (prefix === "rt" ? "rt-01" : `${prefix}-after`),
  });
  t.after(() => store2.shutdown());

  const afterRestart = await store2.create({
    action: "agent.run",
    target: {
      clientId: "ext:uuid",
      tabId: "tab-a",
      conversation: { mode: "session", sessionKey: "fifo-tie" },
    },
    input: { text: "after-restart" },
  });
  assert.equal(afterRestart.task.taskId, "rt-01");

  await store2.upsertEndpoint({
    clientId: "ext:uuid",
    clientName: "Chrome",
    documentId: "doc-1",
    documentSequence: 1,
    tab: { tabId: "tab-a", host: "example.test", url: "https://example.test/a", state: "idle" },
  });

  const expectedOrder = [...createdIds, "rt-01"];
  const claimedOrder: string[] = [];
  for (const expectedId of expectedOrder) {
    const claimed = await store2.claimForClient("ext:uuid");
    assert.equal(claimed.length, 1);
    const first = claimed[0];
    assert.ok(first);
    assert.equal(first.task.taskId, expectedId);
    claimedOrder.push(first.task.taskId);
    // 接受并完成该任务，推进队头到下一条
    const accepted = await store2.accept(first.task.taskId, first.claimToken, {
      clientId: "ext:uuid",
      tabId: "tab-a",
      convId: "conv-fifo-tie",
      documentId: "doc-1",
      documentSequence: 1,
    });
    await store2.transition(first.task.taskId, accepted.executionToken, {
      sequence: 1,
      type: "running",
    });
    await store2.transition(first.task.taskId, accepted.executionToken, {
      sequence: 2,
      type: "completed",
      result: "ok",
    });
  }
  assert.deepEqual(claimedOrder, expectedOrder);
});
