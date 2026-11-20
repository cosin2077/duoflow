import {
  type RemoteEndpoint,
  RemoteEndpointSchema,
  RemotePublicTaskSchema,
  type RemoteTask,
  RemoteTaskSchema,
  RemoteWsServerMessageSchema,
  RemoteWsTicketResponseSchema,
} from "@web-assist/contracts";

import { serverRequestHeaders } from "../server/client";
import { serverApiUrl } from "../server/types";
import {
  RemoteControlClient,
  type RemoteControlClientOptions,
  type ResolvedRemoteTarget,
} from "./client";

type EventType = "running" | "completed" | "failed" | "cancelled" | "uncertain";

const DETERMINISTIC_PREPARE_FAILURES = [
  /does not belong to the current registered Tab document/,
  /no longer matches the current Tab document/,
  /does not match the endpoint that claimed it/,
  /host does not match the registered Tab/,
  /origin does not match tab\.open_run target/,
  /only supports HTTP\(S\) URLs/,
  /rejects URLs with embedded credentials/,
];

function isDeterministicPrepareFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return DETERMINISTIC_PREPARE_FAILURES.some((pattern) => pattern.test(message));
}

function withoutOpeningMarker(endpoint: RemoteEndpoint): RemoteEndpoint {
  const url = new URL(endpoint.tab.url);
  const marker = url.hash.match(/(?:^#|&)_wa_remote_task=[A-Za-z0-9_-]{1,200}(?:&|$)/u);
  if (!marker) return endpoint;
  const hash = url.hash
    .slice(1)
    .split("&")
    .filter((part) => !part.startsWith("_wa_remote_task="));
  url.hash = hash.length ? hash.join("&") : "";
  return { ...endpoint, tab: { ...endpoint.tab, url: url.href } };
}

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

export interface RemoteControlWsClientOptions extends RemoteControlClientOptions {
  readonly createWebSocket?: WebSocketFactory;
  readonly clientName?: () => Promise<string>;
  readonly handleRpc?: (
    method: "conversations.list" | "conversations.get",
    params: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

const WS_OPEN = 1;
const DEFAULT_HEARTBEAT_MS = 25_000;
const REQUEST_TIMEOUT_MS = 8_000;

export class RemoteControlWsClient {
  private readonly httpFallback: RemoteControlClient;
  private readonly wsFactory: WebSocketFactory;
  private readonly lifecycle = new AbortController();
  private readonly seen = new Set<string>();
  private readonly opened = new Set<string>();
  private readonly active = new Map<
    string,
    { executionToken: string; controller?: AbortController }
  >();
  private readonly sequences = new Map<string, number>();
  private readonly eventQueues = new Map<string, Promise<void>>();
  private readonly pendingRequests = new Map<
    string,
    {
      resolve: (data: Record<string, unknown> | undefined) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private socket: WebSocketLike | undefined;
  private connectingPromise: Promise<boolean> | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectFailures = 0;

  constructor(private readonly options: RemoteControlWsClientOptions) {
    this.httpFallback = new RemoteControlClient({
      ...options,
      continuousPolling: false,
    });
    this.wsFactory =
      options.createWebSocket ??
      ((url: string) => {
        if (typeof globalThis.WebSocket !== "function") {
          throw new Error("WebSocket is unavailable in this environment");
        }
        return new globalThis.WebSocket(url) as unknown as WebSocketLike;
      });
  }

  async start(beforePull?: () => Promise<void>): Promise<void> {
    const settings = await this.options.settings();
    if (!settings.url || this.lifecycle.signal.aborted) return;
    await beforePull?.();
    if (this.lifecycle.signal.aborted) return;
    const connected = await this.ensureConnected();
    if (!connected) {
      await this.httpFallback.pull();
      this.scheduleReconnect();
    }
  }

  stop(): void {
    this.lifecycle.abort(new DOMException("Remote Control permission was revoked", "AbortError"));
    this.clearTimers();
    this.rejectAllPending(new Error("Remote Control stopped"));
    if (this.socket) {
      try {
        this.socket.close(1000, "Client stopped");
      } catch {
        // Ignore close errors during teardown.
      }
      this.socket = undefined;
    }
    for (const { controller } of this.active.values()) {
      controller?.abort(this.lifecycle.signal.reason);
    }
    this.active.clear();
    this.httpFallback.stop();
  }

  async pull(): Promise<void> {
    if (this.lifecycle.signal.aborted) return;
    const settings = await this.options.settings();
    if (!settings.url) return;
    if (this.socket?.readyState === WS_OPEN) {
      const endpoints = (await this.options.endpoints()).map((input) =>
        RemoteEndpointSchema.parse(input),
      );
      await this.sendHello(endpoints);
      return;
    }
    const connected = await this.ensureConnected();
    if (!connected) {
      await this.httpFallback.pull();
    }
  }

  async upsertEndpoint(endpointValue: RemoteEndpoint): Promise<void> {
    if (this.lifecycle.signal.aborted) return;
    const endpoint = RemoteEndpointSchema.parse(endpointValue);
    if (this.socket?.readyState === WS_OPEN) {
      try {
        await this.sendRequest({ type: "endpoint.upsert", endpoint });
        if (this.options.openingTaskId(endpoint)) {
          await this.handleOpeningEndpoint(endpoint);
        }
        return;
      } catch {
        // Fall through to HTTP fallback when WS fails mid-flight.
      }
    }
    await this.httpFallback.pull();
  }

  removeTab(tabId: number, documentId?: string): void {
    if (this.socket?.readyState === WS_OPEN) {
      try {
        this.socket.send(
          JSON.stringify({
            type: "endpoint.remove",
            clientId: this.options.clientId,
            tabId: String(tabId),
            ...(documentId === undefined ? {} : { documentId }),
          }),
        );
        return;
      } catch {
        // Fall back to HTTP disconnect.
      }
    }
    this.httpFallback.removeTab(tabId, documentId);
  }

  async prepareNavigation(task: RemoteTask, url: string): Promise<RemoteTask> {
    if (this.socket?.readyState === WS_OPEN && task.executionToken && task.execution?.id) {
      try {
        const data = await this.sendRequest({
          type: "task.navigate",
          taskId: task.taskId,
          executionToken: task.executionToken,
          url,
        });
        const publicTask = RemotePublicTaskSchema.parse(data?.task);
        return RemoteTaskSchema.parse({ ...task, ...publicTask });
      } catch {
        // Fall back to HTTP when WS fails.
      }
    }
    return this.httpFallback.prepareNavigation(task, url);
  }

  async resumeExecution(task: RemoteTask, endpointValue: RemoteEndpoint): Promise<RemoteTask> {
    const endpoint = RemoteEndpointSchema.parse(endpointValue);
    if (this.socket?.readyState === WS_OPEN && task.executionToken && task.execution?.id) {
      try {
        await this.sendRequest({ type: "endpoint.upsert", endpoint });
        const data = await this.sendRequest({
          type: "task.resume",
          taskId: task.taskId,
          executionToken: task.executionToken,
          endpoint,
          convId: task.execution.convId,
        });
        const publicTask = RemotePublicTaskSchema.parse(data?.task);
        const resumed = RemoteTaskSchema.parse({ ...task, ...publicTask });
        this.sequences.set(task.taskId, publicTask.execution?.lastSequence ?? 0);
        const active = this.active.get(task.taskId);
        this.active.set(task.taskId, {
          executionToken: task.executionToken,
          ...(active?.controller === undefined ? {} : { controller: active.controller }),
        });
        return resumed;
      } catch {
        // Fall back to HTTP.
      }
    }
    return this.httpFallback.resumeExecution(task, endpoint);
  }

  async recoverAcceptance(input: unknown): Promise<RemoteTask> {
    const task = RemoteTaskSchema.parse(input);
    if (!task.claimToken) throw new Error("Recovered Remote task has no claim token");
    const endpoints = await this.options.endpoints();
    const targetTabId = task.execution?.tabId ?? task.resolvedTabId;
    const endpoint = endpoints.find((item) => item.tab.tabId === targetTabId);
    if (!endpoint) throw new Error("Recovered Remote execution endpoint is offline");
    const accepted = await this.accept(task, task.claimToken, endpoint, {
      tabId: targetTabId,
      convId: task.execution?.convId ?? task.resolvedConvId,
    });
    this.seen.add(accepted.taskId);
    this.sequences.set(accepted.taskId, accepted.execution?.lastSequence ?? 0);
    this.active.set(accepted.taskId, { executionToken: accepted.executionToken ?? "" });
    return accepted;
  }

  release(taskId: string): void {
    this.seen.delete(taskId);
    this.active.delete(taskId);
    this.sequences.delete(taskId);
    this.eventQueues.delete(taskId);
    this.httpFallback.release(taskId);
  }

  async report(
    taskId: string,
    executionToken: string,
    type: EventType,
    payload: Record<string, unknown>,
    sequence?: number,
  ): Promise<number> {
    if (!executionToken) throw new Error("Remote execution token is missing");
    if (this.socket?.readyState !== WS_OPEN) {
      return this.httpFallback.report(taskId, executionToken, type, payload, sequence);
    }
    const previous = this.eventQueues.get(taskId) ?? Promise.resolve();
    const queued = previous.then(async () => {
      const nextSequence =
        sequence ?? (await this.options.allocateSequence(taskId, this.sequences.get(taskId) ?? 0));
      this.sequences.set(taskId, Math.max(this.sequences.get(taskId) ?? 0, nextSequence));
      try {
        await this.sendRequest({
          type: "task.event",
          taskId,
          executionToken,
          sequence: nextSequence,
          eventType: type,
          result: typeof payload.result === "string" ? payload.result : "",
          error: typeof payload.error === "string" ? payload.error : "",
        });
      } catch {
        return this.httpFallback.report(taskId, executionToken, type, payload, nextSequence);
      }
      return nextSequence;
    });
    this.eventQueues.set(
      taskId,
      queued.then(
        () => undefined,
        () => undefined,
      ),
    );
    return queued;
  }

  async heartbeat(): Promise<void> {
    if (this.socket?.readyState === WS_OPEN) {
      this.socket.send(JSON.stringify({ type: "ping", ts: Date.now() }));
    }
    await Promise.all(
      [...this.active].map(([taskId, { executionToken }]) =>
        this.report(taskId, executionToken, "running", {}).catch(() => undefined),
      ),
    );
  }

  emitDelta(
    taskId: string,
    executionToken: string,
    delta: { kind: "text" | "tool" | "status"; text?: string; detail?: Record<string, unknown> },
  ): void {
    if (this.socket?.readyState !== WS_OPEN || !executionToken) return;
    try {
      this.socket.send(
        JSON.stringify({
          type: "task.delta",
          taskId,
          executionToken,
          ...delta,
        }),
      );
    } catch {
      // Best-effort streaming delta.
    }
  }

  private async ensureConnected(): Promise<boolean> {
    if (this.lifecycle.signal.aborted) return false;
    if (this.socket?.readyState === WS_OPEN) return true;
    if (this.connectingPromise) return this.connectingPromise;
    this.connectingPromise = this.connect().finally(() => {
      this.connectingPromise = undefined;
    });
    return this.connectingPromise;
  }

  private async connect(): Promise<boolean> {
    try {
      const settings = await this.options.settings();
      if (!settings.url || this.lifecycle.signal.aborted) return false;

      const fetcher = this.options.fetch ?? ((input, init) => globalThis.fetch(input, init));
      const ticketRes = await fetcher(serverApiUrl(settings.url, "/remote-control/ws-ticket"), {
        method: "POST",
        signal: AbortSignal.any([
          this.lifecycle.signal,
          AbortSignal.timeout(this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
        ]),
        headers: serverRequestHeaders(settings, {}),
        credentials: "omit",
        redirect: "error",
      });
      if (!ticketRes.ok) return false;
      const { ticket } = RemoteWsTicketResponseSchema.parse(await ticketRes.json());
      const wsUrl = new URL(serverApiUrl(settings.url, "/remote-control/ws"));
      wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
      wsUrl.searchParams.set("ticket", ticket);

      const ws = this.wsFactory(wsUrl.href);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error("WebSocket connect timeout"));
        }, this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
        const onOpen = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("WebSocket connect failed"));
        };
        const cleanup = () => {
          clearTimeout(timer);
          ws.removeEventListener("open", onOpen);
          ws.removeEventListener("error", onError);
        };
        ws.addEventListener("open", onOpen);
        ws.addEventListener("error", onError);
      });

      if (this.lifecycle.signal.aborted) {
        ws.close(1000, "Client stopped");
        return false;
      }

      this.socket = ws;
      this.reconnectFailures = 0;
      this.attachSocketListeners(ws);

      const endpoints = (await this.options.endpoints()).map((input) =>
        RemoteEndpointSchema.parse(input),
      );
      await this.sendHello(endpoints);
      this.startHeartbeat(DEFAULT_HEARTBEAT_MS);
      return true;
    } catch {
      return false;
    }
  }

  private attachSocketListeners(ws: WebSocketLike): void {
    ws.addEventListener("message", (event) => {
      const data = (event as { data?: unknown }).data;
      if (typeof data !== "string") return;
      void this.handleServerMessage(data);
    });
    ws.addEventListener("close", () => {
      if (this.socket !== ws) return;
      this.socket = undefined;
      this.clearTimers();
      this.rejectAllPending(new Error("WebSocket closed"));
      if (!this.lifecycle.signal.aborted) this.scheduleReconnect();
    });
    ws.addEventListener("error", () => {
      // Close event handles cleanup and reconnect scheduling.
    });
  }

  private async sendHello(endpoints: RemoteEndpoint[]): Promise<void> {
    const clientName = (await this.options.clientName?.()) ?? endpoints[0]?.clientName ?? "";
    await this.sendRequest({
      type: "client.hello",
      clientId: this.options.clientId,
      clientName,
      endpoints,
    });
    for (const endpoint of endpoints) {
      if (this.options.openingTaskId(endpoint)) {
        await this.handleOpeningEndpoint(endpoint);
      }
    }
  }

  private async handleServerMessage(raw: string): Promise<void> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = RemoteWsServerMessageSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    const msg = parsed.data;
    switch (msg.type) {
      case "server.welcome":
        this.startHeartbeat(msg.heartbeatMs);
        return;
      case "pong":
        return;
      case "ack": {
        const pending = this.pendingRequests.get(msg.requestId);
        if (!pending) return;
        this.pendingRequests.delete(msg.requestId);
        clearTimeout(pending.timer);
        if (msg.ok) pending.resolve(msg.data);
        else pending.reject(new Error(msg.error ?? msg.code ?? "Remote WS error"));
        return;
      }
      case "task.cancel":
        this.active.get(msg.taskId)?.controller?.abort();
        this.options.cancel?.(msg.taskId);
        return;
      case "rpc.call": {
        void (async () => {
          if (!this.options.handleRpc) {
            this.socket?.send(
              JSON.stringify({
                type: "rpc.result",
                requestId: msg.requestId,
                ok: false,
                code: "REMOTE_RPC_UNSUPPORTED",
                error: "Client does not support RPC",
              }),
            );
            return;
          }
          try {
            const data = await this.options.handleRpc(msg.method, msg.params);
            if (this.socket?.readyState === WS_OPEN) {
              this.socket.send(
                JSON.stringify({
                  type: "rpc.result",
                  requestId: msg.requestId,
                  ok: true,
                  data,
                }),
              );
            }
          } catch (error) {
            if (this.socket?.readyState === WS_OPEN) {
              this.socket.send(
                JSON.stringify({
                  type: "rpc.result",
                  requestId: msg.requestId,
                  ok: false,
                  code: "REMOTE_RPC_FAILED",
                  error: error instanceof Error ? error.message : "Client RPC failed",
                }),
              );
            }
          }
        })();
        return;
      }
      case "task.dispatch": {
        const endpoints = (await this.options.endpoints()).map((input) =>
          RemoteEndpointSchema.parse(input),
        );
        const targetTabId = msg.task.claim?.tabId;
        const endpoint = targetTabId
          ? endpoints.find((ep) => ep.tab.tabId === targetTabId)
          : endpoints[0];
        if (!endpoint) return;
        await this.handleDispatchedTask(msg.task, msg.claimToken, endpoint);
        return;
      }
    }
  }

  private async handleOpeningEndpoint(endpoint: RemoteEndpoint): Promise<void> {
    const openingTaskId = this.options.openingTaskId(endpoint);
    if (!openingTaskId) return;
    const data = await this.sendRequest({
      type: "task.handoff",
      taskId: openingTaskId,
      endpoint,
    });
    const task = RemotePublicTaskSchema.parse(data?.task);
    const claimToken = typeof data?.claimToken === "string" ? data.claimToken : "";
    if (!claimToken || this.seen.has(task.taskId)) return;
    await this.acceptAndExecute(task, claimToken, endpoint, () =>
      this.options.clearOpeningTaskId(endpoint, openingTaskId),
    );
  }

  private async handleDispatchedTask(
    task: ReturnType<typeof RemotePublicTaskSchema.parse>,
    claimToken: string,
    endpoint: RemoteEndpoint,
  ): Promise<void> {
    if (!claimToken || this.seen.has(task.taskId)) return;
    if (task.action === "tab.open_run" && !this.options.openingTaskId(endpoint)) {
      const result = await this.sendRequest({
        type: "task.open",
        taskId: task.taskId,
        claimToken,
        endpoint,
      });
      if (result?.duplicate === true || this.opened.has(task.taskId)) return;
      this.opened.add(task.taskId);
      try {
        await this.options.persistClaim(task, claimToken, endpoint);
        await this.options.openTarget(task, endpoint, claimToken);
      } catch (error) {
        this.opened.delete(task.taskId);
        throw error;
      }
      return;
    }
    await this.acceptAndExecute(task, claimToken, endpoint);
  }

  private async acceptAndExecute(
    task: ReturnType<typeof RemotePublicTaskSchema.parse>,
    claimToken: string,
    endpoint: RemoteEndpoint,
    afterPersist?: () => Promise<void>,
  ): Promise<void> {
    if (this.seen.has(task.taskId)) return;
    await this.options.persistClaim(task, claimToken, endpoint);
    let target: ResolvedRemoteTarget;
    try {
      target = await this.options.prepareTarget(task, withoutOpeningMarker(endpoint), claimToken);
    } catch (error) {
      if (!isDeterministicPrepareFailure(error)) throw error;
      this.seen.add(task.taskId);
      await this.abandonPrepared(task.taskId);
      return;
    }
    let accepted: RemoteTask;
    try {
      accepted = await this.accept(task, claimToken, endpoint, target);
    } catch (error) {
      try {
        await target.rollback?.();
        await this.options.discardPrepared(task.taskId);
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Remote claim failed and prepared browser state could not be rolled back",
        );
      }
      throw error;
    }
    if (task.action === "tab.open_run") {
      accepted = RemoteTaskSchema.parse({ ...accepted, openTabPrepared: true });
    }
    await this.options.commitAcceptance(accepted);
    await afterPersist?.();
    this.seen.add(accepted.taskId);
    this.opened.delete(accepted.taskId);
    this.sequences.set(accepted.taskId, accepted.execution?.lastSequence ?? 0);
    const controller = new AbortController();
    const executionToken = accepted.executionToken ?? "";
    this.active.set(accepted.taskId, { controller, executionToken });
    void this.report(accepted.taskId, executionToken, "running", {}).catch(() => undefined);
    void this.options
      .execute(accepted, controller.signal)
      .catch(() => {
        this.seen.delete(accepted.taskId);
      })
      .finally(() => {
        this.active.delete(accepted.taskId);
      });
  }

  private async accept(
    task: ReturnType<typeof RemotePublicTaskSchema.parse> | RemoteTask,
    claimToken: string,
    endpoint: RemoteEndpoint,
    target: { tabId: string; convId: string },
  ): Promise<RemoteTask> {
    if (this.socket?.readyState !== WS_OPEN) {
      return this.httpFallback.recoverAcceptance({
        ...task,
        claimToken,
        resolvedTabId: target.tabId,
        resolvedConvId: target.convId,
      });
    }
    const data = await this.sendRequest({
      type: "task.accept",
      taskId: task.taskId,
      claimToken,
      clientId: this.options.clientId,
      tabId: target.tabId,
      documentId: endpoint.documentId,
      convId: target.convId,
    });
    const accepted = RemotePublicTaskSchema.parse(data?.task);
    const executionToken = typeof data?.executionToken === "string" ? data.executionToken : "";
    const executionId = typeof data?.executionId === "string" ? data.executionId : "";
    if (!executionToken || !executionId || accepted.execution?.id !== executionId) {
      throw new Error("Remote accept returned invalid execution identity");
    }
    return RemoteTaskSchema.parse({
      ...accepted,
      claimToken,
      executionToken,
      ...((task as RemoteTask).openTabPrepared === true ? { openTabPrepared: true } : {}),
    });
  }

  private async abandonPrepared(taskId: string): Promise<void> {
    try {
      const settings = await this.options.settings();
      if (settings.url) {
        const fetcher = this.options.fetch ?? ((input, init) => globalThis.fetch(input, init));
        await fetcher(
          serverApiUrl(settings.url, `/remote-control/tasks/${encodeURIComponent(taskId)}/cancel`),
          {
            method: "POST",
            headers: serverRequestHeaders(settings, { "content-type": "application/json" }),
            body: "{}",
            credentials: "omit",
            redirect: "error",
          },
        );
      }
    } catch {
      // Best-effort server cancel.
    }
    await this.options.discardPrepared(taskId).catch(() => undefined);
  }

  private sendRequest(
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> {
    const ws = this.socket;
    if (!ws || ws.readyState !== WS_OPEN) {
      return Promise.reject(new Error("WebSocket is not connected"));
    }
    const requestId = `wsr_${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error("WebSocket request timeout"));
      }, this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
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

  private startHeartbeat(intervalMs: number): void {
    if (this.heartbeatTimer !== undefined) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(
      () => {
        if (this.socket?.readyState === WS_OPEN) {
          try {
            this.socket.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          } catch {
            // Ignore transient send errors.
          }
        }
      },
      Math.max(5_000, intervalMs),
    );
  }

  private scheduleReconnect(): void {
    if (this.lifecycle.signal.aborted || this.reconnectTimer !== undefined) return;
    this.reconnectFailures += 1;
    const delayMs = Math.min(60_000, 1_000 * 2 ** Math.min(6, this.reconnectFailures - 1));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.ensureConnected().then((connected) => {
        if (!connected && !this.lifecycle.signal.aborted) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);
  }

  private clearTimers(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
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
