import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyBaseLogger } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Authenticator, AuthUser } from "../auth/auth-tenant.js";
import type { ConsoleSessionStore } from "../auth/console-session.js";
import type { TenantModules } from "../http/route-context.js";
import { SERVER_VERSION } from "../version.js";
import type { ConsoleBusEvent } from "./console-events.js";

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_ZOMBIE_TIMEOUT_MS = 45_000;
const MAX_CONSOLE_WS_PAYLOAD_BYTES = 64 * 1024;
const MAX_TOPICS_PER_CLIENT = 32;
const MAX_CONNECTIONS_PER_TENANT = 32;
const MAX_TOTAL_CONNECTIONS = 256;

const TopicSchema = z
  .string()
  .trim()
  .min(1)
  .max(220)
  .refine(
    (topic) =>
      topic === "clients" ||
      topic === "tasks" ||
      topic === "trajectories" ||
      topic === "evals" ||
      topic === "live-runs" ||
      topic.startsWith("task:") ||
      topic.startsWith("eval:") ||
      topic.startsWith("live-run:"),
    { message: "unsupported topic" },
  );

const ConsoleWsClientMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("subscribe"),
      topics: z.array(TopicSchema).min(1).max(MAX_TOPICS_PER_CLIENT),
    })
    .strict(),
  z
    .object({
      type: z.literal("unsubscribe"),
      topics: z.array(TopicSchema).min(1).max(MAX_TOPICS_PER_CLIENT),
    })
    .strict(),
  z
    .object({
      type: z.literal("ping"),
      ts: z.number().int().nonnegative().optional(),
    })
    .strict(),
]);

export interface ConsoleWsGatewayOptions {
  readonly apiMount: string;
  readonly authenticator: Authenticator;
  readonly consoleSessions: ConsoleSessionStore;
  readonly tenantFor: (user: AuthUser) => TenantModules;
  readonly log: FastifyBaseLogger;
  readonly corsOrigins?: readonly string[];
  readonly heartbeatMs?: number;
  readonly zombieTimeoutMs?: number;
  readonly now?: () => number;
  readonly onLiveWatchChange?: (username: string, watched: boolean) => void;
}

export interface ConsoleWsGateway {
  readonly wsPath: string;
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  isLiveWatched(username: string): boolean;
  shutdown(): void;
}

interface ActiveConsoleSocket {
  readonly socket: WebSocket;
  readonly username: string;
  readonly tenant: TenantModules;
  readonly topics: Set<string>;
  lastSeenAt: number;
  watchingLive: boolean;
}

function isLiveTopic(topic: string): boolean {
  return topic === "live-runs" || topic.startsWith("live-run:");
}

