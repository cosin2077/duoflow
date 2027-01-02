import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyBaseLogger } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Authenticator, AuthUser } from "../auth/auth-tenant.js";
import { LiveTelemetryEventSchema, RemoteEndpointSchema } from "../http/contracts.js";
import type { TenantModules } from "../http/route-context.js";
import { AppError, errorMessage } from "../shared/errors.js";
import { SERVER_VERSION } from "../version.js";

const TICKET_TTL_MS = 30_000;
const TICKET_MAX_PENDING = 1024;
const DEFAULT_HEARTBEAT_MS = 18_000;
const DEFAULT_ZOMBIE_TIMEOUT_MS = 45_000;
const MAX_WS_PAYLOAD_BYTES = 2 * 1024 * 1024;

const NonEmptyIdSchema = z.string().trim().min(1).max(200);

const WsClientMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("client.hello"),
      requestId: NonEmptyIdSchema.optional(),
      clientId: NonEmptyIdSchema,
      clientName: z.string().max(200).default(""),
      endpoints: z.array(RemoteEndpointSchema).max(100),
    })
    .strict(),
  z
    .object({
      type: z.literal("endpoint.upsert"),
      requestId: NonEmptyIdSchema.optional(),
      endpoint: RemoteEndpointSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("endpoint.remove"),
      requestId: NonEmptyIdSchema.optional(),
      clientId: NonEmptyIdSchema,
      tabId: NonEmptyIdSchema.optional(),
      documentId: NonEmptyIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.open"),
      requestId: NonEmptyIdSchema,
      taskId: NonEmptyIdSchema,
      claimToken: z.string().min(1).max(512),
      endpoint: RemoteEndpointSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.handoff"),
      requestId: NonEmptyIdSchema,
      taskId: NonEmptyIdSchema,
      endpoint: RemoteEndpointSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.accept"),
      requestId: NonEmptyIdSchema,
      taskId: NonEmptyIdSchema,
      claimToken: z.string().min(1).max(512),
      clientId: NonEmptyIdSchema,
      tabId: NonEmptyIdSchema,
      documentId: NonEmptyIdSchema,
      convId: NonEmptyIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.navigate"),
      requestId: NonEmptyIdSchema,
      taskId: NonEmptyIdSchema,
      executionToken: z.string().min(1).max(512),
      url: z.string().url().max(4_096),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.resume"),
      requestId: NonEmptyIdSchema,
      taskId: NonEmptyIdSchema,
      executionToken: z.string().min(1).max(512),
      endpoint: RemoteEndpointSchema,
      convId: NonEmptyIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.event"),
      requestId: NonEmptyIdSchema.optional(),
      taskId: NonEmptyIdSchema,
      executionToken: z.string().min(1).max(512),
      sequence: z.number().int().positive(),
      eventType: z.enum(["queued", "running", "completed", "failed", "cancelled", "uncertain"]),
      result: z
        .string()
        .max(64 * 1024)
        .default(""),
      error: z
        .string()
        .max(64 * 1024)
        .default(""),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.delta"),
      taskId: NonEmptyIdSchema,
      executionToken: z.string().min(1).max(512),
      kind: z.enum(["text", "thinking", "tool", "status"]),
      text: z
        .string()
        .max(16 * 1024)
        .optional(),
      detail: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("rpc.result"),
      requestId: NonEmptyIdSchema,
      ok: z.boolean(),
      data: z.record(z.string(), z.unknown()).optional(),
      code: z.string().optional(),
      error: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("telemetry.events"),
      events: z.array(LiveTelemetryEventSchema).min(1).max(50),
    })
    .strict(),
  z
    .object({
      type: z.literal("ping"),
      ts: z.number().int().nonnegative().optional(),
    })
    .strict(),
]);

export interface RemoteWsGatewayOptions {
  readonly apiMount: string;
  readonly authenticator: Authenticator;
  readonly tenantFor: (user: AuthUser) => TenantModules;
  readonly log: FastifyBaseLogger;
  readonly corsOrigins?: readonly string[];
  readonly now?: () => number;
  readonly heartbeatMs?: number;
  readonly zombieTimeoutMs?: number;
  readonly isTelemetryWatched?: (username: string) => boolean;
}

