import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import type { FastifyBaseLogger } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Authenticator, AuthUser } from "../auth/auth-tenant.js";
import type { ConsoleSessionStore } from "../auth/console-session.js";
import type { PublicEvalJob } from "../evals/job-store.js";
import type { TenantModules } from "../http/route-context.js";
import { SERVER_VERSION } from "../version.js";
import { type ConsoleBusEvent, toLiveRunStatusSummary } from "./console-events.js";

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_ZOMBIE_TIMEOUT_MS = 45_000;
const MAX_CONSOLE_WS_PAYLOAD_BYTES = 64 * 1024;
const MAX_OUTBOUND_BUFFERED_BYTES = 1024 * 1024;
const MAX_TOPICS_PER_CLIENT = 32;
const MAX_CONNECTIONS_PER_TENANT = 32;
const MAX_TOTAL_CONNECTIONS = 256;

function parseConvTopic(topic: string): { clientId: string; convId: string } | null {
  if (!topic.startsWith("conv:")) return null;
  const rest = topic.slice("conv:".length);
  const sepIdx = rest.indexOf(":");
  if (sepIdx <= 0 || sepIdx === rest.length - 1) return null;
  const rawClientId = rest.slice(0, sepIdx);
  const rawConvId = rest.slice(sepIdx + 1);
  if (rawConvId.includes(":")) return null;
  try {
    const clientId = decodeURIComponent(rawClientId).trim();
    const convId = decodeURIComponent(rawConvId).trim();
    if (!clientId || !convId) return null;
    return { clientId, convId };
  } catch {
    return null;
  }
}

export function makeConvTopic(clientId: string, convId: string): string {
  return `conv:${encodeURIComponent(clientId)}:${encodeURIComponent(convId)}`;
}

const TopicSchema = z
  .string()
  .trim()
  .min(1)
  .max(360)
  .refine(
    (topic) =>
      topic === "clients" ||
      topic === "tasks" ||
      topic === "trajectories" ||
      topic === "evals" ||
      topic === "live-runs" ||
      topic === "live-runs:status" ||
      topic.startsWith("task:") ||
      topic.startsWith("eval:") ||
      topic.startsWith("live-run:") ||
      parseConvTopic(topic) !== null,
    { message: "unsupported topic" },
  );

const ConsoleWsClientMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("subscribe"),
      topics: z.array(TopicSchema).min(1).max(MAX_TOPICS_PER_CLIENT),
      cursors: z.record(z.string(), z.number().int().nonnegative()).optional(),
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
      type: z.literal("resync"),
      topic: TopicSchema,
      taskId: z.string().trim().min(1).max(160).optional(),
      afterSeq: z.number().int().nonnegative().optional(),
      forceSnapshot: z.boolean().optional(),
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
  readonly trustProxy?: boolean;
  readonly maxOutboundBufferedBytes?: number;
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

type ConsoleWsAuthMode = "cookie" | "bearer" | "dev";

interface ActiveConsoleSocket {
  readonly socket: WebSocket;
  readonly username: string;
  readonly authMode: ConsoleWsAuthMode;
  readonly sessionIdHash?: string;
  readonly authHeader?: string;
  readonly tenant: TenantModules;
  readonly topics: Set<string>;
  readonly initializingTopics: Map<string, { token: number; overflowed: boolean }>;
  nextInitToken: number;
  readonly pendingInitFrames: Map<
    string,
    Array<{ ts: number; data: Record<string, unknown>; sheddable?: boolean }>
  >;
  readonly shedTopics: Map<string, { taskId: string; lastSeq: number }>;
  shedRecoveryTimer: ReturnType<typeof setTimeout> | null;
  lastSeenAt: number;
  watchingLive: boolean;
}

const CONSOLE_WS_CAPABILITIES = [
  "live-runs:status",
  "subscribed-ack",
  "conv-live-stream",
  "task-seq-replay",
] as const;

