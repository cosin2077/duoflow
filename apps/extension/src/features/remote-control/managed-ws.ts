export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "close" | "error" | "message",
    listener: (event: unknown) => void,
  ): void;
  removeEventListener(
    type: "open" | "close" | "error" | "message",
    listener: (event: unknown) => void,
  ): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export type ManagedWsState = "idle" | "connecting" | "open" | "stopped";

export type ManagedWsResolveResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly fatal?: boolean; readonly reason?: string };

export interface ManagedWebSocketOptions {
  readonly resolveUrl: (signal: AbortSignal) => Promise<ManagedWsResolveResult>;
  readonly createWebSocket?: WebSocketFactory;
  readonly heartbeatMs?: number;
  readonly pongTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly maxReconnectDelayMs?: number;
  readonly stableConnectionMs?: number;
  readonly random?: () => number;
  readonly onOpen?: (context: { isReconnect: boolean }) => Promise<void> | void;
  readonly onMessage: (raw: string) => void;
  readonly onClose?: (code: number | undefined, reason: string) => void;
  readonly onConnectError?: (error: unknown) => void;
  readonly onFatalError?: (reason: string) => void;
}

const WS_OPEN = 1;
const DEFAULT_HEARTBEAT_MS = 18_000;
const DEFAULT_PONG_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 60_000;
const DEFAULT_STABLE_CONNECTION_MS = 10_000;
const CLOSE_CODE_REPLACED = 4000;
const CLOSE_CODE_HEARTBEAT_TIMEOUT = 4001;
const CLOSE_CODE_HANDSHAKE_FAILED = 4002;

/**
 * Reusable MV3-friendly WebSocket transport with:
 * - explicit 4-state lifecycle + monotonic epoch guard against async races
 * - active ping + pong-deadline dead-connection detection
 * - jittered exponential backoff with fatal-auth / replaced-connection handling
 * - correlated request/ack tracking with timeout & fail-fast disconnect rejection
 */
