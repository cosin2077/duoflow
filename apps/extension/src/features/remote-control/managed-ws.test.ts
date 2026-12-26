import { describe, expect, it, vi } from "vitest";
import { ManagedWebSocket, type WebSocketLike } from "./managed-ws";

class FakeWebSocket implements WebSocketLike {
  readyState = 0;
  readonly sent: Array<Record<string, unknown>> = [];
  closedWith: { code?: number | undefined; reason?: string | undefined } | undefined;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", { code, reason });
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

describe("ManagedWebSocket", () => {
  it("detects half-open connections via pong deadline, fails pending requests, and reconnects", async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeWebSocket[] = [];
      const openEvents: boolean[] = [];

      const managed = new ManagedWebSocket({
        resolveUrl: async () => ({ ok: true, url: "wss://example.test/ws" }),
        createWebSocket: () => {
          const ws = new FakeWebSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
        heartbeatMs: 5_000,
        pongTimeoutMs: 2_000,
        random: () => 0.5, // jitterFactor = 1.0
        onOpen: ({ isReconnect }) => {
          openEvents.push(isReconnect);
        },
        onMessage: () => undefined,
      });

      expect(await managed.ensureConnected()).toBe(true);
      expect(openEvents).toEqual([false]);

      const inflight = managed.sendRequest({ type: "test.req" });
      const inflightRejection = expect(inflight).rejects.toThrow("WebSocket closed");

      // Advance to first heartbeat -> sends ping
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sockets[0]?.sent.some((m) => m.type === "ping")).toBe(true);

      // No pong arrives within 2s -> force-closes socket (4001) and schedules reconnect
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sockets[0]?.closedWith?.code).toBe(4001);
      await inflightRejection;

      // Advance 1s backoff -> reconnects and fires onOpen({ isReconnect: true })
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sockets.length).toBe(2);
      expect(openEvents).toEqual([false, true]);
      expect(managed.isOpen()).toBe(true);

      managed.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops retrying on fatal auth failure and notifies onFatalError", async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const fatalReasons: string[] = [];

      const managed = new ManagedWebSocket({
        resolveUrl: async () => {
          attempts += 1;
          return { ok: false, fatal: true, reason: "HTTP 401" };
        },
        onMessage: () => undefined,
        onFatalError: (reason) => fatalReasons.push(reason),
      });

      expect(await managed.ensureConnected()).toBe(false);
      expect(managed.currentState).toBe("stopped");
      expect(fatalReasons).toEqual(["HTTP 401"]);

      managed.scheduleReconnect();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(attempts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not auto-reconnect when replaced by a newer connection (close code 4000)", async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeWebSocket[] = [];
      const managed = new ManagedWebSocket({
        resolveUrl: async () => ({ ok: true, url: "wss://example.test/ws" }),
        createWebSocket: () => {
          const ws = new FakeWebSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
        onMessage: () => undefined,
      });

      expect(await managed.ensureConnected()).toBe(true);
      sockets[0]?.close(4000, "Replaced by newer connection");
      expect(managed.currentState).toBe("stopped");

      await vi.advanceTimersByTimeAsync(30_000);
      expect(sockets.length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves exponential backoff, reports errors, and uses close code 4002 when onOpen fails", async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeWebSocket[] = [];
      const errors: string[] = [];
      let resolveCalls = 0;

      const managed = new ManagedWebSocket({
        resolveUrl: async () => {
          resolveCalls += 1;
          return { ok: true, url: `wss://example.test/ws?n=${resolveCalls}` };
        },
        createWebSocket: () => {
          const ws = new FakeWebSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
        random: () => 0.5, // jitterFactor = 1.0
        onOpen: async () => {
          throw new Error("No tab with id: 42");
        },
        onConnectError: (error) => {
          errors.push(error instanceof Error ? error.message : String(error));
        },
        onMessage: () => undefined,
      });

      expect(await managed.ensureConnected()).toBe(false);
      expect(resolveCalls).toBe(1);
      expect(sockets[0]?.closedWith?.code).toBe(4002);
      expect(errors).toEqual(["No tab with id: 42"]);

      managed.scheduleReconnect();

      // 1st retry after 1s -> fails -> next delay must be 2s (NOT reset to 1s!)
      await vi.advanceTimersByTimeAsync(1_000);
      expect(resolveCalls).toBe(2);
      expect(sockets[1]?.closedWith?.code).toBe(4002);

      // After 1.5s, 2nd retry must NOT have fired yet
      await vi.advanceTimersByTimeAsync(1_500);
      expect(resolveCalls).toBe(2);

      // At 2s total, 2nd retry fires -> next delay must be 4s
      await vi.advanceTimersByTimeAsync(500);
      expect(resolveCalls).toBe(3);

      await vi.advanceTimersByTimeAsync(3_500);
      expect(resolveCalls).toBe(3);

      await vi.advanceTimersByTimeAsync(500);
      expect(resolveCalls).toBe(4);
      expect(errors).toHaveLength(4);

      managed.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps escalating backoff on rapid post-open disconnects and resets only after stable duration", async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeWebSocket[] = [];
      let attempts = 0;

      const managed = new ManagedWebSocket({
        resolveUrl: async () => {
          attempts += 1;
          return { ok: true, url: "wss://example.test/ws" };
        },
        createWebSocket: () => {
          const ws = new FakeWebSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
        random: () => 0.5, // jitterFactor = 1.0
        stableConnectionMs: 10_000,
        heartbeatMs: 30_000,
        onMessage: () => undefined,
      });

      expect(await managed.ensureConnected()).toBe(true);
      expect(attempts).toBe(1);

      // Drops after 500ms (< 10s stable threshold) -> backoff 1s
      await vi.advanceTimersByTimeAsync(500);
      sockets[0]?.close(1006, "Abnormal closure");

      await vi.advanceTimersByTimeAsync(1_000);
      expect(attempts).toBe(2);

      // Drops again after 500ms (< 10s) -> backoff escalates to 2s
      await vi.advanceTimersByTimeAsync(500);
      sockets[1]?.close(1006, "Abnormal closure");

      await vi.advanceTimersByTimeAsync(1_500);
      expect(attempts).toBe(2);
      await vi.advanceTimersByTimeAsync(500);
      expect(attempts).toBe(3);

      // Stays open for >= 10s -> backoff resets to 0, so next disconnect retries in 1s
      await vi.advanceTimersByTimeAsync(10_000);
      sockets[2]?.close(1006, "Later drop");

      await vi.advanceTimersByTimeAsync(1_000);
      expect(attempts).toBe(4);

      managed.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails fast when socket closes during initial connect handshake without firing error", async () => {
    vi.useFakeTimers();
    try {
      const errors: string[] = [];
      const managed = new ManagedWebSocket({
        resolveUrl: async () => ({ ok: true, url: "wss://example.test/ws" }),
        createWebSocket: () => {
          const ws = new FakeWebSocket();
          queueMicrotask(() => ws.close(1006, "Proxy rejected"));
          return ws;
        },
        requestTimeoutMs: 8_000,
        onConnectError: (error) => {
          errors.push(error instanceof Error ? error.message : String(error));
        },
        onMessage: () => undefined,
      });

      const connected = await managed.ensureConnected();
      expect(connected).toBe(false);
      expect(errors[0]).toContain("WebSocket closed during connect (1006: Proxy rejected)");
      managed.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