function isLiveTopic(topic: string): boolean {
  return (
    topic === "live-runs" ||
    topic === "live-runs:status" ||
    topic.startsWith("live-run:") ||
    topic.startsWith("conv:")
  );
}

function resolveTaskClientId(task: {
  resolvedClientId?: string;
  execution?: { clientId?: string } | null;
  claim?: { clientId?: string } | null;
  target?: { clientId?: string };
}): string {
  return (
    task.resolvedClientId ||
    task.execution?.clientId ||
    task.claim?.clientId ||
    task.target?.clientId ||
    ""
  );
}

function resolveTaskConvId(task: {
  resolvedConvId?: string;
  execution?: { convId?: string } | null;
  target?: { conversation?: { mode?: string; id?: string } };
}): string {
  return (
    task.resolvedConvId ||
    task.execution?.convId ||
    (task.target?.conversation?.mode === "id" ? task.target.conversation.id : "") ||
    ""
  );
}

function isActiveRemoteTaskStatus(status: string): boolean {
  return (
    status === "queued" ||
    status === "claimed" ||
    status === "opening" ||
    status === "dispatched" ||
    status === "running" ||
    status === "cancel_requested"
  );
}

function activeTaskPriority(status: string): number {
  switch (status) {
    case "running":
    case "cancel_requested":
      return 4;
    case "dispatched":
    case "opening":
      return 3;
    case "claimed":
      return 2;
    case "queued":
      return 1;
    default:
      return 0;
  }
}

function pickPrimaryActiveTask<
  T extends {
    readonly action?: string;
    readonly status: string;
    readonly updatedAt?: number;
    readonly resolvedConvId?: string;
    readonly execution?: { readonly convId?: string } | null;
    readonly target?: { readonly conversation?: { readonly mode?: string; readonly id?: string } };
  },
>(tasks: readonly T[], convId: string): T | null {
  let best: T | null = null;
  let bestPri = -1;
  let bestUpdated = -1;
  for (const task of tasks) {
    if (task.action === "agent.steer") continue;
    if (!isActiveRemoteTaskStatus(task.status)) continue;
    if (resolveTaskConvId(task) !== convId) continue;
    const pri = activeTaskPriority(task.status);
    const updated = typeof task.updatedAt === "number" ? task.updatedAt : 0;
    if (pri > bestPri || (pri === bestPri && updated > bestUpdated)) {
      best = task;
      bestPri = pri;
      bestUpdated = updated;
    }
  }
  return best;
}

function normalizeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;
  const first = raw.split(",", 1)[0]?.trim();
  return first || undefined;
}

function summarizeEvalJob(job: PublicEvalJob): Omit<PublicEvalJob, "logs" | "liveCases"> & {
  readonly summaryOnly: true;
} {
  const { logs: _logs, liveCases: _liveCases, ...rest } = job;
  return { ...rest, summaryOnly: true };
}

