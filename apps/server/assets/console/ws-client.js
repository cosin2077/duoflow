import { API_BASE } from "./api.js";

const DEFAULT_HEARTBEAT_MS = 20_000;
const PONG_TIMEOUT_MS = 10_000;
const STABLE_CONN_MS = 10_000;
const MAX_RECONNECT_DELAY_MS = 20_000;

function resolveWsUrl() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${API_BASE}/console/ws`;
}

export class ConsoleWsClient {
  constructor() {
    /** @type {WebSocket | null} */
    this.ws = null;
    /** @type {"offline" | "connecting" | "connected" | "reconnecting"} */
    this.status = "offline";
    this.shouldConnect = false;
    this.hasConnectedOnce = false;
    this.heartbeatMs = DEFAULT_HEARTBEAT_MS;
    this.reconnectFailures = 0;
    this.lastActivityAt = 0;
    this.welcomeReceived = false;
    this.currentConnIsReconnect = false;
    this.subscribedNotifiedForConn = false;
    /** @type {Set<string>} */
    this.serverCapabilities = new Set();
    this.heartbeatTimer = null;
    this.pongTimer = null;
    this.reconnectTimer = null;
    this.stableTimer = null;
    this.legacySubscribedTimer = null;
    /** @type {Map<string, Set<(event: any) => void>>} */
    this.topicHandlers = new Map();
    /** @type {Map<string, Set<() => number | null>>} */
    this.topicCursorProviders = new Map();
    /** @type {Set<(status: string, meta: { isReconnect: boolean }) => void>} */
    this.statusHandlers = new Set();
    /** @type {Set<(info: { capabilities: string[], serverVersion: string, heartbeatMs: number }) => void>} */
    this.welcomeHandlers = new Set();
    /** @type {Set<(info: { topics: string[], isReconnect: boolean, acked: boolean }) => void>} */
    this.subscribedHandlers = new Set();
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
        if (document.visibilityState !== "visible" || !this.shouldConnect) return;
        if (!this.isConnected()) {
          this._clearReconnectTimer();
          this._openSocket();
        } else if (
          this.lastActivityAt > 0 &&
          Date.now() - this.lastActivityAt >= this.heartbeatMs
        ) {
          this._sendPing();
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

  hasReceivedWelcome() {
    return this.welcomeReceived;
  }

  hasCapability(capability) {
    return this.serverCapabilities.has(capability);
  }

  onStatusChange(fn) {
    if (typeof fn !== "function") return () => {};
    this.statusHandlers.add(fn);
    return () => {
      this.statusHandlers.delete(fn);
    };
  }

  onWelcome(fn) {
    if (typeof fn !== "function") return () => {};
    this.welcomeHandlers.add(fn);
    return () => {
      this.welcomeHandlers.delete(fn);
    };
  }

  onSubscribed(fn) {
    if (typeof fn !== "function") return () => {};
    this.subscribedHandlers.add(fn);
    return () => {
      this.subscribedHandlers.delete(fn);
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
    this.lastActivityAt = 0;
    this.welcomeReceived = false;
    this.currentConnIsReconnect = false;
    this.subscribedNotifiedForConn = false;
    this.serverCapabilities.clear();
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

  _collectCursors(topics) {
    /** @type {Record<string, number>} */
    const cursors = {};
    let hasAny = false;
    for (const topic of topics) {
      const providers = this.topicCursorProviders.get(topic);
      if (!providers || providers.size === 0) continue;
      let maxSeq = 0;
      for (const fn of providers) {
        try {
          const val = fn();
          if (typeof val === "number" && Number.isFinite(val) && val > maxSeq) {
            maxSeq = Math.floor(val);
          }
        } catch {
          // ignore
        }
      }
      if (maxSeq > 0) {
        cursors[topic] = maxSeq;
        hasAny = true;
      }
    }
    return hasAny ? cursors : null;
  }

  subscribe(topic, handler, opts = {}) {
    if (!topic || typeof handler !== "function") return () => {};
    let set = this.topicHandlers.get(topic);
    const isNewTopic = !set || set.size === 0;
    if (!set) {
      set = new Set();
      this.topicHandlers.set(topic, set);
    }
    set.add(handler);
    const cursorProvider = typeof opts?.getCursor === "function" ? opts.getCursor : null;
    if (cursorProvider) {
      let cset = this.topicCursorProviders.get(topic);
      if (!cset) {
        cset = new Set();
        this.topicCursorProviders.set(topic, cset);
      }
      cset.add(cursorProvider);
    }
    if (isNewTopic && this.isConnected()) {
      const cursors = this._collectCursors([topic]);
      this._send({
        type: "subscribe",
        topics: [topic],
        ...(cursors ? { cursors } : {}),
      });
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (cursorProvider) {
        const cset = this.topicCursorProviders.get(topic);
        if (cset) {
          cset.delete(cursorProvider);
          if (cset.size === 0) this.topicCursorProviders.delete(topic);
        }
      }
      const current = this.topicHandlers.get(topic);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.topicHandlers.delete(topic);
        this.topicCursorProviders.delete(topic);
        if (this.isConnected()) {
          this._send({ type: "unsubscribe", topics: [topic] });
        }
      }
    };
  }

  requestResync(topic, opts = {}) {
    if (!topic || !this.isConnected()) return false;
    const payload = {
      type: "resync",
      topic,
      ...(opts?.taskId ? { taskId: String(opts.taskId) } : {}),
      ...(typeof opts?.afterSeq === "number" && Number.isFinite(opts.afterSeq) && opts.afterSeq >= 0
        ? { afterSeq: Math.floor(opts.afterSeq) }
        : {}),
      ...(opts?.forceSnapshot ? { forceSnapshot: true } : {}),
    };
    return this._send(payload);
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
    if (this.legacySubscribedTimer) {
      clearTimeout(this.legacySubscribedTimer);
      this.legacySubscribedTimer = null;
    }
  }

  _notifySubscribed(topics, acked) {
    const info = {
      topics: Array.isArray(topics) ? topics : [],
      isReconnect: Boolean(this.currentConnIsReconnect),
      acked: Boolean(acked),
    };
    for (const fn of [...this.subscribedHandlers]) {
      try {
        fn(info);
      } catch {
        // isolate handler failure
      }
    }
  }

  _clearTimers() {
    this._clearReconnectTimer();
    this._clearConnectionTimers();
  }

  _sendPing() {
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
  }

  _startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      this._sendPing();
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
      this.currentConnIsReconnect = isReconnect;
      this.subscribedNotifiedForConn = false;
      this.lastActivityAt = Date.now();
      this.welcomeReceived = false;
      this.serverCapabilities.clear();
      const topics = [...this.topicHandlers.keys()];
      if (topics.length > 0) {
        const cursors = this._collectCursors(topics);
        this._send({
          type: "subscribe",
          topics,
          ...(cursors ? { cursors } : {}),
        });
      }
      this._setStatus("connected", isReconnect);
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
      this.lastActivityAt = Date.now();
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
        this.serverCapabilities = new Set(
          Array.isArray(msg.capabilities)
            ? msg.capabilities.filter((cap) => typeof cap === "string")
            : [],
        );
        this.welcomeReceived = true;
        const welcomeInfo = {
          capabilities: [...this.serverCapabilities],
          serverVersion: typeof msg.serverVersion === "string" ? msg.serverVersion : "",
          heartbeatMs: this.heartbeatMs,
        };
        for (const fn of [...this.welcomeHandlers]) {
          try {
            fn(welcomeInfo);
          } catch {
            // isolate handler failure
          }
        }
        if (
          !this.hasCapability("subscribed-ack") &&
          !this.subscribedNotifiedForConn &&
          !this.legacySubscribedTimer
        ) {
          this.legacySubscribedTimer = setTimeout(() => {
            this.legacySubscribedTimer = null;
            if (this.ws !== ws || !this.isConnected() || this.subscribedNotifiedForConn) return;
            this.subscribedNotifiedForConn = true;
            this._notifySubscribed([...this.topicHandlers.keys()], false);
          }, 0);
        }
        return;
      }
      if (msg.type === "subscribed") {
        if (this.legacySubscribedTimer) {
          clearTimeout(this.legacySubscribedTimer);
          this.legacySubscribedTimer = null;
        }
        this.subscribedNotifiedForConn = true;
        this._notifySubscribed(Array.isArray(msg.topics) ? msg.topics : [], true);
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
      this.welcomeReceived = false;
      this.currentConnIsReconnect = false;
      this.subscribedNotifiedForConn = false;
      this.serverCapabilities.clear();
      this.lastActivityAt = 0;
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

export function runningRunsSignature(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return "";
  const entries = [];
  for (const r of runs) {
    if (!r || r.status !== "running" || !r.runId) continue;
    entries.push(
      `${r.runId}:${r.conversationId || ""}:${r.clientId || ""}:${Number(r.startedAt || 0)}`,
    );
  }
  entries.sort();
  return entries.join("|");
}

function sortActiveRuns(items) {
  return [...items]
    .filter((r) => r && r.status === "running" && r.runId)
    .sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0));
}

/**
 * Applies a `live-runs:status` or legacy `live-runs` WS event to the active running-run list.
 * Keeps only running entries and returns `{ items, changed }` so intermediate step frames from
 * legacy servers trigger zero redundant UI work.
 */
export function applyLiveRunsEvent(currentRuns, ev) {
  const prev = Array.isArray(currentRuns) ? currentRuns : [];
  const prevSig = runningRunsSignature(prev);
  let next = prev;
  if (ev?.kind === "snapshot") {
    next = sortActiveRuns(Array.isArray(ev.items) ? ev.items : []);
  } else if (ev?.kind === "updated" && ev.run?.runId) {
    const rest = prev.filter((r) => r.runId !== ev.run.runId);
    next = ev.run.status === "running" ? sortActiveRuns([ev.run, ...rest]) : rest;
  } else if (ev?.kind === "removed" && ev.runId) {
    next = prev.filter((r) => r.runId !== ev.runId);
  } else {
    return { items: prev, changed: false };
  }
  return { items: next, changed: runningRunsSignature(next) !== prevSig };
}

/**
 * Tracks WS trajectory upserts/deletes against monotonic sequence numbers so an older in-flight
 * HTTP list snapshot cannot resurrect deleted trajectories or revert newer WS upserts.
 */
export function createTrajectoryWsTracker(maxTracked = 500) {
  let seq = 0;
  /** @type {Map<string, { item: any, seq: number }>} */
  const upserts = new Map();
  /** @type {Map<string, number>} */
  const deletes = new Map();

  const capMap = (map) => {
    while (map.size > maxTracked) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  };

  return {
    snapshotSeq() {
      return seq;
    },
    recordUpsert(item) {
      if (!item?.id) return seq;
      seq += 1;
      deletes.delete(item.id);
      upserts.delete(item.id);
      upserts.set(item.id, { item, seq });
      capMap(upserts);
      return seq;
    },
    recordDelete(id) {
      if (!id) return seq;
      seq += 1;
      upserts.delete(id);
      deletes.delete(id);
      deletes.set(id, seq);
      capMap(deletes);
      return seq;
    },
    mergeHttpList(fetchedItems, reqSeq, limit = 500) {
      const byId = new Map();
      for (const item of Array.isArray(fetchedItems) ? fetchedItems : []) {
        if (item && typeof item === "object" && item.id) {
          byId.set(item.id, item);
        }
      }
      // Keep bounded delete/upsert maps intact across merge calls so concurrent or
      // out-of-order HTTP snapshots (e.g. reloadTrajectories vs refreshLiveData)
      // never lose WS mutations that occurred after their respective reqSeq.
      for (const [id, delSeq] of deletes.entries()) {
        if (delSeq > reqSeq) {
          byId.delete(id);
        }
      }
      for (const [id, entry] of upserts.entries()) {
        if (entry.seq > reqSeq) {
          const existing = byId.get(id);
          if (!existing || Number(entry.item.receivedAt || 0) >= Number(existing.receivedAt || 0)) {
            byId.set(id, entry.item);
          }
        }
      }
      return [...byId.values()]
        .sort((a, b) => Number(b.receivedAt || 0) - Number(a.receivedAt || 0))
        .slice(0, limit);
    },
    reset() {
      seq = 0;
      upserts.clear();
      deletes.clear();
    },
  };
}

export const consoleWs = new ConsoleWsClient();