export class ManagedWebSocket {
  private readonly wsFactory: WebSocketFactory;
  private readonly lifecycle = new AbortController();
  private readonly pendingRequests = new Map<
    string,
    {
      resolve: (data: Record<string, unknown> | undefined) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private state: ManagedWsState = "idle";
  private epoch = 0;
  private socket: WebSocketLike | undefined;
  private connectingPromise: Promise<boolean> | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private stableTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectFailures = 0;
  private heartbeatMs: number;
  private hasConnectedOnce = false;

  constructor(private readonly options: ManagedWebSocketOptions) {
    this.heartbeatMs = Math.max(5_000, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
    this.wsFactory =
      options.createWebSocket ??
      ((url: string) => {
        if (typeof globalThis.WebSocket !== "function") {
          throw new Error("WebSocket is unavailable in this environment");
        }
        return new globalThis.WebSocket(url) as unknown as WebSocketLike;
      });
  }

  get currentState(): ManagedWsState {
    return this.state;
  }

  isOpen(): boolean {
    return this.state === "open" && this.socket?.readyState === WS_OPEN;
  }

  get signal(): AbortSignal {
    return this.lifecycle.signal;
  }

  async ensureConnected(): Promise<boolean> {
    if (this.state === "stopped" || this.lifecycle.signal.aborted) return false;
    if (this.isOpen()) return true;
    if (this.connectingPromise) return this.connectingPromise;
    const hadScheduledReconnect = this.reconnectTimer !== undefined;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const attemptEpoch = ++this.epoch;
    this.state = "connecting";
    this.connectingPromise = this.connect(attemptEpoch)
      .then((connected) => {
        if (
          !connected &&
          hadScheduledReconnect &&
          this.epoch === attemptEpoch &&
          this.state !== "stopped" &&
          !this.lifecycle.signal.aborted
        ) {
          this.scheduleReconnect();
        }
        return connected;
      })
      .finally(() => {
        if (this.epoch === attemptEpoch) {
          this.connectingPromise = undefined;
        }
      });
    return this.connectingPromise;
  }

  stop(reason = "Client stopped"): void {
    if (this.state === "stopped") return;
    this.state = "stopped";
    this.epoch += 1;
    this.lifecycle.abort(new DOMException(reason, "AbortError"));
    this.clearTimers();
    this.rejectAllPending(new Error(reason));
    const ws = this.socket;
    this.socket = undefined;
    if (ws) {
      try {
        ws.close(1000, reason);
      } catch {
        // Ignore teardown close errors.
      }
    }
  }

  setHeartbeatInterval(intervalMs: number): void {
    const clamped = Math.max(5_000, Math.min(25_000, Math.floor(intervalMs)));
    if (clamped === this.heartbeatMs && this.heartbeatTimer !== undefined) return;
    this.heartbeatMs = clamped;
    if (this.isOpen()) {
      this.startHeartbeat();
    }
  }

  sendRaw(payload: Record<string, unknown>): boolean {
    if (!this.isOpen() || !this.socket) return false;
    try {
      this.socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  sendPing(): boolean {
    if (!this.isOpen() || !this.socket) return false;
    try {
      this.socket.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      this.armPongDeadline();
      return true;
    } catch {
      return false;
    }
  }

  markAlive(): void {
    if (this.pongTimer !== undefined) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
  }

  sendRequest(payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    const ws = this.socket;
    if (!ws || !this.isOpen()) {
      return Promise.reject(new Error("WebSocket is not connected"));
    }
    const requestId = `wsr_${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error("WebSocket request timeout"));
      }, this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
      this.pendingRequests.set(requestId, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ ...payload, requestId }));
      } catch (error) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(error instanceof Error ? error : new Error("WebSocket send failed"));
      }
    });
  }

  resolveRequest(
    requestId: string,
    ok: boolean,
    data?: Record<string, unknown>,
    errorMessage?: string,
  ): boolean {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) return false;
    this.pendingRequests.delete(requestId);
    clearTimeout(pending.timer);
    if (ok) pending.resolve(data);
    else pending.reject(new Error(errorMessage ?? "Remote WS error"));
    return true;
  }

  scheduleReconnect(): void {
    if (
      this.state === "stopped" ||
      this.lifecycle.signal.aborted ||
      this.reconnectTimer !== undefined
    ) {
      return;
    }
    this.reconnectFailures += 1;
    const maxDelay = this.options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
    const baseDelay = Math.min(maxDelay, 1_000 * 2 ** Math.min(6, this.reconnectFailures - 1));
    const rand = this.options.random ? this.options.random() : Math.random();
    const jitterFactor = 0.75 + Math.max(0, Math.min(1, rand)) * 0.5;
    const delayMs = Math.min(maxDelay, Math.max(250, Math.round(baseDelay * jitterFactor)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.ensureConnected().then((connected) => {
        if (!connected && this.state !== "stopped" && !this.lifecycle.signal.aborted) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);
  }

  private async connect(attemptEpoch: number): Promise<boolean> {
    let ws: WebSocketLike | undefined;
    try {
      const resolved = await this.options.resolveUrl(this.lifecycle.signal);
      if (this.epoch !== attemptEpoch || this.state === "stopped") return false;
      if (!resolved.ok) {
        if (resolved.fatal) {
          this.state = "stopped";
          this.clearTimers();
          this.options.onFatalError?.(resolved.reason ?? "Fatal connection error");
          return false;
        }
        this.state = "idle";
        if (resolved.reason) {
          this.options.onConnectError?.(new Error(resolved.reason));
        }
        return false;
      }

      ws = this.wsFactory(resolved.url);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error("WebSocket connect timeout"));
        }, this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
        const onOpen = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("WebSocket connect failed"));
        };
        const onClose = (event: unknown) => {
          cleanup();
          const closeEvent = event as { code?: unknown; reason?: unknown } | undefined;
          const code = typeof closeEvent?.code === "number" ? closeEvent.code : undefined;
          const reason = typeof closeEvent?.reason === "string" ? closeEvent.reason : "";
          reject(
            new Error(
              `WebSocket closed during connect (${code ?? "unknown"}${reason ? `: ${reason}` : ""})`,
            ),
          );
        };
        const cleanup = () => {
          clearTimeout(timer);
          ws?.removeEventListener("open", onOpen);
          ws?.removeEventListener("error", onError);
          ws?.removeEventListener("close", onClose);
        };
        ws?.addEventListener("open", onOpen);
        ws?.addEventListener("error", onError);
        ws?.addEventListener("close", onClose);
      });

      if (this.epoch !== attemptEpoch || this.lifecycle.signal.aborted) {
        try {
          ws.close(1000, "Client stopped");
        } catch {
          // Ignore close errors.
        }
        return false;
      }

      this.socket = ws;
      this.state = "open";
      const isReconnect = this.hasConnectedOnce;
      this.attachSocketListeners(ws, attemptEpoch);

      await this.options.onOpen?.({ isReconnect });
      if (this.epoch !== attemptEpoch || !this.isOpen()) {
        return false;
      }
      this.hasConnectedOnce = true;
      this.startHeartbeat();
      this.armStableConnectionReset(attemptEpoch);
      return true;
    } catch (error) {
      this.options.onConnectError?.(error);
      if (ws && this.socket === ws) {
        this.socket = undefined;
      }
      if (ws) {
        try {
          ws.close(CLOSE_CODE_HANDSHAKE_FAILED, "Handshake failed");
        } catch {
          // Ignore cleanup close errors.
        }
      }
      if (this.epoch === attemptEpoch && this.state !== "stopped") {
        this.state = "idle";
        this.clearConnectionTimers();
        this.rejectAllPending(
          error instanceof Error ? error : new Error("WebSocket handshake failed"),
        );
      }
      return false;
    }
  }

  private attachSocketListeners(ws: WebSocketLike, connEpoch: number): void {
    ws.addEventListener("message", (event) => {
      if (this.epoch !== connEpoch || this.socket !== ws) return;
      const raw = (event as { data?: unknown })?.data;
      if (typeof raw !== "string") return;
      this.markAlive();
      this.options.onMessage(raw);
    });
    ws.addEventListener("close", (event) => {
      if (this.socket !== ws) return;
      const closeEvent = event as { code?: unknown; reason?: unknown } | undefined;
      const code = typeof closeEvent?.code === "number" ? closeEvent.code : undefined;
      const reason = typeof closeEvent?.reason === "string" ? closeEvent.reason : "";
      this.socket = undefined;
      this.clearTimers();
      this.rejectAllPending(new Error("WebSocket closed"));
      if (this.state !== "stopped") {
        this.state = "idle";
      }
      this.options.onClose?.(code, reason);
      if (code === CLOSE_CODE_REPLACED) {
        // Another connection replaced this clientId; stop auto-reconnecting to prevent a takeover loop.
        this.state = "stopped";
        return;
      }
      if (this.state !== "stopped" && !this.lifecycle.signal.aborted) {
        this.scheduleReconnect();
      }
    });
    ws.addEventListener("error", () => {
      // Close event handles cleanup and reconnect scheduling.
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (!this.isOpen()) return;
      this.sendPing();
    }, this.heartbeatMs);
  }

  private armPongDeadline(): void {
    if (this.pongTimer !== undefined) return;
    const timeoutMs = this.options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
    this.pongTimer = setTimeout(() => {
      this.pongTimer = undefined;
      const ws = this.socket;
      if (!ws || this.state !== "open") return;
      // Half-open / silent drop detected: force-close to trigger immediate cleanup & reconnect.
      try {
        ws.close(CLOSE_CODE_HEARTBEAT_TIMEOUT, "Heartbeat timeout");
      } catch {
        // Ignore close errors.
      }
      if (this.socket === ws) {
        this.socket = undefined;
        this.clearTimers();
        this.state = "idle";
        this.rejectAllPending(new Error("WebSocket heartbeat timeout"));
        if (!this.lifecycle.signal.aborted) {
          this.scheduleReconnect();
        }
      }
    }, timeoutMs);
  }

  private armStableConnectionReset(attemptEpoch: number): void {
    if (this.stableTimer !== undefined) {
      clearTimeout(this.stableTimer);
      this.stableTimer = undefined;
    }
    const stableMs = Math.max(0, this.options.stableConnectionMs ?? DEFAULT_STABLE_CONNECTION_MS);
    if (stableMs === 0) {
      this.reconnectFailures = 0;
      return;
    }
    this.stableTimer = setTimeout(() => {
      this.stableTimer = undefined;
      if (this.epoch === attemptEpoch && this.isOpen()) {
        this.reconnectFailures = 0;
      }
    }, stableMs);
  }

  private clearConnectionTimers(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (this.pongTimer !== undefined) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
    if (this.stableTimer !== undefined) {
      clearTimeout(this.stableTimer);
      this.stableTimer = undefined;
    }
  }

  private clearTimers(): void {
    this.clearConnectionTimers();
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pendingRequests.delete(id);
    }
  }
}
