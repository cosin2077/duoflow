import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { buildApp } from "../../src/app.js";
import { createAuthenticator } from "../../src/auth/auth-tenant.js";
import { createConsoleSessionStore } from "../../src/auth/console-session.js";
import { loadConfig } from "../../src/config/config.js";
import { type ConsoleBusEvent, createConsoleEventBus } from "../../src/console/console-events.js";
import { createConsoleWsGateway, makeConvTopic } from "../../src/console/console-ws-gateway.js";
import type { EvalJobStore } from "../../src/evals/job-store.js";
import type { TenantModules } from "../../src/http/route-context.js";
import type { PublicRemoteTask } from "../../src/remote-control/model.js";
import type {
  RemoteStoreEvent,
  RemoteTaskStore,
} from "../../src/remote-control/task-coordinator.js";

const API = "/duoflow/api";

function makeStubTask(overrides: Partial<PublicRemoteTask> = {}): PublicRemoteTask {
  return {
    taskId: "rt_test_1",
    idempotencyKey: "idem_1",
    action: "agent.run",
    target: {
      clientId: "client_1",
      tabId: "__agent__",
      host: "",
      conversation: { mode: "id", id: "conv:ultra:1" },
    },
    input: { text: "run turn 1555", url: "" },
    resolvedClientId: "client_1",
    resolvedTabId: "__agent__",
    resolvedConvId: "conv:ultra:1",
    status: "running",
    blockedReason: "",
    claim: null,
    execution: null,
    opening: null,
    result: "",
    error: "",
    createdAt: 1_000,
    updatedAt: 1_000,
    expiresAt: 60_000,
    stateDeadlineAt: null,
    finishedAt: null,
    ...overrides,
  };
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
        const i = this.waiters.findIndex((w) => w.resolve === resolve);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new Error(`Timed out waiting for WS message (buffered=${this.buffer.length})`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }
}

test("ConsoleEventBus: leading+trailing delta coalescing, flush-before-tool ordering, ring buffer replay & snapshot fallback", async () => {
  let remoteListener: ((ev: RemoteStoreEvent) => void) | null = null;
  const fakeRemote = {
    subscribe(fn: (ev: RemoteStoreEvent) => void) {
      remoteListener = fn;
      return () => {
        remoteListener = null;
      };
    },
  } as unknown as RemoteTaskStore;
  const fakeEvals = {
    subscribe() {
      return () => undefined;
    },
  } as unknown as EvalJobStore;

  let clock = 10_000;
  const bus = createConsoleEventBus({
    remote: fakeRemote,
    evalJobs: fakeEvals,
    now: () => clock,
    deltaCoalesceMs: 40,
  });

  const emitted: ConsoleBusEvent[] = [];
  bus.subscribe((ev) => emitted.push(ev));

  const task = makeStubTask();
  // Leading edge: first text delta emits immediately (0ms latency).
  remoteListener!({
    type: "task.delta",
    task,
    delta: { kind: "text", text: "Hello ", detail: { messageId: "m1" } },
  });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.type, "task.event");
  if (emitted[0]?.type === "task.event") {
    assert.equal(emitted[0].seq, 1);
    assert.equal(emitted[0].delta?.text, "Hello ");
  }

  // Rapid burst within coalesce window: coalesced into one trailing frame, flushed BEFORE tool event!
  clock += 5;
  remoteListener!({
    type: "task.delta",
    task,
    delta: { kind: "text", text: "world", detail: { messageId: "m1" } },
  });
  clock += 5;
  remoteListener!({
    type: "task.delta",
    task,
    delta: { kind: "text", text: "!", detail: { messageId: "m1" } },
  });
  assert.equal(emitted.length, 1);

  // Tool delta forces immediate flush of pending coalesced text first so ordering is strictly preserved.
  clock += 5;
  remoteListener!({
    type: "task.delta",
    task,
    delta: {
      kind: "tool",
      text: "tabs.content",
      detail: { toolName: "tabs.content", callId: "tc1" },
    },
  });
  assert.equal(emitted.length, 3);
  if (emitted[1]?.type === "task.event" && emitted[2]?.type === "task.event") {
    assert.equal(emitted[1].seq, 2);
    assert.equal(emitted[1].delta?.text, "world!");
    assert.equal(emitted[2].seq, 3);
    assert.equal(emitted[2].delta?.kind, "tool");
  }

  // Replay from seq=1 returns events 2 & 3 cleanly.
  const replay = bus.getTaskStreamReplay(task.taskId, 1);
  assert.ok(replay && replay.mode === "replay");
  assert.equal(replay.lastSeq, 3);
  assert.equal(replay.events.length, 2);
  assert.equal(replay.events[0]?.seq, 2);
  assert.equal(replay.events[1]?.seq, 3);

  // Late joiner (afterSeq = 0) gets compact snapshot with accumulated text & steps.
  const snap = bus.getTaskStreamReplay(task.taskId, 0);
  assert.ok(snap && snap.mode === "snapshot");
  assert.equal(snap.snapshot.textTail, "Hello world!");
  assert.equal(snap.snapshot.steps.length, 1);
  assert.equal(snap.snapshot.steps[0]?.name, "tabs.content");

  // Push >160 distinct status events to force ring-buffer eviction, then verify afterSeq=1 falls back to snapshot!
  for (let i = 0; i < 165; i += 1) {
    clock += 100;
    remoteListener!({
      type: "task.delta",
      task,
      delta: { kind: "status", text: `step-${i}` },
    });
  }
  const fallback = bus.getTaskStreamReplay(task.taskId, 1);
  assert.ok(fallback && fallback.mode === "snapshot");
  assert.equal(fallback.snapshot.truncatedLeading, true);
  assert.equal(fallback.snapshot.lastStatus, "step-164");

  bus.shutdown();
});