export function createConsoleWsGateway(options: ConsoleWsGatewayOptions): ConsoleWsGateway {
  const now = options.now ?? (() => Date.now());
  const heartbeatMs = Math.max(100, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  const zombieTimeoutMs = Math.max(
    heartbeatMs * 2,
    options.zombieTimeoutMs ?? DEFAULT_ZOMBIE_TIMEOUT_MS,
  );
  const maxOutboundBufferedBytes = Math.max(
    4 * 1024,
    options.maxOutboundBufferedBytes ?? MAX_OUTBOUND_BUFFERED_BYTES,
  );
  const allowedOrigins = new Set(
    (options.corsOrigins ?? [])
      .map((origin) => normalizeOrigin(origin))
      .filter((origin): origin is string => origin !== null),
  );
  const wsPath = `${options.apiMount}/console/ws`;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CONSOLE_WS_PAYLOAD_BYTES });
  const connections = new Set<ActiveConsoleSocket>();
  const tenantConnectionCounts = new Map<string, number>();
  const tenantLiveWatchers = new Map<string, number>();

  const sendJson = (
    socket: WebSocket,
    payload: unknown,
    opts?: { readonly sheddable?: boolean },
  ): boolean => {
    if (socket.readyState !== WebSocket.OPEN) return false;
    if (opts?.sheddable && socket.bufferedAmount > Math.floor(maxOutboundBufferedBytes / 4)) {
      return false;
    }
    if (socket.bufferedAmount > maxOutboundBufferedBytes) {
      options.log.warn(
        { bufferedAmount: socket.bufferedAmount, limit: maxOutboundBufferedBytes },
        "Closing slow console WebSocket consumer due to outbound backpressure",
      );
      try {
        socket.close(4008, "Slow consumer");
      } catch {
        socket.terminate();
      }
      return false;
    }
    const serialized = JSON.stringify(payload);
    if (
      socket.bufferedAmount > 0 &&
      socket.bufferedAmount + Buffer.byteLength(serialized, "utf8") > maxOutboundBufferedBytes
    ) {
      options.log.warn(
        { bufferedAmount: socket.bufferedAmount, limit: maxOutboundBufferedBytes },
        "Closing slow console WebSocket consumer before exceeding outbound buffer limit",
      );
      try {
        socket.close(4008, "Slow consumer");
      } catch {
        socket.terminate();
      }
      return false;
    }
    socket.send(serialized, (err) => {
      if (err) options.log.warn({ err }, "Console WebSocket send failed");
    });
    return true;
  };

  const MAX_PENDING_INIT_FRAMES = 64;
  const SHED_RECOVERY_CHECK_MS = 200;

  const scheduleShedRecovery = (conn: ActiveConsoleSocket): void => {
    if (conn.shedRecoveryTimer || conn.shedTopics.size === 0) return;
    conn.shedRecoveryTimer = setTimeout(() => {
      conn.shedRecoveryTimer = null;
      if (conn.socket.readyState !== WebSocket.OPEN || conn.shedTopics.size === 0) {
        conn.shedTopics.clear();
        return;
      }
      if (conn.socket.bufferedAmount > Math.floor(maxOutboundBufferedBytes / 4)) {
        scheduleShedRecovery(conn);
        return;
      }
      const pending = [...conn.shedTopics.entries()];
      conn.shedTopics.clear();
      for (const [topic, info] of pending) {
        if (!conn.topics.has(topic) || conn.initializingTopics.has(topic)) continue;
        sendJson(conn.socket, {
          type: "event",
          topic,
          ts: now(),
          data: {
            kind: "stream.gap",
            taskId: info.taskId,
            lastSeq: info.lastSeq,
          },
        });
      }
    }, SHED_RECOVERY_CHECK_MS);
    conn.shedRecoveryTimer.unref?.();
  };

  const sendTopicEvent = (
    conn: ActiveConsoleSocket,
    topic: string,
    ts: number,
    data: Record<string, unknown>,
    opts?: { readonly sheddable?: boolean },
  ): void => {
    if (!conn.topics.has(topic)) return;
    const initState = conn.initializingTopics.get(topic);
    if (initState) {
      let queue = conn.pendingInitFrames.get(topic);
      if (!queue) {
        queue = [];
        conn.pendingInitFrames.set(topic, queue);
      }
      if (queue.length >= MAX_PENDING_INIT_FRAMES) {
        initState.overflowed = true;
        if (opts?.sheddable) {
          // Drop incoming sheddable delta instead of evicting non-delta state frames.
          return;
        }
        const firstSheddableIdx = queue.findIndex((item) => item.sheddable);
        if (firstSheddableIdx >= 0) {
          queue.splice(firstSheddableIdx, 1);
        } else {
          queue.shift();
        }
      }
      queue.push({ ts, data, ...(opts?.sheddable ? { sheddable: true } : {}) });
      return;
    }
    const sent = sendJson(conn.socket, { type: "event", topic, ts, data }, opts);
    if (!sent && opts?.sheddable && conn.socket.readyState === WebSocket.OPEN) {
      const taskId = typeof data.taskId === "string" ? data.taskId : "";
      const seq = typeof data.seq === "number" ? data.seq : 0;
      if (taskId) {
        const prev = conn.shedTopics.get(topic);
        conn.shedTopics.set(topic, {
          taskId,
          lastSeq: Math.max(prev?.lastSeq ?? 0, seq),
        });
        scheduleShedRecovery(conn);
      }
    }
  };

  const beginTopicInit = (conn: ActiveConsoleSocket, topic: string): number => {
    const token = ++conn.nextInitToken;
    conn.initializingTopics.set(topic, { token, overflowed: false });
    conn.pendingInitFrames.delete(topic);
    return token;
  };

  const isTopicInitCurrent = (conn: ActiveConsoleSocket, topic: string, token: number): boolean =>
    conn.socket.readyState === WebSocket.OPEN &&
    conn.topics.has(topic) &&
    conn.initializingTopics.get(topic)?.token === token;

  const flushTopicInitBarrier = (
    conn: ActiveConsoleSocket,
    topic: string,
    token: number,
    replayTaskId: string | null,
    replayLastSeq: number,
  ): void => {
    const initState = conn.initializingTopics.get(topic);
    if (!initState || initState.token !== token) return;
    const overflowed = initState.overflowed;
    conn.initializingTopics.delete(topic);
    const queued = conn.pendingInitFrames.get(topic);
    conn.pendingInitFrames.delete(topic);
    if (!conn.topics.has(topic) || conn.socket.readyState !== WebSocket.OPEN) return;
    if (overflowed && replayTaskId) {
      const freshReplay = conn.tenant.consoleEvents.getTaskStreamReplay(replayTaskId, 0);
      if (freshReplay) {
        sendJson(conn.socket, {
          type: "event",
          topic,
          ts: now(),
          data: { kind: "stream.replay", ...freshReplay },
        });
        replayLastSeq = Math.max(replayLastSeq, freshReplay.lastSeq);
      } else {
        sendJson(conn.socket, {
          type: "event",
          topic,
          ts: now(),
          data: { kind: "stream.gap", taskId: replayTaskId, lastSeq: replayLastSeq + 1 },
        });
      }
    }
    if (!queued || queued.length === 0) return;
    for (const frame of queued) {
      const kind = frame.data.kind;
      const frameTaskId = typeof frame.data.taskId === "string" ? frame.data.taskId : "";
      const frameSeq = typeof frame.data.seq === "number" ? frame.data.seq : 0;
      if (
        (kind === "delta" || kind === "task.delta") &&
        replayTaskId &&
        frameTaskId === replayTaskId &&
        frameSeq > 0 &&
        frameSeq <= replayLastSeq
      ) {
        continue;
      }
      sendTopicEvent(
        conn,
        topic,
        frame.ts,
        frame.data,
        frame.sheddable ? { sheddable: true } : undefined,
      );
    }
  };

  const closeBySessionHash = (sessionIdHash: string, reason = "Session revoked"): void => {
    for (const conn of [...connections]) {
      if (conn.authMode !== "cookie" || conn.sessionIdHash !== sessionIdHash) continue;
      try {
        conn.socket.close(4401, reason);
      } catch {
        conn.socket.terminate();
      }
    }
  };

  const unsubscribeSessionRevoked = options.consoleSessions.onRevoked((idHash) => {
    closeBySessionHash(idHash, "Session revoked");
  });

  const isConnectionAuthorized = (conn: ActiveConsoleSocket): boolean => {
    if (conn.authMode === "cookie") {
      return Boolean(
        conn.sessionIdHash && options.consoleSessions.isSessionHashValid(conn.sessionIdHash),
      );
    }
    if (conn.authMode === "bearer") {
      const user = options.authenticator.authenticate(conn.authHeader);
      return Boolean(user && user.username === conn.username);
    }
    const user = options.authenticator.authenticate(undefined);
    return Boolean(user && user.username === conn.username);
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
      if (!isConnectionAuthorized(conn)) {
        options.log.info(
          { username: conn.username },
          "Closing console WebSocket with expired/revoked auth",
        );
        try {
          conn.socket.close(4401, "Session expired");
        } catch {
          conn.socket.terminate();
        }
        continue;
      }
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

  const isAllowedOrigin = (request: IncomingMessage, hasAuthHeader: boolean): boolean => {
    const origin = firstHeaderValue(request.headers.origin);
    // Non-browser clients explicitly presenting Authorization header may omit Origin.
    if (!origin) return hasAuthHeader;
    const normalizedOrigin = normalizeOrigin(origin);
    if (!normalizedOrigin) return false;
    if (allowedOrigins.has(normalizedOrigin)) return true;

    const trustProxy = Boolean(options.trustProxy);
    const forwardedProto = trustProxy
      ? firstHeaderValue(request.headers["x-forwarded-proto"])?.toLowerCase()
      : undefined;
    const expectedProto =
      forwardedProto === "https" || forwardedProto === "http"
        ? `${forwardedProto}:`
        : (request.socket as TLSSocket | undefined)?.encrypted
          ? "https:"
          : "http:";
    const forwardedHost = trustProxy
      ? firstHeaderValue(request.headers["x-forwarded-host"])
      : undefined;
    const expectedHost = forwardedHost || firstHeaderValue(request.headers.host);
    if (!expectedHost) return false;
    const expectedOrigin = normalizeOrigin(`${expectedProto}//${expectedHost}`);
    return expectedOrigin !== null && normalizedOrigin === expectedOrigin;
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
        const taskClientId = resolveTaskClientId(event.task);
        const taskConvId = resolveTaskConvId(event.task);
        const convTopic =
          taskClientId && taskConvId ? makeConvTopic(taskClientId, taskConvId) : null;
        if (event.kind === "delta") {
          if (conn.topics.has(taskTopic)) {
            sendTopicEvent(
              conn,
              taskTopic,
              event.ts,
              {
                kind: "delta",
                taskId: event.taskId,
                ...(event.seq !== undefined ? { seq: event.seq } : {}),
                delta: event.delta,
              },
              { sheddable: true },
            );
          }
          if (convTopic && conn.topics.has(convTopic)) {
            sendTopicEvent(
              conn,
              convTopic,
              event.ts,
              {
                kind: "task.delta",
                taskId: event.taskId,
                ...(event.seq !== undefined ? { seq: event.seq } : {}),
                delta: event.delta,
              },
              { sheddable: true },
            );
          }
          return;
        }
        // Deliver topic-scoped stream.gap + task frames BEFORE the global `tasks` broadcast so
        // clients never close their task stream on a global terminal event before receiving gap/replay.
        if (conn.topics.has(taskTopic)) {
          const shed = conn.shedTopics.get(taskTopic);
          if (shed && shed.taskId === event.taskId) {
            conn.shedTopics.delete(taskTopic);
            sendTopicEvent(conn, taskTopic, event.ts, {
              kind: "stream.gap",
              taskId: shed.taskId,
              lastSeq: shed.lastSeq,
            });
          }
          sendTopicEvent(conn, taskTopic, event.ts, { kind: "task", task: event.task });
        }
        if (convTopic && conn.topics.has(convTopic)) {
          const shed = conn.shedTopics.get(convTopic);
          if (shed && shed.taskId === event.taskId) {
            conn.shedTopics.delete(convTopic);
            sendTopicEvent(conn, convTopic, event.ts, {
              kind: "stream.gap",
              taskId: shed.taskId,
              lastSeq: shed.lastSeq,
            });
          }
          sendTopicEvent(conn, convTopic, event.ts, {
            kind: "task",
            eventKind: event.kind,
            task: event.task,
          });
        }
        if (conn.topics.has("tasks")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "tasks",
            ts: event.ts,
            data: { kind: event.kind, task: event.task },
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
            data: { kind: "job", job: summarizeEvalJob(ev.job) },
          });
        }
        if (conn.topics.has(evalTopic)) {
          sendJson(conn.socket, {
            type: "event",
            topic: evalTopic,
            ts: event.ts,
            data:
              ev.type === "job"
                ? { kind: "job", job: summarizeEvalJob(ev.job) }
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
        if (event.statusChanged && conn.topics.has("live-runs:status")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "live-runs:status",
            ts: event.ts,
            data: { kind: "updated", run: toLiveRunStatusSummary(event.run) },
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
        if (event.run.clientId && event.run.conversationId) {
          const convTopic = makeConvTopic(event.run.clientId, event.run.conversationId);
          if (conn.topics.has(convTopic)) {
            sendTopicEvent(conn, convTopic, event.ts, {
              kind: "live_run.updated",
              run: event.run,
              ...(event.step ? { step: event.step } : {}),
            });
          }
        }
        return;
      }
      case "live_run.removed": {
        const removedData = {
          kind: "removed",
          runId: event.runId,
          ...(event.clientId ? { clientId: event.clientId } : {}),
          conversationId: event.conversationId,
          finalizedTrajectoryId: event.finalizedTrajectoryId,
          ...(event.reason ? { reason: event.reason } : {}),
        };
        if (conn.topics.has("live-runs")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "live-runs",
            ts: event.ts,
            data: removedData,
          });
        }
        if (conn.topics.has("live-runs:status")) {
          sendJson(conn.socket, {
            type: "event",
            topic: "live-runs:status",
            ts: event.ts,
            data: removedData,
          });
        }
        const runTopic = `live-run:${event.runId}`;
        if (conn.topics.has(runTopic)) {
          sendJson(conn.socket, {
            type: "event",
            topic: runTopic,
            ts: event.ts,
            data: removedData,
          });
        }
        if (event.clientId && event.conversationId) {
          const convTopic = makeConvTopic(event.clientId, event.conversationId);
          if (conn.topics.has(convTopic)) {
            sendTopicEvent(conn, convTopic, event.ts, {
              ...removedData,
              kind: "live_run.removed",
            });
          }
        }
      }
    }
  };

  const handleConnection = (
    socket: WebSocket,
    auth: {
      readonly user: AuthUser;
      readonly authMode: ConsoleWsAuthMode;
      readonly sessionIdHash?: string;
      readonly authHeader?: string;
    },
  ): void => {
    const { user } = auth;
    const tenant = options.tenantFor(user);
    const conn: ActiveConsoleSocket = {
      socket,
      username: user.username,
      authMode: auth.authMode,
      ...(auth.sessionIdHash ? { sessionIdHash: auth.sessionIdHash } : {}),
      ...(auth.authHeader ? { authHeader: auth.authHeader } : {}),
      tenant,
      topics: new Set(),
      initializingTopics: new Map(),
      nextInitToken: 0,
      pendingInitFrames: new Map(),
      shedTopics: new Map(),
      shedRecoveryTimer: null,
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
      capabilities: [...CONSOLE_WS_CAPABILITIES],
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
        if (!isConnectionAuthorized(conn)) {
          try {
            socket.close(4401, "Session expired");
          } catch {
            socket.terminate();
          }
          return;
        }
        const newlyAdded: string[] = [];
        for (const topic of msg.topics) {
          if (conn.topics.has(topic)) continue;
          if (conn.topics.size >= MAX_TOPICS_PER_CLIENT) break;
          conn.topics.add(topic);
          newlyAdded.push(topic);
        }
        updateLiveWatchState(conn);
        sendJson(socket, {
          type: "subscribed",
          topics: msg.topics.filter((topic) => conn.topics.has(topic)),
        });
        // Push initial live-run snapshots immediately when subscribing to live topics.
        if (newlyAdded.includes("live-runs")) {
          sendJson(socket, {
            type: "event",
            topic: "live-runs",
            ts: now(),
            data: { kind: "snapshot", items: tenant.consoleEvents.listLiveRuns() },
          });
        }
        if (newlyAdded.includes("live-runs:status")) {
          sendJson(socket, {
            type: "event",
            topic: "live-runs:status",
            ts: now(),
            data: { kind: "snapshot", items: tenant.consoleEvents.listActiveLiveRunStatuses() },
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
          } else if (topic.startsWith("task:")) {
            const taskId = topic.slice("task:".length);
            const cursor = msg.cursors?.[topic];
            const initToken = beginTopicInit(conn, topic);
            void tenant.remote
              .get(taskId)
              .then((task) => {
                if (!isTopicInitCurrent(conn, topic, initToken)) return;
                if (!task) {
                  conn.initializingTopics.delete(topic);
                  conn.pendingInitFrames.delete(topic);
                  return;
                }
                const replay = tenant.consoleEvents.getTaskStreamReplay(taskId, cursor);
                sendJson(socket, {
                  type: "event",
                  topic,
                  ts: now(),
                  data: { kind: "task", task },
                });
                if (replay) {
                  sendJson(socket, {
                    type: "event",
                    topic,
                    ts: now(),
                    data: { kind: "stream.replay", ...replay },
                  });
                }
                flushTopicInitBarrier(conn, topic, initToken, taskId, replay?.lastSeq ?? 0);
              })
              .catch(() => {
                flushTopicInitBarrier(conn, topic, initToken, null, 0);
              });
          } else if (topic.startsWith("conv:")) {
            const parsedConv = parseConvTopic(topic);
            if (!parsedConv) continue;
            const initToken = beginTopicInit(conn, topic);
            void tenant.remote
              .page({
                clientId: parsedConv.clientId,
                convId: parsedConv.convId,
                limit: 100,
                group: "active",
              })
              .then((page) => {
                if (!isTopicInitCurrent(conn, topic, initToken)) return;
                const activeTask = pickPrimaryActiveTask(page.tasks, parsedConv.convId);
                const activeLiveRun = tenant.consoleEvents.findActiveLiveRunForConversation(
                  parsedConv.clientId,
                  parsedConv.convId,
                );
                // Always initialize conv:* with an authoritative snapshot (afterSeq = 0) so a
                // previous task's numeric seq cursor can never skip the leading frames of a new task.
                const taskStreamReplay = activeTask
                  ? tenant.consoleEvents.getTaskStreamReplay(activeTask.taskId, 0)
                  : null;
                sendJson(socket, {
                  type: "event",
                  topic,
                  ts: now(),
                  data: {
                    kind: "conv.snapshot",
                    clientId: parsedConv.clientId,
                    convId: parsedConv.convId,
                    activeTask,
                    activeLiveRun,
                    taskStreamReplay,
                  },
                });
                flushTopicInitBarrier(
                  conn,
                  topic,
                  initToken,
                  activeTask?.taskId ?? null,
                  taskStreamReplay?.lastSeq ?? 0,
                );
              })
              .catch(() => {
                flushTopicInitBarrier(conn, topic, initToken, null, 0);
              });
          } else if (topic.startsWith("eval:")) {
            const jobId = topic.slice("eval:".length);
            void tenant.evalJobs
              .getJob(jobId)
              .then((job) => {
                if (!job || socket.readyState !== WebSocket.OPEN || !conn.topics.has(topic)) {
                  return;
                }
                // Send compact summary snapshot over shared WS; full logs/cases are fetched via HTTP
                // and streamed incrementally via eval.log / eval.case events.
                sendJson(socket, {
                  type: "event",
                  topic,
                  ts: now(),
                  data: { kind: "job", job: summarizeEvalJob(job) },
                });
              })
              .catch(() => undefined);
          }
        }
        return;
      }
      if (msg.type === "resync") {
        if (!conn.topics.has(msg.topic)) return;
        const isTaskTopic = msg.topic.startsWith("task:");
        const parsedConv = isTaskTopic ? null : parseConvTopic(msg.topic);
        if (!isTaskTopic && !parsedConv) return;
        const targetTaskId = isTaskTopic ? msg.topic.slice("task:".length) : msg.taskId || "";
        if (!targetTaskId) return;
        conn.shedTopics.delete(msg.topic);

        const deliverResync = () => {
          if (socket.readyState !== WebSocket.OPEN || !conn.topics.has(msg.topic)) return;
          const alreadyInit = conn.initializingTopics.has(msg.topic);
          const initToken = alreadyInit ? null : beginTopicInit(conn, msg.topic);
          const replay = tenant.consoleEvents.getTaskStreamReplay(
            targetTaskId,
            msg.forceSnapshot ? 0 : msg.afterSeq,
          );
          if (replay) {
            sendJson(socket, {
              type: "event",
              topic: msg.topic,
              ts: now(),
              data: { kind: "stream.replay", ...replay },
            });
          }
          if (initToken !== null) {
            flushTopicInitBarrier(conn, msg.topic, initToken, targetTaskId, replay?.lastSeq ?? 0);
          }
        };

        if (isTaskTopic) {
          deliverResync();
          return;
        }
        // Verify task ownership for conv:* resync requests so arbitrary taskIds cannot be queried.
        void tenant.remote
          .get(targetTaskId)
          .then((task) => {
            if (!task || !parsedConv) return;
            if (
              resolveTaskClientId(task) !== parsedConv.clientId ||
              resolveTaskConvId(task) !== parsedConv.convId
            ) {
              return;
            }
            deliverResync();
          })
          .catch(() => undefined);
        return;
      }
      if (msg.type === "unsubscribe") {
        for (const topic of msg.topics) {
          conn.topics.delete(topic);
          conn.initializingTopics.delete(topic);
          conn.pendingInitFrames.delete(topic);
          conn.shedTopics.delete(topic);
        }
        updateLiveWatchState(conn);
      }
    });

    socket.on("close", () => {
      connections.delete(conn);
      unsubscribe();
      if (conn.shedRecoveryTimer) {
        clearTimeout(conn.shedRecoveryTimer);
        conn.shedRecoveryTimer = null;
      }
      conn.topics.clear();
      conn.initializingTopics.clear();
      conn.pendingInitFrames.clear();
      conn.shedTopics.clear();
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
    if (!isAllowedOrigin(request, hasAuthHeader)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    let auth: {
      readonly user: AuthUser;
      readonly authMode: ConsoleWsAuthMode;
      readonly sessionIdHash?: string;
      readonly authHeader?: string;
    } | null = null;
    if (request.headers.authorization) {
      const user = options.authenticator.authenticate(request.headers.authorization);
      if (user) {
        auth = {
          user,
          authMode: "bearer",
          authHeader: request.headers.authorization,
        };
      }
    } else {
      const cookieAuth = options.consoleSessions.resolveUserFromCookieHeader(
        request.headers.cookie,
      );
      if (cookieAuth) {
        auth = {
          user: cookieAuth.user,
          authMode: "cookie",
          sessionIdHash: cookieAuth.session.idHash,
        };
      } else {
        const devUser = options.authenticator.authenticate(undefined);
        if (devUser) {
          auth = { user: devUser, authMode: "dev" };
        }
      }
    }
    if (!auth) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (
      connections.size >= MAX_TOTAL_CONNECTIONS ||
      (tenantConnectionCounts.get(auth.user.username) ?? 0) >= MAX_CONNECTIONS_PER_TENANT
    ) {
      socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const verifiedAuth = auth;
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleConnection(ws, verifiedAuth);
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
      unsubscribeSessionRevoked();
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
