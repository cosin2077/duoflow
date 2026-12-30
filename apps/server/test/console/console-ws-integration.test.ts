import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

const API = "/duoflow/api";

function extractCookie(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const item of list) {
    const first = item.split(";", 1)[0] ?? "";
    if (first.startsWith(`${name}=`)) return first;
  }
  return "";
}

function waitForWsOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS open timeout")), 5_000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForWsReject(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.on("error", () => undefined);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("WS reject timeout"));
    }, 5_000);
    ws.once("unexpected-response", (req, res) => {
      clearTimeout(timer);
      res.resume();
      req.destroy();
      resolve(res.statusCode ?? 0);
    });
    ws.once("open", () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error("Expected WS upgrade rejection, but opened"));
    });
  });
}

class MessageQueue {
  private readonly buffer: Array<Record<string, unknown>> = [];
  private readonly waiters: Array<{
    predicate: (msg: Record<string, unknown>) => boolean;
    resolve: (msg: Record<string, unknown>) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(ws: WebSocket) {
    ws.on("message", (raw) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) as Record<
          string,
          unknown
        >;
      } catch {
        return;
      }
      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i]!;
        if (waiter.predicate(parsed)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
          return;
        }
      }
      this.buffer.push(parsed);
    });
  }

  next(
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5_000,
  ): Promise<Record<string, unknown>> {
    const idx = this.buffer.findIndex(predicate);
    if (idx >= 0) {
      const [found] = this.buffer.splice(idx, 1);
      return Promise.resolve(found!);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const wi = this.waiters.findIndex((w) => w.resolve === resolve);
        if (wi >= 0) this.waiters.splice(wi, 1);
        reject(new Error(`Timed out waiting for WS message (buffered=${this.buffer.length})`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }
}

test("Console WS 鉴权、Origin 防护、实时事件推送及 Phase 2 实时运行轨迹端到端验证", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-ws-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "secret-token", WA_ROOT_API_ALIAS: "true" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const openSockets: WebSocket[] = [];
  t.after(async () => {
    for (const sock of openSockets) {
      try {
        sock.terminate();
      } catch {
        // ignore
      }
    }
    await app.close();
  });

  const httpUrl = new URL(address);
  const wsBase = `ws://127.0.0.1:${httpUrl.port}`;
  const sameOrigin = `http://127.0.0.1:${httpUrl.port}`;

  // 1. Static asset ws-client.js is allowlisted and served
  const wsClientJsRes = await app.inject({
    method: "GET",
    url: "/duoflow/console/assets/ws-client.js",
  });
  assert.equal(wsClientJsRes.statusCode, 200);
  assert.match(String(wsClientJsRes.headers["content-type"]), /^application\/javascript/);

  // 2. Unauthenticated upgrade rejected with 401
  const unauthStatus = await waitForWsReject(`${wsBase}${API}/console/ws`, {
    origin: sameOrigin,
  });
  assert.equal(unauthStatus, 401);

  // 3. Login via console session cookie
  const loginRes = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "token", token: "secret-token" },
  });
  assert.equal(loginRes.statusCode, 200);
  const cookie = extractCookie(loginRes.headers["set-cookie"], "duoflow_console_sid");
  assert.ok(cookie.startsWith("duoflow_console_sid="));
  const csrfToken = (loginRes.json() as { csrfToken: string }).csrfToken;

  // 4. Cross-origin CSWSH attempt with valid cookie is rejected with 403
  const cswshStatus = await waitForWsReject(`${wsBase}${API}/console/ws`, {
    origin: "https://evil.example",
    cookie,
  });
  assert.equal(cswshStatus, 403);

  // 5. Connect Admin Console WS via cookie + same-origin
  const adminWs = new WebSocket(`${wsBase}${API}/console/ws`, {
    headers: { origin: sameOrigin, cookie },
  });
  openSockets.push(adminWs);
  const adminQueue = new MessageQueue(adminWs);
  await waitForWsOpen(adminWs);

  const welcome = await adminQueue.next((m) => m.type === "console.welcome");
  assert.equal(typeof welcome.heartbeatMs, "number");

  // Ping / Pong
  adminWs.send(JSON.stringify({ type: "ping", ts: 12345 }));
  const pong = await adminQueue.next((m) => m.type === "pong");
  assert.equal(pong.ts, 12345);

  // Subscribe to all core topics + live-runs
  adminWs.send(
    JSON.stringify({
      type: "subscribe",
      topics: ["clients", "tasks", "trajectories", "live-runs"],
    }),
  );
  const initialLiveSnapshot = await adminQueue.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs" &&
      (m.data as { kind?: string })?.kind === "snapshot",
  );
  assert.deepEqual((initialLiveSnapshot.data as { items: unknown[] }).items, []);

  // 6. Connect Extension WS -> triggers clients.changed AND receives telemetry.watch enabled=true
  const ticketRes = await app.inject({
    method: "POST",
    url: `${API}/remote-control/ws-ticket`,
    headers: { authorization: "Bearer secret-token" },
  });
  assert.equal(ticketRes.statusCode, 200);
  const { ticket } = ticketRes.json() as { ticket: string };

  const extWs = new WebSocket(
    `${wsBase}${API}/remote-control/ws?ticket=${encodeURIComponent(ticket)}`,
    { headers: { origin: "chrome-extension://abcdefghijklmnop" } },
  );
  openSockets.push(extWs);
  const extQueue = new MessageQueue(extWs);
  await waitForWsOpen(extWs);
  await extQueue.next((m) => m.type === "server.welcome");

  extWs.send(
    JSON.stringify({
      type: "client.hello",
      requestId: "hello-1",
      clientId: "ext:ws-test-1",
      clientName: "Test Browser",
      endpoints: [
        {
          clientId: "ext:ws-test-1",
          clientName: "Test Browser",
          documentId: "doc-1",
          documentSequence: 1,
          tab: {
            tabId: "101",
            host: "example.com",
            url: "https://example.com/",
            title: "Example",
            state: "idle",
            activeConvId: "",
            recentConversations: [],
          },
        },
      ],
    }),
  );

  // Extension receives ack AND telemetry.watch { enabled: true }
  await extQueue.next((m) => m.type === "ack" && m.requestId === "hello-1");
  const watchOn = await extQueue.next((m) => m.type === "telemetry.watch");
  assert.equal(watchOn.enabled, true);

  // Admin receives clients.changed
  const clientsChanged = await adminQueue.next(
    (m) =>
      m.type === "event" &&
      m.topic === "clients" &&
      (m.data as { kind?: string })?.kind === "changed",
  );
  assert.equal(clientsChanged.topic, "clients");

  // 7. Create a remote task -> Admin receives tasks event
  const createTaskRes = await app.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    headers: { cookie, "x-duoflow-csrf": csrfToken },
    payload: {
      action: "agent.run",
      target: { clientId: "ext:ws-test-1", tabId: "101" },
      input: { text: "hello live ws" },
    },
  });
  assert.equal(createTaskRes.statusCode, 201);
  const createdTaskId = (createTaskRes.json() as { task: { taskId: string } }).task.taskId;
  const taskEvent = await adminQueue.next(
    (m) =>
      m.type === "event" &&
      m.topic === "tasks" &&
      (m.data as { task?: { taskId?: string } })?.task?.taskId === createdTaskId,
  );
  assert.equal((taskEvent.data as { task: { taskId: string } }).task.taskId, createdTaskId);

  // 8. Phase 2: Extension pushes live telemetry events -> Admin receives live_run.updated + HTTP snapshot works
  const now = Date.now();
  extWs.send(
    JSON.stringify({
      type: "telemetry.events",
      events: [
        {
          runId: "run_live_1",
          conversationId: "conv_live_1",
          title: "Inspect pricing page",
          origin: "https://example.com",
          model: "gpt-5.4",
          mode: "agent",
          source: "user",
          extensionVersion: "0.101.29",
          eventType: "run.start",
          ts: now,
          data: { prompt: "Inspect pricing page" },
        },
        {
          runId: "run_live_1",
          eventType: "tool.call",
          ts: now + 50,
          data: { callId: "tc-1", name: "get_page_text", argsPreview: '{"scope":"main"}' },
        },
        {
          runId: "run_live_1",
          eventType: "tool.result",
          ts: now + 120,
          data: {
            callId: "tc-1",
            name: "get_page_text",
            ok: true,
            durationMs: 70,
            resultPreview: "Pricing: $10/mo",
          },
        },
      ],
    }),
  );

  const liveUpdated = await adminQueue.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs" &&
      (m.data as { kind?: string; run?: { runId?: string; stepCount?: number } })?.kind ===
        "updated" &&
      (m.data as { run?: { stepCount?: number } })?.run?.stepCount === 3,
  );
  const liveRunSummary = (liveUpdated.data as { run: { runId: string; toolCalls: number } }).run;
  assert.equal(liveRunSummary.runId, "run_live_1");
  assert.equal(liveRunSummary.toolCalls, 1);

  const listLiveRes = await app.inject({
    method: "GET",
    url: `${API}/console/live-runs`,
    headers: { cookie },
  });
  assert.equal(listLiveRes.statusCode, 200);
  const liveListBody = listLiveRes.json() as { ok: boolean; items: Array<{ runId: string }> };
  assert.equal(liveListBody.items.length, 1);
  assert.equal(liveListBody.items[0]?.runId, "run_live_1");

  const detailLiveRes = await app.inject({
    method: "GET",
    url: `${API}/console/live-runs/run_live_1`,
    headers: { cookie },
  });
  assert.equal(detailLiveRes.statusCode, 200);
  const liveDetail = (detailLiveRes.json() as { run: { steps: unknown[] } }).run;
  assert.equal(liveDetail.steps.length, 3);

  // 9. Upload finalized trajectory for run_live_1 -> Admin gets trajectory.upserted AND live_run.removed with finalizedTrajectoryId
  const uploadRes = await app.inject({
    method: "POST",
    url: `${API}/trajectories`,
    headers: { authorization: "Bearer secret-token" },
    payload: {
      format: "duoflow-trajectory-report",
      version: 1,
      taskOutcome: "completed",
      meta: {
        schemaVersion: 2,
        uploadMode: "conversation-overwrite",
        conversationId: "conv_live_1",
        runId: "run_live_1",
        traceId: "trace_conv_live_1",
        title: "Inspect pricing page",
        origin: "https://example.com",
        clientId: "ext:ws-test-1",
        clientName: "Test Browser",
      },
      runs: [
        {
          runId: "run_live_1",
          traceId: "trace_conv_live_1",
          origin: "https://example.com",
          outcome: "completed",
          taskOutcome: "completed",
          startedAt: now,
          endedAt: now + 500,
          durationMs: 500,
          calls: [],
          tools: [],
          errors: [],
        },
      ],
    },
  });
  assert.equal(uploadRes.statusCode, 200);
  const uploadedId = (uploadRes.json() as { id: string }).id;

  const trajUpserted = await adminQueue.next(
    (m) =>
      m.type === "event" &&
      m.topic === "trajectories" &&
      (m.data as { kind?: string; id?: string })?.kind === "upserted" &&
      (m.data as { id?: string })?.id === uploadedId,
  );
  assert.equal((trajUpserted.data as { id: string }).id, uploadedId);

  const liveRemoved = await adminQueue.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs" &&
      (m.data as { kind?: string; runId?: string })?.kind === "removed" &&
      (m.data as { runId?: string })?.runId === "run_live_1",
  );
  assert.equal(
    (liveRemoved.data as { finalizedTrajectoryId: string | null }).finalizedTrajectoryId,
    uploadedId,
  );

  // 10. Delete trajectory -> Admin receives trajectory.deleted
  const delRes = await app.inject({
    method: "DELETE",
    url: `${API}/trajectories/${encodeURIComponent(uploadedId)}`,
    headers: { cookie, "x-duoflow-csrf": csrfToken },
  });
  assert.equal(delRes.statusCode, 200);
  const trajDeleted = await adminQueue.next(
    (m) =>
      m.type === "event" &&
      m.topic === "trajectories" &&
      (m.data as { kind?: string; id?: string })?.kind === "deleted" &&
      (m.data as { id?: string })?.id === uploadedId,
  );
  assert.equal((trajDeleted.data as { id: string }).id, uploadedId);

  // 11. Unsubscribe Admin from live-runs -> Extension receives telemetry.watch enabled=false
  adminWs.send(JSON.stringify({ type: "unsubscribe", topics: ["live-runs"] }));
  const watchOff = await extQueue.next((m) => m.type === "telemetry.watch");
  assert.equal(watchOff.enabled, false);
});