test("Console WS conv:<clientId>:<convId> live channel, telemetry.watch, seq replay, and Singleflight HTTP slice/detail", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "duoflow-ultralong-ws-"));
  const config = loadConfig(["--root", root], {
    WA_AUTH_DISABLED: "true",
    WA_BASE_PATH: "/duoflow",
  });
  const app = await buildApp({ config });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const wsBase = address.replace(/^http/, "ws");
  const clientId = "client_ultra_1";
  const convId = "conv:with:colon:1";
  const convTopic = makeConvTopic(clientId, convId);

  let extWs: WebSocket | null = null;
  let adminWs: WebSocket | null = null;
  const rpcState: {
    getCount: number;
    msgGetCount: number;
    lastGetParams: Record<string, unknown> | null;
    releasePendingRpc: (() => void) | null;
  } = {
    getCount: 0,
    msgGetCount: 0,
    lastGetParams: null,
    releasePendingRpc: null,
  };

  try {
    // 1. Connect mock Extension WS client.
    const ticketRes = await app.inject({ method: "POST", url: `${API}/remote-control/ws-ticket` });
    assert.equal(ticketRes.statusCode, 200);
    const { ticket } = ticketRes.json() as { ticket: string };
    extWs = new WebSocket(`${wsBase}${API}/remote-control/ws?ticket=${encodeURIComponent(ticket)}`);
    const extQueue = new MessageQueue(extWs);
    await waitForWsOpen(extWs);
    await extQueue.next((m) => m.type === "server.welcome");

    extWs.send(
      JSON.stringify({
        type: "client.hello",
        requestId: "hello_1",
        clientId,
        clientName: "Ultra Mac",
        endpoints: [
          {
            clientId,
            clientName: "Ultra Mac",
            documentId: "doc_agent",
            documentSequence: 1,
            tab: {
              tabId: "__agent__",
              url: "https://duoflow.local/__agent__",
              host: "duoflow.local",
              title: "Direct Agent",
              active: true,
            },
            conversations: [{ id: convId, title: "1000-turn stress", updatedAt: Date.now() }],
            capabilities: ["agent.direct", "conversations.get"],
          },
        ],
      }),
    );
    const helloAck = await extQueue.next((m) => m.type === "ack" && m.requestId === "hello_1");
    assert.equal(helloAck.ok, true);

    // Respond to RPCs from server (conversations.get & conversations.message.get).
    extWs.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (msg.type !== "rpc.call") return;
      const reqId = String(msg.requestId);
      const method = String(msg.method);
      const params = (msg.params ?? {}) as Record<string, unknown>;
      if (method === "conversations.get") {
        rpcState.getCount += 1;
        rpcState.lastGetParams = params;
        const sendReply = () => {
          extWs?.send(
            JSON.stringify({
              type: "rpc.result",
              requestId: reqId,
              ok: true,
              data: {
                conversation: {
                  id: convId,
                  title: "1000-turn stress",
                  revision: 42,
                  activeStartSeq: 951,
                  createdAt: 1,
                  updatedAt: 2,
                },
                messages: [
                  {
                    id: "msg_1554",
                    index: 1553,
                    role: "assistant",
                    content: "Summary preview...",
                    contentTruncated: true,
                    contentLength: 18_000,
                    summaryMeta: { hasToolCalls: true, toolCallCount: 4, hasReasoning: true },
                    createdAt: 2,
                    updatedAt: 2,
                  },
                ],
                totalMessages: 1554,
                startIndex: 1553,
                endIndex: 1554,
                nextBeforeIndex: 1553,
                nextAfterIndex: null,
                hasMore: true,
                hasNewer: false,
                truncated: false,
                mode: params.mode ?? "full",
                filter: params.filter ?? "all",
              },
            }),
          );
        };
        if (rpcState.getCount === 1) {
          // Hold first RPC briefly so concurrent HTTP requests prove Singleflight coalescing!
          rpcState.releasePendingRpc = sendReply;
        } else {
          sendReply();
        }
        return;
      }
      if (method === "conversations.message.get") {
        rpcState.msgGetCount += 1;
        extWs?.send(
          JSON.stringify({
            type: "rpc.result",
            requestId: reqId,
            ok: true,
            data: {
              conversation: { id: convId, title: "1000-turn stress", createdAt: 1, updatedAt: 2 },
              index: 1553,
              message: {
                id: String(params.messageId),
                index: 1553,
                role: "assistant",
                content: "Full expanded text body",
                reasoning: "Detailed thinking",
                createdAt: 2,
                updatedAt: 2,
              },
              toolResults: [],
              truncated: false,
            },
          }),
        );
      }
    });

    // 2. Test Singleflight HTTP coalescing + ?fresh=1 bypass + single message detail route.
    const url = `${API}/remote-control/clients/${encodeURIComponent(clientId)}/conversations/${encodeURIComponent(convId)}?limit=40&mode=summary&afterIndex=1500`;
    const p1 = app.inject({ method: "GET", url });
    const p2 = app.inject({ method: "GET", url });
    // Wait a tick for RPC to hit mock extension, then release.
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(rpcState.getCount, 1);
    assert.equal(rpcState.lastGetParams?.mode, "summary");
    assert.equal(rpcState.lastGetParams?.afterIndex, 1500);
    rpcState.releasePendingRpc?.();
    const [res1, res2] = await Promise.all([p1, p2]);
    assert.equal(res1.statusCode, 200);
    assert.equal(res2.statusCode, 200);
    assert.equal(rpcState.getCount, 1);

    // ?fresh=1 bypasses short TTL cache.
    const freshRes = await app.inject({ method: "GET", url: `${url}&fresh=1` });
    assert.equal(freshRes.statusCode, 200);
    assert.equal(rpcState.getCount, 2);

    // Single message detail route.
    const detailRes = await app.inject({
      method: "GET",
      url: `${API}/remote-control/clients/${encodeURIComponent(clientId)}/conversations/${encodeURIComponent(convId)}/messages/msg_1554`,
    });
    assert.equal(detailRes.statusCode, 200);
    assert.equal(rpcState.msgGetCount, 1);
    assert.equal(
      (detailRes.json() as { message?: { content?: string } }).message?.content,
      "Full expanded text body",
    );

    // 3. Connect Admin Console WS and subscribe to conv:<clientId>:<convId>.
    adminWs = new WebSocket(`${wsBase}${API}/console/ws`, { origin: address });
    const adminQueue = new MessageQueue(adminWs);
    await waitForWsOpen(adminWs);
    const welcome = await adminQueue.next((m) => m.type === "console.welcome");
    assert.ok(Array.isArray(welcome.capabilities));
    assert.ok((welcome.capabilities as string[]).includes("conv-live-stream"));
    assert.ok((welcome.capabilities as string[]).includes("task-seq-replay"));

    adminWs.send(JSON.stringify({ type: "subscribe", topics: [convTopic] }));
    // Subscribing to conv:* MUST turn on telemetry.watch for the extension!
    const watchOn = await extQueue.next((m) => m.type === "telemetry.watch");
    assert.equal(watchOn.enabled, true);

    const snapshotMsg = await adminQueue.next(
      (m) =>
        m.type === "event" &&
        m.topic === convTopic &&
        (m.data as { kind?: string })?.kind === "conv.snapshot",
    );
    assert.equal((snapshotMsg.data as { convId?: string }).convId, convId);

    // 4. Emit native extension telemetry for this conversation -> delivered on convTopic!
    extWs.send(
      JSON.stringify({
        type: "telemetry.events",
        events: [
          {
            runId: "run_native_1",
            conversationId: convId,
            eventType: "run.start",
            seq: 1,
            ts: Date.now(),
            data: { title: "Local run", model: "gemini-3", prompt: "Inspect page" },
          },
        ],
      }),
    );
    const nativeEv = await adminQueue.next(
      (m) =>
        m.type === "event" &&
        m.topic === convTopic &&
        (m.data as { kind?: string })?.kind === "live_run.updated",
    );
    assert.equal((nativeEv.data as { run?: { runId?: string } }).run?.runId, "run_native_1");

    // 5. Unsubscribing from conv:* turns telemetry.watch back off!
    adminWs.send(JSON.stringify({ type: "unsubscribe", topics: [convTopic] }));
    const watchOff = await extQueue.next((m) => m.type === "telemetry.watch");
    assert.equal(watchOff.enabled, false);
  } finally {
    adminWs?.close();
    extWs?.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("ConsoleWsGateway: init barrier prevents pending-delta race (P1-01), resync recovers missed seq (P1-02), and conv.snapshot picks running primary task over queued/steer (P1-04)", async () => {
  let remoteListener: ((ev: RemoteStoreEvent) => void) | null = null;
  const clientId = "client_race_1";
  const convId = "conv:race:1";
  const convTopic = makeConvTopic(clientId, convId);

  const runningTask = makeStubTask({
    taskId: "rt_primary_running",
    resolvedClientId: clientId,
    resolvedConvId: convId,
    status: "running",
    updatedAt: 1_000,
  });
  const queuedTask = makeStubTask({
    taskId: "rt_queued_newer",
    resolvedClientId: clientId,
    resolvedConvId: convId,
    status: "queued",
    updatedAt: 5_000,
  });
  const steerTask = makeStubTask({
    taskId: "rt_steer_newest",
    action: "agent.steer",
    resolvedClientId: clientId,
    resolvedConvId: convId,
    status: "running",
    updatedAt: 9_000,
  });

  const fakeRemote = {
    subscribe(fn: (ev: RemoteStoreEvent) => void) {
      remoteListener = fn;
      return () => {
        remoteListener = null;
      };
    },
    async get(taskId: string) {
      if (taskId === runningTask.taskId) return runningTask;
      return null;
    },
    async page() {
      // Return newer queued + steer tasks alongside older running task to verify priority ranking!
      return { tasks: [steerTask, queuedTask, runningTask] };
    },
  } as unknown as RemoteTaskStore;
  const fakeEvals = {
    subscribe() {
      return () => undefined;
    },
  } as unknown as EvalJobStore;

  let clock = 10_000;
  const bus = createConsoleEventBus({
    remote: fakeRemote,
    evalJobs: fakeEvals,
    now: () => clock,
    deltaCoalesceMs: 500,
  });

  const tenant = {
    remote: fakeRemote,
    evalJobs: fakeEvals,
    consoleEvents: bus,
  } as unknown as TenantModules;

  const authConfig = {
    users: [{ username: "default" }],
    multiUser: false,
  };
  const authenticator = createAuthenticator(authConfig);
  const consoleSessions = createConsoleSessionStore(authConfig, { ttlMs: 60_000 });
  const gateway = createConsoleWsGateway({
    apiMount: API,
    authenticator,
    consoleSessions,
    tenantFor: () => tenant,
    log: {
      info() {},
      warn() {},
      error() {},
      debug() {},
      trace() {},
      fatal() {},
      child() {
        return this;
      },
      level: "silent",
      silent() {},
    } as never,
  });

  const server = createServer();
  server.on("upgrade", (req, sock, head) => gateway.handleUpgrade(req, sock, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  let ws: WebSocket | null = null;

  try {
    // Emit leading delta "A" (seq=1) and pending coalesced delta "B" (inside 500ms coalesce window).
    remoteListener!({
      type: "task.delta",
      task: runningTask,
      delta: { kind: "text", text: "A", detail: { messageId: "m1" } },
    });
    clock += 10;
    remoteListener!({
      type: "task.delta",
      task: runningTask,
      delta: { kind: "text", text: "B", detail: { messageId: "m1" } },
    });

    ws = new WebSocket(`ws://127.0.0.1:${port}${API}/console/ws`, { origin });
    const received: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      received.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });
    const q = new MessageQueue(ws);
    await waitForWsOpen(ws);
    await q.next((m) => m.type === "console.welcome");

    // Subscribe to both task:* and conv:* while "B" is pending in coalescer!
    ws.send(
      JSON.stringify({
        type: "subscribe",
        topics: [`task:${runningTask.taskId}`, convTopic],
      }),
    );

    const taskReplay = await q.next(
      (m) =>
        m.type === "event" &&
        m.topic === `task:${runningTask.taskId}` &&
        (m.data as { kind?: string })?.kind === "stream.replay",
    );
    const convSnap = await q.next(
      (m) =>
        m.type === "event" &&
        m.topic === convTopic &&
        (m.data as { kind?: string })?.kind === "conv.snapshot",
    );

    // P1-01: No live delta frame may precede stream.replay or conv.snapshot, and snapshot contains full "AB"!
    const taskFrames = received.filter(
      (m) => m.type === "event" && m.topic === `task:${runningTask.taskId}`,
    );
    const taskKinds = taskFrames.map((m) => (m.data as { kind?: string }).kind);
    assert.deepEqual(taskKinds, ["task", "stream.replay"]);
    assert.equal((taskReplay.data as { mode?: string }).mode, "snapshot");
    assert.equal((taskReplay.data as { lastSeq?: number }).lastSeq, 2);
    assert.equal(
      (taskReplay.data as { snapshot?: { textTail?: string } }).snapshot?.textTail,
      "AB",
    );

    const convFrames = received.filter((m) => m.type === "event" && m.topic === convTopic);
    assert.equal((convFrames[0]?.data as { kind?: string })?.kind, "conv.snapshot");

    // P1-04: conv.snapshot MUST pick the running primary task, NOT queued or agent.steer!
    const snapData = convSnap.data as {
      activeTask?: { taskId?: string };
      taskStreamReplay?: { mode?: string; lastSeq?: number; snapshot?: { textTail?: string } };
    };
    assert.equal(snapData.activeTask?.taskId, runningTask.taskId);
    assert.equal(snapData.taskStreamReplay?.mode, "snapshot");
    assert.equal(snapData.taskStreamReplay?.snapshot?.textTail, "AB");

    // Emit live delta "C" (seq=3) and verify resync from afterSeq=1 returns seq 2 ("B") and seq 3 ("C").
    clock += 600;
    remoteListener!({
      type: "task.delta",
      task: runningTask,
      delta: { kind: "text", text: "C", detail: { messageId: "m1" } },
    });
    const liveC = await q.next(
      (m) =>
        m.type === "event" &&
        m.topic === `task:${runningTask.taskId}` &&
        (m.data as { kind?: string; seq?: number })?.kind === "delta" &&
        (m.data as { seq?: number })?.seq === 3,
    );
    assert.equal((liveC.data as { delta?: { text?: string } }).delta?.text, "C");

    // P1-02: Explicit resync recovers missed deltas without re-subscribing.
    ws.send(
      JSON.stringify({
        type: "resync",
        topic: `task:${runningTask.taskId}`,
        taskId: runningTask.taskId,
        afterSeq: 1,
      }),
    );
    const resyncReplay = await q.next(
      (m) =>
        m.type === "event" &&
        m.topic === `task:${runningTask.taskId}` &&
        (m.data as { kind?: string; mode?: string })?.kind === "stream.replay" &&
        (m.data as { mode?: string })?.mode === "replay",
    );
    const events = (
      resyncReplay.data as { events?: Array<{ seq?: number; delta?: { text?: string } }> }
    ).events;
    assert.equal(events?.length, 2);
    assert.equal(events?.[0]?.seq, 2);
    assert.equal(events?.[0]?.delta?.text, "B");
    assert.equal(events?.[1]?.seq, 3);
    assert.equal(events?.[1]?.delta?.text, "C");

    // P1-02: forceSnapshot returns full authoritative snapshot "ABC".
    ws.send(
      JSON.stringify({
        type: "resync",
        topic: `task:${runningTask.taskId}`,
        taskId: runningTask.taskId,
        forceSnapshot: true,
      }),
    );
    const forcedSnap = await q.next(
      (m) =>
        m.type === "event" &&
        m.topic === `task:${runningTask.taskId}` &&
        (m.data as { kind?: string; mode?: string; lastSeq?: number })?.kind === "stream.replay" &&
        (m.data as { mode?: string })?.mode === "snapshot" &&
        (m.data as { lastSeq?: number })?.lastSeq === 3,
    );
    assert.equal(
      (forcedSnap.data as { snapshot?: { textTail?: string } }).snapshot?.textTail,
      "ABC",
    );
  } finally {
    ws?.close();
    gateway.shutdown();
    bus.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Round 2 invariants: P1-A conv:* snapshot ignores stale cross-task cursor, P1-F subscribe generation barrier, P2 eviction monotonic seq & resync topic guard", async () => {
  let remoteListener: ((ev: RemoteStoreEvent) => void) | null = null;
  const clientId = "client_r2";
  const convId = "conv:r2:1";
  const convTopic = makeConvTopic(clientId, convId);
  const taskB = makeStubTask({
    taskId: "rt_task_B",
    resolvedClientId: clientId,
    resolvedConvId: convId,
    status: "running",
    updatedAt: 2_000,
  });
  const otherConvTask = makeStubTask({
    taskId: "rt_other_conv",
    resolvedClientId: clientId,
    resolvedConvId: "conv:r2:other",
    status: "running",
    updatedAt: 3_000,
  });

  const pendingGets: Array<(task: PublicRemoteTask | null) => void> = [];
  const fakeRemote = {
    subscribe(fn: (ev: RemoteStoreEvent) => void) {
      remoteListener = fn;
      return () => {
        remoteListener = null;
      };
    },
    get(taskId: string) {
      if (taskId === "rt_slow_resub") {
        return new Promise<PublicRemoteTask | null>((resolve) => {
          pendingGets.push(resolve);
        });
      }
      if (taskId === taskB.taskId) return Promise.resolve(taskB);
      if (taskId === otherConvTask.taskId) return Promise.resolve(otherConvTask);
      return Promise.resolve(null);
    },
    async page() {
      return { tasks: [taskB] };
    },
  } as unknown as RemoteTaskStore;
  const fakeEvals = {
    subscribe() {
      return () => undefined;
    },
  } as unknown as EvalJobStore;

  let clock = 20_000;
  const bus = createConsoleEventBus({
    remote: fakeRemote,
    evalJobs: fakeEvals,
    now: () => clock,
    deltaCoalesceMs: 10,
  });
  const emittedSeqs: Array<{ taskId: string; seq: number }> = [];
  bus.subscribe((ev) => {
    if (ev.type === "task.event" && ev.kind === "delta" && typeof ev.seq === "number") {
      emittedSeqs.push({ taskId: ev.taskId, seq: ev.seq });
    }
  });

  // P2: Evict active buffer for task_0 by emitting 70 other active tasks, then emit again on task_0 -> seq MUST NOT reset to 1!
  const task0 = makeStubTask({ taskId: "rt_evict_0", status: "running" });
  remoteListener!({
    type: "task.delta",
    task: task0,
    delta: { kind: "text", text: "first" },
  });
  clock += 50;
  remoteListener!({
    type: "task.delta",
    task: task0,
    delta: { kind: "text", text: "second" },
  });
  for (let i = 1; i <= 70; i += 1) {
    clock += 50;
    remoteListener!({
      type: "task.delta",
      task: makeStubTask({ taskId: `rt_evict_${i}`, status: "running" }),
      delta: { kind: "text", text: `x${i}` },
    });
  }
  clock += 50;
  remoteListener!({
    type: "task.delta",
    task: task0,
    delta: { kind: "text", text: "third-after-eviction" },
  });
  const task0Seqs = emittedSeqs.filter((e) => e.taskId === "rt_evict_0").map((e) => e.seq);
  assert.deepEqual(task0Seqs, [1, 2, 3], "活跃流缓冲淘汰后序号必须保持单调递增，不得回退到 1");

  // Emit 2 frames on taskB and 1 frame on otherConvTask.
  clock += 50;
  remoteListener!({
    type: "task.delta",
    task: taskB,
    delta: { kind: "text", text: "B1" },
  });
  clock += 50;
  remoteListener!({
    type: "task.delta",
    task: taskB,
    delta: { kind: "text", text: "B2" },
  });
  clock += 50;
  remoteListener!({
    type: "task.delta",
    task: otherConvTask,
    delta: { kind: "text", text: "SECRET_OTHER_CONV" },
  });

  const tenant = {
    remote: fakeRemote,
    evalJobs: fakeEvals,
    consoleEvents: bus,
  } as unknown as TenantModules;
  const authConfig = { users: [{ username: "default" }], multiUser: false };
  const gateway = createConsoleWsGateway({
    apiMount: API,
    authenticator: createAuthenticator(authConfig),
    consoleSessions: createConsoleSessionStore(authConfig, { ttlMs: 60_000 }),
    tenantFor: () => tenant,
    log: {
      info() {},
      warn() {},
      error() {},
      debug() {},
      trace() {},
      fatal() {},
      child() {
        return this;
      },
      level: "silent",
      silent() {},
    } as never,
  });

  const server = createServer();
  server.on("upgrade", (req, sock, head) => gateway.handleUpgrade(req, sock, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  let ws: WebSocket | null = null;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${port}${API}/console/ws`, {
      origin: `http://127.0.0.1:${port}`,
    });
    const received: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => {
      received.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });
    const q = new MessageQueue(ws);
    await waitForWsOpen(ws);
    await q.next((m) => m.type === "console.welcome");

    // P1-A: Even if a stale cursor=7 from an older task is sent on conv:*, server MUST return full snapshot "B1B2"!
    ws.send(
      JSON.stringify({
        type: "subscribe",
        topics: [convTopic, "clients"],
        cursors: { [convTopic]: 7 },
      }),
    );
    const snap = await q.next(
      (m) =>
        m.type === "event" &&
        m.topic === convTopic &&
        (m.data as { kind?: string })?.kind === "conv.snapshot",
    );
    const replay = (
      snap.data as {
        taskStreamReplay?: { mode?: string; lastSeq?: number; snapshot?: { textTail?: string } };
      }
    ).taskStreamReplay;
    assert.equal(replay?.mode, "snapshot");
    assert.equal(replay?.lastSeq, 2);
    assert.equal(replay?.snapshot?.textTail, "B1B2");

    // P2: resync on non-task/conv topic ("clients") OR conv:* with another conv's taskId MUST NOT leak replay!
    const countBeforeForbidden = received.length;
    ws.send(JSON.stringify({ type: "resync", topic: "clients", taskId: otherConvTask.taskId }));
    ws.send(JSON.stringify({ type: "resync", topic: convTopic, taskId: otherConvTask.taskId }));
    await new Promise((r) => setTimeout(r, 40));
    const leaked = received
      .slice(countBeforeForbidden)
      .filter((m) => (m.data as { kind?: string })?.kind === "stream.replay");
    assert.equal(leaked.length, 0, "非法主题或跨会话 taskId 的 resync 必须被拒绝");

    // P1-F: Rapid subscribe -> unsubscribe -> subscribe on task:rt_slow_resub isolates generation tokens!
    ws.send(JSON.stringify({ type: "subscribe", topics: ["task:rt_slow_resub"] }));
    await q.next((m) => m.type === "subscribed");
    ws.send(JSON.stringify({ type: "unsubscribe", topics: ["task:rt_slow_resub"] }));
    ws.send(JSON.stringify({ type: "subscribe", topics: ["task:rt_slow_resub"] }));
    await q.next((m) => m.type === "subscribed");
    assert.equal(pendingGets.length, 2);
    // Resolve STALE first subscribe with result="STALE_GEN1", then FRESH second subscribe with result="FRESH_GEN2".
    pendingGets[0]!(makeStubTask({ taskId: "rt_slow_resub", result: "STALE_GEN1" }));
    pendingGets[1]!(makeStubTask({ taskId: "rt_slow_resub", result: "FRESH_GEN2" }));
    const taskEv = await q.next(
      (m) =>
        m.type === "event" &&
        m.topic === "task:rt_slow_resub" &&
        (m.data as { kind?: string })?.kind === "task",
    );
    await new Promise((r) => setTimeout(r, 30));
    const allSlowTaskEvs = received.filter(
      (m) =>
        m.type === "event" &&
        m.topic === "task:rt_slow_resub" &&
        (m.data as { kind?: string })?.kind === "task",
    );
    assert.equal(allSlowTaskEvs.length, 1, "旧订阅代次的异步快照必须被丢弃");
    assert.equal((taskEv.data as { task?: { result?: string } }).task?.result, "FRESH_GEN2");
  } finally {
    ws?.close();
    gateway.shutdown();
    bus.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