export type RemoteWsRpcMethod =
  | "conversations.list"
  | "conversations.get"
  | "conversations.message.get"
  | "conversations.create"
  | "conversations.rename"
  | "conversations.delete"
  | "conversations.select"
  | "tabs.open"
  | "tabs.close"
  | "tabs.navigate"
  | "tabs.screenshot"
  | "tabs.content"
  | "tabs.eval"
  | "tabs.snapshot"
  | "tabs.act"
  | "tabs.wait"
  | "tabs.batch"
  | "tabs.history"
  | "tabs.network"
  | "tabs.console";

export interface RemoteWsGateway {
  readonly wsPath: string;
  issueTicket(user: AuthUser): { ticket: string; expiresAt: number };
  callClientRpc(
    username: string,
    clientId: string,
    method: RemoteWsRpcMethod,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>>;
  setTelemetryWatch(username: string, enabled: boolean): void;
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  shutdown(): void;
}

interface ActiveWsClient {
  readonly socket: WebSocket;
  readonly username: string;
  readonly tenant: TenantModules;
  clientId: string | undefined;
  clientName: string;
  lastSeenAt: number;
}

export function createRemoteWsGateway(options: RemoteWsGatewayOptions): RemoteWsGateway {
  const now = options.now ?? (() => Date.now());
  const heartbeatMs = Math.max(100, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  const zombieTimeoutMs = Math.max(
    heartbeatMs * 2,
    options.zombieTimeoutMs ?? DEFAULT_ZOMBIE_TIMEOUT_MS,
  );
  const wsPath = `${options.apiMount}/remote-control/ws`;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  const tickets = new Map<string, { user: AuthUser; expiresAt: number }>();
  const activeClients = new Map<string, ActiveWsClient>();
  const allConnections = new Set<ActiveWsClient>();
  const pendingRpc = new Map<
    string,
    {
      socket: WebSocket;
      resolve: (data: Record<string, unknown>) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const sweepTimer = setInterval(() => {
    const timestamp = now();
    for (const conn of allConnections) {
      if (conn.socket.readyState !== WebSocket.OPEN) continue;
      const idleMs = timestamp - conn.lastSeenAt;
      if (idleMs > zombieTimeoutMs) {
        options.log.warn(
          { clientId: conn.clientId, idleMs },
          "Terminating unresponsive remote WebSocket client",
        );
        conn.socket.terminate();
        continue;
      }
      if (idleMs >= heartbeatMs) {
        try {
          conn.socket.ping();
        } catch {
          // Ignore transient ping errors; next sweep terminates dead sockets.
        }
      }
    }
  }, heartbeatMs);
  sweepTimer.unref?.();

  const clientKey = (username: string, clientId: string) => `${username}\0${clientId}`;

  const pruneTickets = (timestamp: number): void => {
    for (const [ticket, entry] of tickets) {
      if (entry.expiresAt <= timestamp) tickets.delete(ticket);
    }
  };

  const issueTicket = (user: AuthUser): { ticket: string; expiresAt: number } => {
    const timestamp = now();
    pruneTickets(timestamp);
    if (tickets.size >= TICKET_MAX_PENDING) {
      const oldest = tickets.keys().next().value;
      if (oldest !== undefined) tickets.delete(oldest);
    }
    const ticket = `wst_${crypto.randomBytes(24).toString("base64url")}`;
    const expiresAt = timestamp + TICKET_TTL_MS;
    tickets.set(ticket, { user, expiresAt });
    return { ticket, expiresAt };
  };

  const consumeTicket = (ticket: string): AuthUser | null => {
    const timestamp = now();
    pruneTickets(timestamp);
    const entry = tickets.get(ticket);
    if (!entry) return null;
    tickets.delete(ticket);
    return entry.expiresAt > timestamp ? entry.user : null;
  };

  const sendJson = (socket: WebSocket, payload: unknown): void => {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload), (err) => {
      if (err) options.log.warn({ err }, "Remote WebSocket send failed");
    });
  };

  const bindClient = (conn: ActiveWsClient, username: string, nextClientId: string): void => {
    if (conn.clientId && conn.clientId !== nextClientId) {
      const prevKey = clientKey(username, conn.clientId);
      if (activeClients.get(prevKey) === conn) {
        activeClients.delete(prevKey);
      }
    }
    const key = clientKey(username, nextClientId);
    const existing = activeClients.get(key);
    if (existing && existing !== conn) {
      existing.socket.close(4000, "Replaced by newer connection");
    }
    conn.clientId = nextClientId;
    activeClients.set(key, conn);
  };

  const dispatchPending = async (conn: ActiveWsClient, clientId: string): Promise<void> => {
    if (conn.socket.readyState !== WebSocket.OPEN) return;
    const claimed = await conn.tenant.remote.claimForClient(clientId);
    for (const item of claimed) {
      sendJson(conn.socket, {
        type: "task.dispatch",
        task: item.task,
        claimToken: item.claimToken,
      });
    }
    const cancels = await conn.tenant.remote.cancelCommandsForClient(clientId);
    for (const cmd of cancels) {
      sendJson(conn.socket, {
        type: "task.cancel",
        taskId: cmd.taskId,
        executionToken: cmd.executionToken,
        tabId: cmd.tabId,
      });
    }
  };

  const handleConnection = (socket: WebSocket, user: AuthUser): void => {
    const tenant = options.tenantFor(user);
    const conn: ActiveWsClient = {
      socket,
      username: user.username,
      tenant,
      clientId: undefined,
      clientName: "",
      lastSeenAt: now(),
    };
    allConnections.add(conn);

    socket.on("error", (err) => {
      options.log.warn({ err, clientId: conn.clientId }, "Remote WebSocket socket error");
    });

    socket.on("pong", () => {
      conn.lastSeenAt = now();
      if (conn.clientId) tenant.remote.touchClient(conn.clientId);
    });

    sendJson(socket, {
      type: "server.welcome",
      heartbeatMs,
      serverVersion: SERVER_VERSION,
    });

    const unsubscribe = tenant.remote.subscribe((event) => {
      if (!conn.clientId || event.type === "clients.changed") return;
      const matchesConnClient =
        !event.task.resolvedClientId || event.task.resolvedClientId === conn.clientId;
      if (
        event.type === "task.created" ||
        (event.type === "task.updated" &&
          ((event.task.status === "queued" && !event.task.blockedReason) ||
            (matchesConnClient &&
              (event.task.status === "running" || event.task.finishedAt !== null))))
      ) {
        void dispatchPending(conn, conn.clientId).catch((error: unknown) => {
          options.log.warn({ err: error }, "WS remote task dispatch failed");
        });
      } else if (event.type === "task.cancel_requested") {
        if (event.task.resolvedClientId && event.task.resolvedClientId !== conn.clientId) return;
        sendJson(socket, {
          type: "task.cancel",
          taskId: event.cancelCommand.taskId,
          executionToken: event.cancelCommand.executionToken,
          tabId: event.cancelCommand.tabId,
        });
      }
    });

    socket.on("message", (raw) => {
      conn.lastSeenAt = now();
      void (async () => {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
        } catch {
          return;
        }
        const parsed = WsClientMessageSchema.safeParse(parsedJson);
        if (!parsed.success) {
          const maybeReqId =
            parsedJson !== null &&
            typeof parsedJson === "object" &&
            "requestId" in parsedJson &&
            typeof (parsedJson as { requestId?: unknown }).requestId === "string"
              ? (parsedJson as { requestId: string }).requestId
              : undefined;
          if (maybeReqId) {
            sendJson(socket, {
              type: "ack",
              requestId: maybeReqId,
              ok: false,
              code: "REMOTE_INVALID_INPUT",
              error: "WebSocket 消息格式无效",
            });
          }
          return;
        }
        const msg = parsed.data;
        const replyOk = (requestId: string | undefined, data?: Record<string, unknown>) => {
          if (!requestId) return;
          sendJson(socket, { type: "ack", requestId, ok: true, ...(data ? { data } : {}) });
        };
        const replyErr = (requestId: string | undefined, error: unknown) => {
          if (!requestId) return;
          const code = error instanceof AppError ? error.code : "REMOTE_WS_ERROR";
          sendJson(socket, {
            type: "ack",
            requestId,
            ok: false,
            code,
            error: errorMessage(error),
          });
        };

        try {
          switch (msg.type) {
            case "ping": {
              if (conn.clientId) tenant.remote.touchClient(conn.clientId);
              sendJson(socket, { type: "pong", ...(msg.ts === undefined ? {} : { ts: msg.ts }) });
              return;
            }
            case "client.hello": {
              bindClient(conn, user.username, msg.clientId);
              if (msg.clientName) conn.clientName = msg.clientName;
              await tenant.remote.replaceClientEndpoints(
                msg.clientId,
                msg.endpoints,
                msg.clientName,
              );
              replyOk(msg.requestId, { clientId: msg.clientId, count: msg.endpoints.length });
              if (options.isTelemetryWatched?.(user.username)) {
                sendJson(socket, { type: "telemetry.watch", enabled: true });
              }
              await dispatchPending(conn, msg.clientId);
              return;
            }
            case "endpoint.upsert": {
              if (conn.clientId && msg.endpoint.clientId !== conn.clientId) {
                throw new AppError(
                  403,
                  "REMOTE_CLIENT_MISMATCH",
                  "endpoint.clientId 与当前连接不匹配",
                );
              }
              if (!conn.clientId) {
                bindClient(conn, user.username, msg.endpoint.clientId);
                if (options.isTelemetryWatched?.(user.username)) {
                  sendJson(socket, { type: "telemetry.watch", enabled: true });
                }
              }
              if (msg.endpoint.clientName) conn.clientName = msg.endpoint.clientName;
              await tenant.remote.upsertEndpoint(msg.endpoint);
              replyOk(msg.requestId);
              await dispatchPending(conn, msg.endpoint.clientId);
              return;
            }
            case "endpoint.remove": {
              if (conn.clientId && msg.clientId !== conn.clientId) {
                throw new AppError(
                  403,
                  "REMOTE_CLIENT_MISMATCH",
                  "endpoint.clientId 与当前连接不匹配",
                );
              }
              await tenant.remote.disconnect(msg.clientId, msg.tabId, msg.documentId);
              replyOk(msg.requestId);
              return;
            }
            case "task.open": {
              const result = await tenant.remote.open(msg.taskId, msg.claimToken, msg.endpoint);
              replyOk(msg.requestId, result);
              return;
            }
            case "task.handoff": {
              const result = await tenant.remote.handoff(msg.taskId, msg.endpoint);
              replyOk(msg.requestId, result);
              return;
            }
            case "task.accept": {
              const result = await tenant.remote.accept(msg.taskId, msg.claimToken, {
                clientId: msg.clientId,
                tabId: msg.tabId,
                documentId: msg.documentId,
                convId: msg.convId,
              });
              replyOk(msg.requestId, result);
              return;
            }
            case "task.navigate": {
              const task = await tenant.remote.navigate(msg.taskId, msg.executionToken, msg.url);
              replyOk(msg.requestId, { task });
              return;
            }
            case "task.resume": {
              const task = await tenant.remote.resume(
                msg.taskId,
                msg.executionToken,
                msg.endpoint,
                msg.convId,
              );
              replyOk(msg.requestId, { task });
              return;
            }
            case "task.event": {
              const result = await tenant.remote.transition(msg.taskId, msg.executionToken, {
                sequence: msg.sequence,
                type: msg.eventType,
                result: msg.result,
                error: msg.error,
              });
              replyOk(msg.requestId, result);
              return;
            }
            case "task.delta": {
              await tenant.remote.emitDelta(msg.taskId, msg.executionToken, {
                kind: msg.kind,
                ...(msg.text === undefined ? {} : { text: msg.text }),
                ...(msg.detail === undefined ? {} : { detail: msg.detail }),
              });
              return;
            }
            case "rpc.result": {
              const pending = pendingRpc.get(msg.requestId);
              if (!pending || pending.socket !== socket) return;
              pendingRpc.delete(msg.requestId);
              clearTimeout(pending.timer);
              if (msg.ok) {
                pending.resolve(msg.data ?? {});
              } else {
                pending.reject(
                  new AppError(
                    400,
                    msg.code ?? "REMOTE_RPC_FAILED",
                    msg.error ?? "Client RPC 调用失败",
                  ),
                );
              }
              return;
            }
            case "telemetry.events": {
              if (!conn.clientId) return;
              tenant.consoleEvents.ingestLiveTelemetry(
                conn.clientId,
                conn.clientName || conn.clientId,
                msg.events,
              );
              return;
            }
          }
        } catch (error) {
          const reqId = "requestId" in msg ? msg.requestId : undefined;
          replyErr(reqId, error);
        }
      })();
    });

    socket.on("close", (code) => {
      allConnections.delete(conn);
      unsubscribe();
      for (const [id, pending] of pendingRpc) {
        if (pending.socket !== socket) continue;
        clearTimeout(pending.timer);
        pendingRpc.delete(id);
        pending.reject(
          new AppError(502, "REMOTE_CLIENT_DISCONNECTED", "目标客户端 WebSocket 连接已断开"),
        );
      }
      if (!conn.clientId) return;
      const key = clientKey(user.username, conn.clientId);
      if (activeClients.get(key) === conn) {
        activeClients.delete(key);
        tenant.consoleEvents.markClientDisconnected(conn.clientId);
        // Only clean up immediately on explicit normal close (1000/1005); abnormal drops (e.g. MV3 Worker restart 1006)
        // rely on the 90s endpoint TTL so in-flight tasks can recover when the Worker reconnects.
        if (code === 1000 || code === 1005) {
          void tenant.remote.disconnect(conn.clientId).catch(() => undefined);
        }
      }
    });
  };

