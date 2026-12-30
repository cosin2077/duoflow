import { API_BASE } from "./api.js";

const DEFAULT_HEARTBEAT_MS = 20_000;
const PONG_TIMEOUT_MS = 10_000;
const STABLE_CONN_MS = 10_000;
const MAX_RECONNECT_DELAY_MS = 20_000;

function resolveWsUrl() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${API_BASE}/console/ws`;
}

class ConsoleWsClient {
  constructor() {
    /** @type {WebSocket | null} */
    this.ws = null;
    /** @type {"offline" | "connecting" | "connected" | "reconnecting"} */
    this.status = "offline";
    this.shouldConnect = false;
    this.hasConnectedOnce = false;
    this.heartbeatMs = DEFAULT_HEARTBEAT_MS;
    this.reconnectFailures = 0;
    this.heartbeatTimer = null;
    this.pongTimer = null;
    this.reconnectTimer = null;
    this.stableTimer = null;
    /** @type {Map<string, Set<(event: any) => void>>} */
    this.topicHandlers = new Map();
    /** @type {Set<(status: string, meta: { isReconnect: boolean }) => void>} */
    this.statusHandlers = new Set();
    /** @type {(() => void) | null} */
    this.onAuthFailure = null;
    this._bindWindowEvents();
  }

  _bindWindowEvents() {
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", () => {
        if (this.shouldConnect && !this.isConnected()) {
          this.reconnectFailures = 0;
          this._clearReconnectTimer();
          this._openSocket();
        }
      });
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && this.shouldConnect && !this.isConnected()) {
          this._clearReconnectTimer();
          this._openSocket();
        }
      });
    }
  }

  setAuthFailureHandler(fn) {
    this.onAuthFailure = typeof fn === "function" ? fn : null;
  }

  getStatus() {
    return this.status;
  }

  isConnected() {
    return this.status === "connected" && this.ws?.readyState === WebSocket.OPEN;
  }

  onStatusChange(fn) {
    if (typeof fn !== "function") return () => {};
    this.statusHandlers.add(fn);
    return () => {
      this.statusHandlers.delete(fn);
    };
  }

  connect() {
    if (typeof WebSocket !== "function") return;
    this.shouldConnect = true;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this._clearReconnectTimer();
    this._openSocket();
  }

  disconnect() {
    this.shouldConnect = false;
    this.hasConnectedOnce = false;
    this.reconnectFailures = 0;
    this._clearTimers();
    const sock = this.ws;
    this.ws = null;
    if (sock) {
      try {
        sock.close(1000, "Console disconnected");
      } catch {
        // ignore
      }
    }
    this._setStatus("offline", false);
  }

  subscribe(topic, handler) {
    if (!topic || typeof handler !== "function") return () => {};
    let set = this.topicHandlers.get(topic);
    const isNewTopic = !set || set.size === 0;
    if (!set) {
      set = new Set();
      this.topicHandlers.set(topic, set);
    }
    set.add(handler);
    if (isNewTopic && this.isConnected()) {
      this._send({ type: "subscribe", topics: [topic] });
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = this.topicHandlers.get(topic);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.topicHandlers.delete(topic);
        if (this.isConnected()) {
          this._send({ type: "unsubscribe", topics: [topic] });
        }
      }
    };
  }

  _setStatus(next, isReconnect) {
    if (this.status === next && !isReconnect) return;
    this.status = next;
    for (const fn of [...this.statusHandlers]) {
      try {
        fn(next, { isReconnect: Boolean(isReconnect) });
      } catch {
        // ignore subscriber errors
      }
    }
  }

  _send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  _clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _clearConnectionTimers() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  _clearTimers() {
    this._clearReconnectTimer();
    this._clearConnectionTimers();
  }

  _startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (!this.isConnected()) return;
      this._send({ type: "ping", ts: Date.now() });
      if (!this.pongTimer) {
        this.pongTimer = setTimeout(() => {
          this.pongTimer = null;
          try {
            this.ws?.close(4001, "Heartbeat timeout");
          } catch {
            // ignore
          }
        }, PONG_TIMEOUT_MS);
      }
    }, this.heartbeatMs);
  }

  _markAlive() {
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  _openSocket() {
    if (!this.shouldConnect || typeof WebSocket !== "function") return;
    if (this.ws) {
      try {
        this.ws.close(1000, "Replacing socket");
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this._setStatus(this.hasConnectedOnce ? "reconnecting" : "connecting", false);

    let ws;
    try {
      ws = new WebSocket(resolveWsUrl());
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this._setStatus("connected", isReconnect);
      const topics = [...this.topicHandlers.keys()];
      if (topics.length > 0) {
        this._send({ type: "subscribe", topics });
      }
      this._startHeartbeat();
      if (this.stableTimer) clearTimeout(this.stableTimer);
      this.stableTimer = setTimeout(() => {
        this.stableTimer = null;
        if (this.ws === ws && this.isConnected()) {
          this.reconnectFailures = 0;
        }
      }, STABLE_CONN_MS);
    });

    ws.addEventListener("message", (ev) => {
      if (this.ws !== ws) return;
      this._markAlive();
      if (typeof ev.data !== "string") return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "console.welcome") {
        if (typeof msg.heartbeatMs === "number" && msg.heartbeatMs >= 5_000) {
          this.heartbeatMs = Math.min(30_000, Math.floor(msg.heartbeatMs));
          if (this.isConnected()) this._startHeartbeat();
        }
        return;
      }
      if (msg.type === "pong") {
        return;
      }
      if (msg.type === "event" && typeof msg.topic === "string" && msg.data) {
        const handlers = this.topicHandlers.get(msg.topic);
        if (!handlers || handlers.size === 0) return;
        for (const fn of [...handlers]) {
          try {
            fn(msg.data, msg);
          } catch {
            // isolate handler failure
          }
        }
      }
    });

    ws.addEventListener("close", (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this._clearConnectionTimers();
      if (!this.shouldConnect) {
        this._setStatus("offline", false);
        return;
      }
      if (ev.code === 4401 || ev.code === 4403) {
        this.shouldConnect = false;
        this._setStatus("offline", false);
        this.onAuthFailure?.();
        return;
      }
      this._setStatus("reconnecting", false);
      this._scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      // close event handles reconnect
    });
  }

  _scheduleReconnect() {
    if (!this.shouldConnect || this.reconnectTimer) return;
    this.reconnectFailures += 1;
    const base = Math.min(
      MAX_RECONNECT_DELAY_MS,
      1_000 * 2 ** Math.min(5, this.reconnectFailures - 1),
    );
    const jitter = 0.75 + Math.random() * 0.5;
    const delay = Math.min(MAX_RECONNECT_DELAY_MS, Math.max(400, Math.round(base * jitter)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldConnect && !this.isConnected()) {
        this._openSocket();
      }
    }, delay);
  }
}

export const consoleWs = new ConsoleWsClient();
