import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { asTask, awaitInterruption } from "../../src/remote-control/a2a.js";
import { createRemoteTaskStore } from "../../src/remote-control/task-coordinator.js";

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "df-a2a-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const headers = {
  authorization: "Bearer alice-test",
  "a2a-version": "1.0",
  "content-type": "application/a2a+json",
};
const base = "/duoflow/api/a2a";
const payload = {
  message: { messageId: "one", role: "ROLE_USER", parts: [{ text: "private instruction" }] },
  metadata: { duoflow: { clientId: "browser", url: "https://site.test/path" } },
  configuration: { returnImmediately: true },
};

test("A2A discovery is opt-in and requires authenticated tenants", async (t) => {
  const root = await setup(t);
  const config = loadConfig([], {}, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  assert.equal((await app.inject("/.well-known/agent-card.json")).statusCode, 404);
  assert.equal((await app.inject(`${base}/tasks`)).statusCode, 404);
  await assert.rejects(
    buildApp({ config: { ...config, a2aOrigin: "https://example.test" }, logger: false }),
    /authentication/,
  );
  assert.throws(
    () => loadConfig([], { WA_A2A_ORIGIN: "http://example.test" }, { projectDir: root }),
    /HTTPS/,
  );
});

test("A2A discovery, version, auth, dispatch, replay, cursor, isolation and cancellation", async (t) => {
  const root = await setup(t);
  const config = loadConfig(
    [],
    { WA_A2A_ORIGIN: "https://server.test", WA_AUTH_USERS: "alice|a|alice-test\nbob|b|bob-test" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const card = await app.inject({
    url: "/.well-known/agent-card.json",
    headers: { host: "other.test" },
  });
  assert.equal(card.statusCode, 200);
  assert.equal(card.json().supportedInterfaces[0].url, `https://server.test${base}`);
  assert.equal((await app.inject(`${base}/tasks`)).statusCode, 401);
  const old = await app.inject({
    url: `${base}/tasks`,
    headers: { ...headers, "a2a-version": "0.3" },
  });
  assert.equal(old.json().error.details[0].reason, "VERSION_NOT_SUPPORTED");
  const send = (body: object) =>
    app.inject({ method: "POST", url: `${base}/message:send`, headers, payload: body });
  const bad = await send({
    ...payload,
    metadata: { duoflow: { clientId: "", url: "file:///tmp" } },
  });
  assert.equal(bad.statusCode, 400);
  const first = await send(payload);
  assert.equal(first.statusCode, 200, first.body);
  const task = first.json().task;
  assert.equal(task.status.state, "TASK_STATE_SUBMITTED");
  assert.doesNotMatch(first.body, /private instruction|site.test|claimToken/);
  assert.equal((await send(payload)).json().task.id, task.id);
  assert.equal(
    (await send({ ...payload, message: { ...payload.message, parts: [{ text: "different" }] } }))
      .statusCode,
    409,
  );
  const second = await send({ ...payload, message: { ...payload.message, messageId: "two" } });
  const url = `${base}/tasks/${task.id}`;
  const bob = { ...headers, authorization: "Bearer bob-test" };
  assert.equal((await app.inject({ url, headers: bob })).statusCode, 404);
  assert.equal(
    (await app.inject({ url: `${url}:cancel`, method: "POST", headers: bob, payload: {} }))
      .statusCode,
    404,
  );
  const list = (suffix: string) => app.inject({ url: `${base}/tasks${suffix}`, headers });
  const page = (await list("?pageSize=1")).json();
  assert.equal(page.totalSize, 2);
  assert.equal(page.tasks[0].artifacts, undefined);
  const next = (await list(`?pageSize=1&pageToken=${page.nextPageToken}`)).json();
  assert.equal(next.nextPageToken, "");
  assert.deepEqual(
    new Set([page.tasks[0].id, next.tasks[0].id]),
    new Set([task.id, second.json().task.id]),
  );
  const cancel = () => app.inject({ method: "POST", url: `${url}:cancel`, headers, payload: {} });
  assert.equal((await cancel()).json().status.state, "TASK_STATE_CANCELED");
  assert.equal((await cancel()).json().error.details[0].reason, "TASK_NOT_CANCELABLE");
  assert.equal((await list("?status=TASK_STATE_CANCELED")).json().totalSize, 1);
  const blocked = await send({ ...payload, configuration: {} });
  assert.equal(blocked.json().task.status.state, "TASK_STATE_CANCELED");
});

test("A2A uses actual remote ownership, persists interruptions and never reports uncertain work as successful", async (t) => {
  const root = await setup(t);
  let store = createRemoteTaskStore({ root });
  t.after(() => store.shutdown());
  const input = {
    action: "tab.open_run",
    target: { clientId: "browser" },
    input: { text: "test", url: "https://site.test/" },
    idempotencyKey: "same",
  };
  const { task } = await store.create(input, "a2a");
  const native = await store.create(input);
  assert.notEqual(task.taskId, native.task.taskId);
  assert.equal((await store.listA2A()).length, 1);
  const endpoint = {
    a2aVersion: "1.0",
    clientId: "browser",
    documentId: "first",
    documentSequence: 1,
    tab: { tabId: "7", url: "https://other.test/" },
  };
  await store.upsertEndpoint({ ...endpoint, a2aVersion: undefined });
  const nativeOnly = await store.claimForClient("browser");
  assert.deepEqual(
    nativeOnly.map((item) => item.task.taskId),
    [native.task.taskId],
  );
  const claim = await store.claim(endpoint);
  assert.equal(claim.task?.taskId, task.taskId);
  await store.open(task.taskId, claim.claimToken, endpoint);
  const target = { ...endpoint, documentId: "second", tab: { tabId: "8", url: input.input.url } };
  await store.upsertEndpoint(target);
  const handoff = await store.handoff(task.taskId, target);
  const { executionToken } = await store.accept(task.taskId, handoff.claimToken, {
    ...target,
    tabId: "8",
    convId: "conv",
  });
  const progress = (state: string, revision: number, token = executionToken) =>
    store.emitDelta(task.taskId, token, {
      kind: "status",
      detail: { event: "run.state", state, revision },
    });
  const get = async () => {
    const current = await store.get(task.taskId);
    assert.ok(current);
    return asTask(current);
  };
  await progress("paused", 99, "wrong");
  assert.equal((await get()).status.state, "TASK_STATE_WORKING");
  const waiting = awaitInterruption(store, task, AbortSignal.timeout(2000));
  await progress("approval", 3);
  assert.equal(asTask(await waiting).status.state, "TASK_STATE_INPUT_REQUIRED");
  await store.transition(task.taskId, executionToken, { type: "running", sequence: 1 });
  await store.shutdown();
  store = createRemoteTaskStore({ root });
  assert.equal((await store.create(input, "a2a")).created, false);
  await progress("working", 2);
  assert.equal((await get()).metadata.duoflow.state, "approval");
  await progress("working", 4);
  assert.equal((await get()).status.state, "TASK_STATE_WORKING");
  await store.transition(task.taskId, executionToken, { type: "uncertain", sequence: 2 });
  assert.equal((await get()).status.state, "TASK_STATE_WORKING");
  await store.transition(task.taskId, executionToken, {
    type: "completed",
    sequence: 3,
    result: "done",
  });
  await progress("paused", 5);
  assert.equal((await get()).artifacts?.[0]?.parts[0]?.text, "done");
  assert.equal((await get()).status.state, "TASK_STATE_COMPLETED");
});

test("hosted tasks survive restart, wait until due and are fenced to the assigned browser", async (t) => {
  const root = await setup(t);
  let now = 1000;
  let store = createRemoteTaskStore({ root, now: () => now });
  t.after(() => store.shutdown());
  const endpoint = {
    clientId: "worker",
    a2aVersion: "1.0",
    documentId: "doc",
    documentSequence: 1,
    tab: { tabId: "7", host: "example.test" },
  };
  const input = {
    action: "tab.open_run",
    target: { clientId: "worker" },
    input: { text: "test", url: "https://site.test/" },
    idempotencyKey: "scheduled",
  };
  const { task } = await store.create(input, "a2a", 5000);
  assert.equal(task.blockedReason, "scheduled:5000");
  assert.equal((await store.claim(endpoint)).task, null);
  await store.shutdown();
  store = createRemoteTaskStore({ root, now: () => now });
  await store.upsertEndpoint(endpoint);
  assert.deepEqual(await store.claimForClient("worker"), []);
  await assert.rejects(store.create(input, "a2a", 6000), /idempotencyKey/);
  now = 5000;
  await store.sweep();
  assert.equal((await store.create(input, "a2a", 5000)).created, false);
  assert.equal((await store.claim({ ...endpoint, clientId: "other" })).task, null);
  const claimed = await store.claimForClient("worker");
  assert.equal(claimed[0]?.task.taskId, task.taskId);
  assert.deepEqual(await store.claimForClient("worker"), []);
  assert.equal((await store.cancel(task.taskId)).status, "cancelled");
});

test("console login does not authorize A2A access without an explicit bearer", async (t) => {
  const root = await setup(t);
  const config = loadConfig(
    [],
    {
      WA_A2A_ORIGIN: "https://server.test",
      WA_AUTH_TOKEN: crypto.randomUUID(),
      WA_ROOT_API_ALIAS: "true",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const login = await app.inject({
    method: "POST",
    url: "/api/console/auth/login",
    payload: { mode: "token", token: config.authToken },
  });
  assert.equal(login.statusCode, 200);
  const cookie = String(login.headers["set-cookie"]).split(";")[0] ?? "";
  assert.ok(cookie.startsWith("duoflow_console_sid="));
  const result = await app.inject({
    url: "/api/a2a/tasks",
    headers: { cookie, "a2a-version": "1.0" },
  });
  assert.equal(result.statusCode, 401);
  assert.equal((await app.inject("/.well-known/agent-card.json")).statusCode, 200);
  assert.equal((await app.inject("/")).statusCode, 200);
});