export function createConsoleWsGateway(options: ConsoleWsGatewayOptions): ConsoleWsGateway {
  const now = options.now ?? (() => Date.now());
  const heartbeatMs = Math.max(100, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  const zombieTimeoutMs = Math.max(
    heartbeatMs * 2,
    options.zombieTimeoutMs ?? DEFAULT_ZOMBIE_TIMEOUT_MS,
  );
  const wsPath = `${options.apiMount}/console/ws`;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CONSOLE_WS_PAYLOAD_BYTES });
  const connections = new Set<ActiveConsoleSocket>();
  const tenantConnectionCounts = new Map<string, number>();
  const tenantLiveWatchers = new Map<string, number>();

  const sendJson = (socket: WebSocket, payload: unknown): void => {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload), (err) => {
      if (err) options.log.warn({ err }, "Console WebSocket send failed");
    });
  };

  const updateLiveWatchState = (conn: ActiveConsoleSocket): void => {
    let nextWatching = false;
    for (const topic of conn.topics) {
      if (isLiveTopic(topic)) {
        nextWatching = true;
        break;
      }
    }
    if (nextWatching === conn.watchingLive) return;
    conn.watchingLive = nextWatching;
    const prevCount = tenantLiveWatchers.get(conn.username) ?? 0;
    const nextCount = Math.max(0, prevCount + (nextWatching ? 1 : -1));
    if (nextCount === 0) tenantLiveWatchers.delete(conn.username);
    else tenantLiveWatchers.set(conn.username, nextCount);
    if (prevCount === 0 && nextCount > 0) {
      options.onLiveWatchChange?.(conn.username, true);
    } else if (prevCount > 0 && nextCount === 0) {
      options.onLiveWatchChange?.(conn.username, false);
    }
  };

  const sweepTimer = setInterval(() => {
    const timestamp = now();
    for (const conn of [...connections]) {
      if (conn.socket.readyState !== WebSocket.OPEN) continue;
      if (timestamp - conn.lastSeenAt > zombieTimeoutMs) {
        options.log.info({ username: conn.username }, "Terminating unresponsive console WebSocket");
        conn.socket.terminate();
        continue;
      }
      try {
        conn.socket.ping();
      } catch {
        conn.socket.terminate();
      }
    }
  }, heartbeatMs);
  sweepTimer.unref?.();

  const isAllowedOrigin = (
    origin: string | undefined,
    hostHeader: string | undefined,
    hasAuthHeader: boolean,
  ): boolean => {
    // Non-browser clients explicitly presenting Authorization header may omit Origin.
    if (!origin) return hasAuthHeader;
    if (options.corsOrigins?.includes(origin)) return true;
    if (!hostHeader) return false;
    try {
      const parsed = new URL(origin);
      return parsed.host === hostHeader;
    } catch {
      return false;
    }
  };

  const dispatchBusEvent = (conn: ActiveConsoleSocket, event: ConsoleBusEvent): void => {
    switch (event.type) {
      case "clients.changed": {
        if (conn.topics.has("clients")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "clients",
            ts: event.ts,
            data: { kind: "changed", ...(event.clientId ? { clientId: event.clientId } : {}) },
          });
        }
        return;
      }
      case "task.event": {
        const taskTopic = `task:${event.taskId}`;
        if (event.kind === "delta") {
          if (conn.topics.has(taskTopic)) {
            sendJson(conn.socket, {
              type: "event",
              topic: taskTopic,
              ts: event.ts,
              data: { kind: "delta", taskId: event.taskId, delta: event.delta },
            });
          }
          return;
        }
        if (conn.topics.has("tasks")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "tasks",
            ts: event.ts,
            data: { kind: event.kind, task: event.task },
          });
        }
        if (conn.topics.has(taskTopic)) {
          sendJson(conn.socket, {
            type: "event",
            topic: taskTopic,
            ts: event.ts,
            data: { kind: "task", task: event.task },
          });
        }
        return;
      }
      case "trajectory.upserted": {
        if (conn.topics.has("trajectories")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "trajectories",
            ts: event.ts,
            data: {
              kind: "upserted",
              id: event.id,
              item: event.item,
              overwritten: event.overwritten,
            },
          });
        }
        return;
      }
      case "trajectory.deleted": {
        if (conn.topics.has("trajectories")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "trajectories",
            ts: event.ts,
            data: { kind: "deleted", id: event.id },
          });
        }
        return;
      }
      case "eval.event": {
        const ev = event.event;
        const jobId = ev.type === "job" ? ev.job.jobId : ev.jobId;
        const evalTopic = `eval:${jobId}`;
        if (ev.type === "job" && conn.topics.has("evals")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "evals",
            ts: event.ts,
            data: { kind: "job", job: ev.job },
          });
        }
        if (conn.topics.has(evalTopic)) {
          sendJson(conn.socket, {
            type: "event",
            topic: evalTopic,
            ts: event.ts,
            data:
              ev.type === "job"
                ? { kind: "job", job: ev.job }
                : ev.type === "log"
                  ? { kind: "log", jobId: ev.jobId, entry: ev.entry }
                  : { kind: "case", jobId: ev.jobId, liveCase: ev.liveCase },
          });
        }
        return;
      }
      case "live_run.updated": {
        if (conn.topics.has("live-runs")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "live-runs",
            ts: event.ts,
            data: { kind: "updated", run: event.run },
          });
        }
        const runTopic = `live-run:${event.run.runId}`;
        if (conn.topics.has(runTopic)) {
          sendJson(conn.socket, {
            type: "event",
            topic: runTopic,
            ts: event.ts,
            data: {
              kind: "updated",
              run: event.run,
              ...(event.step ? { step: event.step } : {}),
            },
          });
        }
        return;
      }
      case "live_run.removed": {
        if (conn.topics.has("live-runs")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "live-runs",
            ts: event.ts,
            data: {
              kind: "removed",
              runId: event.runId,
              conversationId: event.conversationId,
              finalizedTrajectoryId: event.finalizedTrajectoryId,
            },
          });
        }
        const runTopic = `live-run:${event.runId}`;
        if (conn.topics.has(runTopic)) {
          sendJson(conn.socket, {
            type: "event",
            topic: runTopic,
            ts: event.ts,
            data: {
              kind: "removed",
              runId: event.runId,
              conversationId: event.conversationId,
              finalizedTrajectoryId: event.finalizedTrajectoryId,
            },
          });
        }
      }
    }
  };

  const handleConnection = (socket: WebSocket, user: AuthUser): void => {
    const tenant = options.tenantFor(user);
    const conn: ActiveConsoleSocket = {
      socket,
      username: user.username,
      tenant,
      topics: new Set(),
      lastSeenAt: now(),
      watchingLive: false,
    };
    connections.add(conn);
    tenantConnectionCounts.set(user.username, (tenantConnectionCounts.get(user.username) ?? 0) + 1);

    socket.on("error", (err) => {
      options.log.warn({ err, username: user.username }, "Console WebSocket socket error");
    });

    socket.on("pong", () => {
      conn.lastSeenAt = now();
    });

    const unsubscribe = tenant.consoleEvents.subscribe((event) => {
      dispatchBusEvent(conn, event);
    });

    sendJson(socket, {
      type: "console.welcome",
      heartbeatMs,
      serverVersion: SERVER_VERSION,
      username: user.username,
    });

    socket.on("message", (raw) => {
      conn.lastSeenAt = now();
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
      } catch {
        return;
      }
      const parsed = ConsoleWsClientMessageSchema.safeParse(parsedJson);
      if (!parsed.success) return;
      const msg = parsed.data;
      if (msg.type === "ping") {
        sendJson(socket, { type: "pong", ...(msg.ts === undefined ? {} : { ts: msg.ts }) });
        return;
      }
      if (msg.type === "subscribe") {
        const newlyAdded: string[] = [];
        for (const topic of msg.topics) {
          if (conn.topics.has(topic)) continue;
          if (conn.topics.size >= MAX_TOPICS_PER_CLIENT) break;
          conn.topics.add(topic);
          newlyAdded.push(topic);
        }
        updateLiveWatchState(conn);
        // Push initial live-run snapshots immediately when subscribing to live topics.
        if (newlyAdded.includes("live-runs")) {
          sendJson(socket, {
            type: "event",
            topic: "live-runs",
            ts: now(),
            data: { kind: "snapshot", items: tenant.consoleEvents.listLiveRuns() },
          });
        }
        for (const topic of newlyAdded) {
          if (topic.startsWith("live-run:")) {
            const runId = topic.slice("live-run:".length);
            const detail = tenant.consoleEvents.getLiveRun(runId);
            if (detail) {
              sendJson(socket, {
                type: "event",
                topic,
                ts: now(),
                data: { kind: "snapshot", run: detail },
              });
            }
          }
        }
        return;
      }
      if (msg.type === "unsubscribe") {
        for (const topic of msg.topics) {
          conn.topics.delete(topic);
        }
        updateLiveWatchState(conn);
      }
    });

    socket.on("close", () => {
      connections.delete(conn);
      unsubscribe();
      conn.topics.clear();
      updateLiveWatchState(conn);
      const count = (tenantConnectionCounts.get(user.username) ?? 1) - 1;
      if (count <= 0) tenantConnectionCounts.delete(user.username);
      else tenantConnectionCounts.set(user.username, count);
    });
  };

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const parsedUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (parsedUrl.pathname !== wsPath) {
      socket.destroy();
      return;
    }
    const hasAuthHeader = Boolean(request.headers.authorization);
    if (!isAllowedOrigin(request.headers.origin, request.headers.host, hasAuthHeader)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    let user: AuthUser | null = null;
    if (request.headers.authorization) {
      user = options.authenticator.authenticate(request.headers.authorization);
    } else {
      const cookieAuth = options.consoleSessions.resolveUserFromCookieHeader(
        request.headers.cookie,
      );
      if (cookieAuth) {
        user = cookieAuth.user;
      } else {
        user = options.authenticator.authenticate(undefined);
      }
    }
    if (!user) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (
      connections.size >= MAX_TOTAL_CONNECTIONS ||
      (tenantConnectionCounts.get(user.username) ?? 0) >= MAX_CONNECTIONS_PER_TENANT
    ) {
      socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      handleConnection(ws, user);
    });
  };

  return {
    wsPath,
    handleUpgrade,
    isLiveWatched(username) {
      return (tenantLiveWatchers.get(username) ?? 0) > 0;
    },
    shutdown() {
      clearInterval(sweepTimer);
      for (const conn of connections) {
        try {
          conn.socket.close(1001, "Server shutting down");
        } catch {
          conn.socket.terminate();
        }
      }
      connections.clear();
      tenantConnectionCounts.clear();
      tenantLiveWatchers.clear();
      wss.close();
    },
  };
}