  const isAllowedWsOrigin = (origin: string, hostHeader: string | undefined): boolean => {
    if (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://")) {
      return true;
    }
    if (options.corsOrigins?.includes(origin)) return true;
    if (hostHeader) {
      try {
        const parsed = new URL(origin);
        if (parsed.host === hostHeader) return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const parsedUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (parsedUrl.pathname !== wsPath) {
      socket.destroy();
      return;
    }
    const origin = request.headers.origin;
    if (origin && !isAllowedWsOrigin(origin, request.headers.host)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const ticket = parsedUrl.searchParams.get("ticket") ?? "";
    const user =
      options.authenticator.authenticate(request.headers.authorization) ??
      (ticket ? consumeTicket(ticket) : null);
    if (!user) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleConnection(ws, user);
    });
  };

  const callClientRpc = (
    username: string,
    clientId: string,
    method: RemoteWsRpcMethod,
    params: Record<string, unknown>,
    timeoutMs = 10_000,
  ): Promise<Record<string, unknown>> => {
    const conn = activeClients.get(clientKey(username, clientId));
    if (!conn || conn.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new AppError(404, "REMOTE_CLIENT_OFFLINE", "目标客户端未建立 WebSocket 连接"),
      );
    }
    const requestId = `rpc_${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(requestId);
        reject(new AppError(504, "REMOTE_RPC_TIMEOUT", "等待客户端响应超时"));
      }, timeoutMs);
      pendingRpc.set(requestId, { socket: conn.socket, resolve, reject, timer });
      try {
        sendJson(conn.socket, {
          type: "rpc.call",
          requestId,
          method,
          params,
        });
      } catch (error) {
        clearTimeout(timer);
        pendingRpc.delete(requestId);
        reject(error instanceof Error ? error : new Error("WebSocket RPC send failed"));
      }
    });
  };

  const setTelemetryWatch = (username: string, enabled: boolean): void => {
    for (const conn of allConnections) {
      if (conn.username !== username || !conn.clientId) continue;
      sendJson(conn.socket, { type: "telemetry.watch", enabled });
    }
  };

  const shutdown = (): void => {
    clearInterval(sweepTimer);
    for (const [id, pending] of pendingRpc) {
      clearTimeout(pending.timer);
      pending.reject(new AppError(503, "SERVER_DRAINING", "Server 正在停止"));
      pendingRpc.delete(id);
    }
    for (const conn of allConnections) {
      conn.socket.close(1001, "Server shutting down");
    }
    allConnections.clear();
    activeClients.clear();
    tickets.clear();
    wss.close();
  };

  return { wsPath, issueTicket, callClientRpc, setTelemetryWatch, handleUpgrade, shutdown };
}
