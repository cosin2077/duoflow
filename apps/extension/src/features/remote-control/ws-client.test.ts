import type { RemoteEndpoint, RemotePublicTask, ServerSettings } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { RemoteControlWsClient, type WebSocketLike } from "./ws-client";

class MockWebSocket implements WebSocketLike {
  readyState = 0;
  readonly sent: Array<Record<string, unknown>> = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = 3;
    this.emit("close", {});
  }

  addEventListener(
    type: "open" | "close" | "error" | "message",
    listener: (event: unknown) => void,
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: "open" | "close" | "error" | "message",
    listener: (event: unknown) => void,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  emitMessage(payload: unknown): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function makeEndpoint(tabId = "101"): RemoteEndpoint {
  return {
    clientId: "ext:client-1",
    clientName: "Chrome Ext",
    documentId: "doc-1",
    documentSequence: 1,
    tab: {
      tabId,
      host: "example.test",
      url: "https://example.test/home",
      title: "Home",
      state: "idle",
      activeConvId: "",
      recentConversations: [],
    },
  };
}

function makeTask(taskId = "rt_1"): RemotePublicTask {
  const now = Date.now();
  return {
    taskId,
    idempotencyKey: "",
    action: "agent.run",
    target: {
      clientId: "ext:client-1",
      tabId: "101",
      host: "example.test",
      conversation: { mode: "last", id: "" },
    },
    input: { text: "总结页面", url: "" },
    resolvedClientId: "",
    resolvedTabId: "",
    resolvedConvId: "",
    status: "claimed",
    blockedReason: "",
    claim: {
      clientId: "ext:client-1",
      tabId: "101",
      documentId: "doc-1",
      claimedAt: now,
      expiresAt: now + 30_000,
    },
    execution: null,
    opening: null,
    result: "",
    error: "",
    createdAt: now,
    updatedAt: now,
    expiresAt: now + 60_000,
    finishedAt: null,
  };
}

const SETTINGS: ServerSettings = {
  url: "https://server.example.test",
  authMode: "token",
  token: "secret-token",
  username: "",
  password: "",
};

describe("RemoteControlWsClient", () => {
  it("connects via ws-ticket, sends client.hello, dispatches tasks and reports result", async () => {
    const ws = new MockWebSocket();
    const executed: string[] = [];
    const cancelled: string[] = [];

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/remote-control/ws-ticket")) {
        return new Response(
          JSON.stringify({ ok: true, ticket: "wst_123", expiresAt: Date.now() + 30_000 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const client = new RemoteControlWsClient({
      clientId: "ext:client-1",
      settings: async () => SETTINGS,
      endpoints: async () => [makeEndpoint()],
      persistClaim: async () => undefined,
      prepareTarget: async () => ({ tabId: "101", convId: "conv-1" }),
      openTarget: async () => undefined,
      openingTaskId: () => "",
      clearOpeningTaskId: async () => undefined,
      commitAcceptance: async () => undefined,
      discardPrepared: async () => undefined,
      allocateSequence: async (_taskId, observed) => observed + 1,
      execute: async (task, signal) => {
        executed.push(task.taskId);
        expect(signal.aborted).toBe(false);
      },
      cancel: (taskId) => {
        cancelled.push(taskId);
      },
      fetch: fetchMock as unknown as typeof fetch,
      createWebSocket: (url) => {
        expect(url).toBe("wss://server.example.test/api/remote-control/ws?ticket=wst_123");
        queueMicrotask(() => ws.open());
        return ws;
      },
    });

    const startPromise = client.start();
    await vi.waitFor(() => {
      expect(ws.sent.some((m) => m.type === "client.hello")).toBe(true);
    });
    const hello = ws.sent.find((m) => m.type === "client.hello");
    ws.emitMessage({
      type: "ack",
      requestId: hello?.requestId,
      ok: true,
      data: { clientId: "ext:client-1", count: 1 },
    });
    await startPromise;

    const task = makeTask();
    ws.emitMessage({ type: "task.dispatch", task, claimToken: "claim-1" });

    await vi.waitFor(() => {
      expect(ws.sent.some((m) => m.type === "task.accept")).toBe(true);
    });
    const acceptMsg = ws.sent.find((m) => m.type === "task.accept");
    ws.emitMessage({
      type: "ack",
      requestId: acceptMsg?.requestId,
      ok: true,
      data: {
        executionToken: "exec-1",
        executionId: "execution-1",
        task: {
          ...task,
          status: "dispatched",
          claim: null,
          resolvedClientId: "ext:client-1",
          resolvedTabId: "101",
          resolvedConvId: "conv-1",
          execution: {
            id: "execution-1",
            phase: "accepted",
            clientId: "ext:client-1",
            tabId: "101",
            convId: "conv-1",
            acceptedAt: Date.now(),
            lastEventAt: Date.now(),
            lastSequence: 0,
            lastEventHash: "",
          },
        },
      },
    });

    await vi.waitFor(() => {
      expect(executed).toEqual(["rt_1"]);
    });

    await vi.waitFor(() => {
      expect(ws.sent.some((m) => m.type === "task.event" && m.eventType === "running")).toBe(true);
    });
    const runningMsg = ws.sent.find((m) => m.type === "task.event" && m.eventType === "running");
    ws.emitMessage({ type: "ack", requestId: runningMsg?.requestId, ok: true });

    const reportPromise = client.report("rt_1", "exec-1", "completed", { result: "已完成总结" });
    await vi.waitFor(() => {
      expect(ws.sent.some((m) => m.type === "task.event" && m.eventType === "completed")).toBe(
        true,
      );
    });
    const eventMsg = ws.sent.find((m) => m.type === "task.event" && m.eventType === "completed");
    ws.emitMessage({ type: "ack", requestId: eventMsg?.requestId, ok: true });
    const seq = await reportPromise;
    expect(seq).toBe(2);
    expect(eventMsg?.result).toBe("已完成总结");

    ws.emitMessage({
      type: "task.cancel",
      taskId: "rt_1",
      executionToken: "exec-1",
      tabId: "101",
    });
    expect(cancelled).toEqual(["rt_1"]);

    client.stop();
  });

  it("falls back to HTTP pull when ws-ticket is unsupported", async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calledUrls.push(url);
      if (url.endsWith("/remote-control/ws-ticket")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.endsWith("/remote-control/pull")) {
        return new Response(
          JSON.stringify({ ok: true, task: null, claimToken: "", cancelCommands: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const client = new RemoteControlWsClient({
      clientId: "ext:client-1",
      settings: async () => SETTINGS,
      endpoints: async () => [makeEndpoint()],
      persistClaim: async () => undefined,
      prepareTarget: async () => ({ tabId: "101", convId: "conv-1" }),
      openTarget: async () => undefined,
      openingTaskId: () => "",
      clearOpeningTaskId: async () => undefined,
      commitAcceptance: async () => undefined,
      discardPrepared: async () => undefined,
      allocateSequence: async () => 1,
      execute: async () => undefined,
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.start();
    expect(calledUrls.some((u) => u.endsWith("/remote-control/ws-ticket"))).toBe(true);
    expect(calledUrls.some((u) => u.endsWith("/remote-control/pull"))).toBe(true);
    client.stop();
  });

  it("keeps scheduling exponential backoff reconnects when a reconnect attempt fails", async () => {
    vi.useFakeTimers();
    try {
      let ticketAttempts = 0;
      const fetchMock = vi.fn(async (url: string) => {
        if (url.endsWith("/remote-control/ws-ticket")) {
          ticketAttempts += 1;
          return new Response("Service Unavailable", { status: 503 });
        }
        if (url.endsWith("/remote-control/pull")) {
          return new Response(
            JSON.stringify({ ok: true, task: null, claimToken: "", cancelCommands: [] }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const client = new RemoteControlWsClient({
        clientId: "ext:client-1",
        settings: async () => SETTINGS,
        endpoints: async () => [makeEndpoint()],
        random: () => 0.5,
        persistClaim: async () => undefined,
        prepareTarget: async () => ({ tabId: "101", convId: "conv-1" }),
        openTarget: async () => undefined,
        openingTaskId: () => "",
        clearOpeningTaskId: async () => undefined,
        commitAcceptance: async () => undefined,
        discardPrepared: async () => undefined,
        allocateSequence: async () => 1,
        execute: async () => undefined,
        fetch: fetchMock as unknown as typeof fetch,
      });

      await client.start();
      expect(ticketAttempts).toBe(1);

      // 1st retry after 1s
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ticketAttempts).toBe(2);

      // 2nd retry after 2s (proves scheduleReconnect re-arms after failure)
      await vi.advanceTimersByTimeAsync(2_000);
      expect(ticketAttempts).toBe(3);

      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores task.dispatch when claimed tabId is no longer open instead of falling back to another tab", async () => {
    const ws = new MockWebSocket();
    const prepareTarget = vi.fn(async () => ({ tabId: "202", convId: "conv-1" }));
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/remote-control/ws-ticket")) {
        return new Response(
          JSON.stringify({ ok: true, ticket: "wst_456", expiresAt: Date.now() + 30_000 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const order: string[] = [];
    const client = new RemoteControlWsClient({
      clientId: "ext:client-1",
      settings: async () => SETTINGS,
      endpoints: async () => [makeEndpoint("202")],
      persistClaim: async () => undefined,
      prepareTarget,
      openTarget: async () => undefined,
      openingTaskId: () => "",
      clearOpeningTaskId: async () => undefined,
      commitAcceptance: async () => undefined,
      discardPrepared: async () => undefined,
      allocateSequence: async () => 1,
      execute: async () => undefined,
      fetch: fetchMock as unknown as typeof fetch,
      createWebSocket: () => {
        order.push("ws.connect");
        queueMicrotask(() => ws.open());
        return ws;
      },
    });

    const startPromise = client.start(async () => {
      order.push("beforePull");
    });
    await vi.waitFor(() => {
      expect(ws.sent.some((m) => m.type === "client.hello")).toBe(true);
    });
    const hello = ws.sent.find((m) => m.type === "client.hello");
    ws.emitMessage({
      type: "ack",
      requestId: hello?.requestId,
      ok: true,
      data: { clientId: "ext:client-1", count: 1 },
    });
    await startPromise;

    // beforePull must execute before WS connect / client.hello
    expect(order).toEqual(["beforePull", "ws.connect"]);

    // Dispatch task claimed for closed tab 101 while only tab 202 is open
    const task = makeTask("rt_closed_tab");
    ws.emitMessage({ type: "task.dispatch", task, claimToken: "claim-closed" });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(prepareTarget).not.toHaveBeenCalled();
    expect(ws.sent.some((m) => m.type === "task.accept")).toBe(false);
    client.stop();
  });

  it("skips malformed endpoints and caps client.hello to 100 endpoints while preserving __agent__", async () => {
    const ws = new MockWebSocket();
    const connectErrors: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/remote-control/ws-ticket")) {
        return new Response(
          JSON.stringify({ ok: true, ticket: "wst_cap", expiresAt: Date.now() + 30_000 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const malformed = {
      ...makeEndpoint("bad"),
      tab: { ...makeEndpoint("bad").tab, url: "x".repeat(5_000) },
    };
    const manyTabs = Array.from({ length: 105 }, (_, i) => makeEndpoint(String(i + 1)));
    const agentEndpoint: RemoteEndpoint = {
      ...makeEndpoint("__agent__"),
      documentId: "agent:ext:client-1",
      capabilities: ["direct-chat", "a2a-context"],
      tab: {
        tabId: "__agent__",
        host: "",
        url: "",
        title: "Agent",
        state: "idle",
        activeConvId: "",
        recentConversations: [],
      },
    };

    const client = new RemoteControlWsClient({
      clientId: "ext:client-1",
      settings: async () => SETTINGS,
      endpoints: async () => [malformed, ...manyTabs, agentEndpoint],
      persistClaim: async () => undefined,
      prepareTarget: async () => ({ tabId: "1", convId: "conv-1" }),
      openTarget: async () => undefined,
      openingTaskId: () => "",
      clearOpeningTaskId: async () => undefined,
      commitAcceptance: async () => undefined,
      discardPrepared: async () => undefined,
      allocateSequence: async () => 1,
      execute: async () => undefined,
      onConnectError: (error) => {
        connectErrors.push(error instanceof Error ? error.message : String(error));
      },
      fetch: fetchMock as unknown as typeof fetch,
      createWebSocket: () => {
        queueMicrotask(() => ws.open());
        return ws;
      },
    });

    const startPromise = client.start();
    await vi.waitFor(() => {
      expect(ws.sent.some((m) => m.type === "client.hello")).toBe(true);
    });
    const hello = ws.sent.find((m) => m.type === "client.hello") as {
      requestId?: string;
      endpoints?: RemoteEndpoint[];
    };
    ws.emitMessage({
      type: "ack",
      requestId: hello?.requestId,
      ok: true,
      data: { clientId: "ext:client-1", count: hello?.endpoints?.length ?? 0 },
    });
    await startPromise;

    expect(connectErrors.some((msg) => msg.includes("Skipped invalid remote endpoint (bad)"))).toBe(
      true,
    );
    expect(hello.endpoints).toHaveLength(100);
    expect(hello.endpoints?.some((ep) => ep.tab.tabId === "__agent__")).toBe(true);
    expect(hello.endpoints?.some((ep) => ep.tab.tabId === "bad")).toBe(false);
    client.stop();
  });

  it("toggles telemetry watch state on server message and resets on close/stop", async () => {
    const ws = new MockWebSocket();
    const watchStates: boolean[] = [];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, ticket: "wst_telemetry", expiresAt: Date.now() + 30_000 }),
    });

    const client = new RemoteControlWsClient({
      clientId: "ext:client-telemetry",
      settings: async () => SETTINGS,
      endpoints: async () => [makeEndpoint()],
      persistClaim: async () => undefined,
      prepareTarget: async () => ({ tabId: "101", convId: "conv-1" }),
      openTarget: async () => undefined,
      openingTaskId: () => "",
      clearOpeningTaskId: async () => undefined,
      commitAcceptance: async () => undefined,
      discardPrepared: async () => undefined,
      allocateSequence: async () => 1,
      execute: async () => undefined,
      onTelemetryWatchChange: (enabled) => watchStates.push(enabled),
      fetch: fetchMock as unknown as typeof fetch,
      createWebSocket: () => {
        queueMicrotask(() => ws.open());
        return ws;
      },
    });

    const startPromise = client.start();
    await vi.waitFor(() => {
      expect(ws.sent.some((m) => m.type === "client.hello")).toBe(true);
    });
    const hello = ws.sent.find((m) => m.type === "client.hello") as { requestId?: string };
    ws.emitMessage({
      type: "ack",
      requestId: hello?.requestId,
      ok: true,
      data: { clientId: "ext:client-telemetry", count: 1 },
    });
    await startPromise;

    ws.emitMessage({ type: "telemetry.watch", enabled: true });
    expect(watchStates).toEqual([true]);

    const sentOk = client.sendTelemetryEvents([
      {
        runId: "run_t1",
        eventType: "run.start",
        ts: Date.now(),
      },
    ]);
    expect(sentOk).toBe(true);
    expect(ws.sent.some((m) => m.type === "telemetry.events")).toBe(true);

    ws.emitMessage({ type: "telemetry.watch", enabled: false });
    expect(watchStates).toEqual([true, false]);

    ws.emitMessage({ type: "telemetry.watch", enabled: true });
    client.stop();
    expect(watchStates).toEqual([true, false, true, false]);
  });
});
