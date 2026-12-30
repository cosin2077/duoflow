import {
  isRemoteAgentTabId,
  type LiveTelemetryEvent,
  type RemoteEndpoint,
  RemoteEndpointSchema,
  RemotePublicTaskSchema,
  type RemoteTask,
  RemoteTaskSchema,
  type RemoteWsRpcMethod,
  RemoteWsServerMessageSchema,
  RemoteWsTicketResponseSchema,
} from "@duoflow/contracts";
import { serverRequestHeaders } from "../server/client";
import { serverApiUrl } from "../server/types";
import {
  RemoteControlClient,
  type RemoteControlClientOptions,
  type ResolvedRemoteTarget,
} from "./client";
import { ManagedWebSocket, type WebSocketFactory, type WebSocketLike } from "./managed-ws";

export type { WebSocketFactory, WebSocketLike } from "./managed-ws";

type EventType = "running" | "completed" | "failed" | "cancelled" | "uncertain";

const MAX_SEEN_TASKS = 500;
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_HELLO_ENDPOINTS = 100;

function withoutOpeningMarker(endpoint: RemoteEndpoint): RemoteEndpoint {
  try {
    const url = new URL(endpoint.tab.url);
    const params = url.hash
      .slice(1)
      .split("&")
      .filter((entry) => entry && !entry.startsWith("_wa_remote_task="));
    url.hash = params.join("&");
    return { ...endpoint, tab: { ...endpoint.tab, url: url.href } };
  } catch {
    return endpoint;
  }
}

function isDeterministicPrepareFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return (
    message.includes("Remote handoff Tab origin does not match") ||
    message.includes("Remote target Tab does not match") ||
    message.includes("Remote target host does not match") ||
    message.includes("Remote navigation only supports") ||
    message.includes("Remote navigation rejects") ||
    message.includes("Remote steer requires an active conversation Run") ||
    message.includes("Remote conversation is unavailable") ||
    message.includes("Conversation not found") ||
    message.includes("A2A can only continue conversations created via A2A")
  );
}

class BoundedSeenSet {
  private readonly items = new Set<string>();
  constructor(private readonly maxSize = MAX_SEEN_TASKS) {}

  has(id: string): boolean {
    return this.items.has(id);
  }

  add(id: string): void {
    if (this.items.has(id)) {
      this.items.delete(id);
    } else if (this.items.size >= this.maxSize) {
      const oldest = this.items.values().next().value;
      if (oldest !== undefined) this.items.delete(oldest);
    }
    this.items.add(id);
  }

  delete(id: string): void {
    this.items.delete(id);
  }
}

export interface RemoteControlWsClientOptions extends RemoteControlClientOptions {
  readonly createWebSocket?: WebSocketFactory;
  readonly clientName?: () => Promise<string>;
  readonly heartbeatMs?: number;
  readonly pongTimeoutMs?: number;
  readonly stableConnectionMs?: number;
  readonly random?: () => number;
  readonly onReconnect?: () => Promise<void> | void;
  readonly onConnectError?: (error: unknown) => void;
  readonly onFatalAuthError?: (reason: string) => void;
  readonly onTelemetryWatchChange?: (enabled: boolean) => void;
  readonly handleRpc?: (
    method: RemoteWsRpcMethod,
    params: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

export class RemoteControlWsClient {
  private readonly httpFallback: RemoteControlClient;
  private readonly transport: ManagedWebSocket;
  private readonly seen = new BoundedSeenSet();
  private readonly inFlightAccepts = new Set<string>();
  private readonly opened = new Set<string>();
  private readonly active = new Map<
    string,
    { executionToken: string; controller?: AbortController }
  >();
  private readonly sequences = new Map<string, number>();
  private readonly eventQueues = new Map<string, Promise<void>>();
  private telemetryWatched = false;

  constructor(private readonly options: RemoteControlWsClientOptions) {
    this.httpFallback = new RemoteControlClient({
      ...options,
      continuousPolling: false,
    });
    this.transport = new ManagedWebSocket({
      resolveUrl: (signal) => this.resolveWsUrl(signal),
      ...(options.createWebSocket ? { createWebSocket: options.createWebSocket } : {}),
      ...(options.heartbeatMs !== undefined ? { heartbeatMs: options.heartbeatMs } : {}),
      ...(options.pongTimeoutMs !== undefined ? { pongTimeoutMs: options.pongTimeoutMs } : {}),
      ...(options.stableConnectionMs !== undefined
        ? { stableConnectionMs: options.stableConnectionMs }
        : {}),
      ...(options.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: options.requestTimeoutMs }
        : {}),
      ...(options.random ? { random: options.random } : {}),
      onOpen: async ({ isReconnect }) => {
        const endpoints = this.parseHelloEndpoints(await this.options.endpoints());
        await this.sendHello(endpoints);
        await this.handoffOpeningEndpoints(endpoints);
        if (isReconnect) {
          void Promise.resolve(this.options.onReconnect?.()).catch(() => undefined);
        }
      },
      onMessage: (raw) => {
        void this.handleServerMessage(raw);
      },
      onClose: () => {
        this.setTelemetryWatched(false);
      },
      ...(options.onConnectError ? { onConnectError: options.onConnectError } : {}),
      ...(options.onFatalAuthError ? { onFatalError: options.onFatalAuthError } : {}),
    });
  }

  async start(beforePull?: () => Promise<void>): Promise<void> {
    const settings = await this.options.settings();
    if (!settings.url || this.transport.signal.aborted) return;
    await beforePull?.();
    if (this.transport.signal.aborted) return;
    const connected = await this.transport.ensureConnected();
    if (!connected && this.transport.currentState !== "stopped") {
      await this.httpFallback.pull();
      this.transport.scheduleReconnect();
    }
  }

  stop(): void {
    this.setTelemetryWatched(false);
    this.transport.stop("Remote Control permission was revoked");
    for (const { controller } of this.active.values()) {
      controller?.abort(this.transport.signal.reason);
    }
    this.active.clear();
    this.httpFallback.stop();
  }

  isStopped(): boolean {
    return this.transport.currentState === "stopped" || this.transport.signal.aborted;
  }

  async pull(): Promise<void> {
    if (this.isStopped()) return;
    const settings = await this.options.settings();
    if (!settings.url) return;
    if (this.transport.isOpen()) {
      const endpoints = this.parseHelloEndpoints(await this.options.endpoints());
      await this.sendHello(endpoints);
      await this.handoffOpeningEndpoints(endpoints);
      return;
    }
    const connected = await this.transport.ensureConnected();
    if (!connected && !this.isStopped()) {
      this.transport.scheduleReconnect();
      await this.httpFallback.pull();
    }
  }

  async upsertEndpoint(endpointValue: RemoteEndpoint): Promise<void> {
    if (this.isStopped()) return;
    const endpoint = RemoteEndpointSchema.parse(endpointValue);
    if (this.transport.isOpen()) {
      try {
        await this.transport.sendRequest({ type: "endpoint.upsert", endpoint });
        if (this.options.openingTaskId(endpoint)) {
          await this.handleOpeningEndpoint(endpoint);
        }
        return;
      } catch {
        // Fall through to HTTP fallback when WS fails mid-flight.
      }
    }
    if (!this.isStopped()) {
      await this.httpFallback.pull();
    }
  }

  removeTab(tabId: number, documentId?: string): void {
    if (this.isStopped()) return;
    if (
      this.transport.sendRaw({
        type: "endpoint.remove",
        clientId: this.options.clientId,
        tabId: String(tabId),
        ...(documentId === undefined ? {} : { documentId }),
      })
    ) {
      return;
    }
    this.httpFallback.removeTab(tabId, documentId);
  }

  async prepareNavigation(task: RemoteTask, url: string): Promise<RemoteTask> {
    if (this.transport.isOpen() && task.executionToken && task.execution?.id) {
      try {
        const data = await this.transport.sendRequest({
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
    if (this.transport.isOpen() && task.executionToken && task.execution?.id) {
      try {
        await this.transport.sendRequest({ type: "endpoint.upsert", endpoint });
        const data = await this.transport.sendRequest({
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
    if (!this.transport.isOpen()) {
      return this.httpFallback.report(taskId, executionToken, type, payload, sequence);
    }
    const previous = this.eventQueues.get(taskId) ?? Promise.resolve();
    const queued = previous.then(async () => {
      const nextSequence =
        sequence ?? (await this.options.allocateSequence(taskId, this.sequences.get(taskId) ?? 0));
      this.sequences.set(taskId, Math.max(this.sequences.get(taskId) ?? 0, nextSequence));
      try {
        await this.transport.sendRequest({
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
    this.transport.sendPing();
    await Promise.all(
      [...this.active].map(([taskId, { executionToken }]) =>
        this.report(taskId, executionToken, "running", {}).catch(() => undefined),
      ),
    );
  }

  emitDelta(
    taskId: string,
    executionToken: string,
    delta: {
      kind: "text" | "thinking" | "tool" | "status";
      text?: string;
      detail?: Record<string, unknown>;
    },
  ): void {
    if (!executionToken) return;
    this.transport.sendRaw({
      type: "task.delta",
      taskId,
      executionToken,
      ...delta,
    });
  }

  sendTelemetryEvents(events: readonly LiveTelemetryEvent[]): boolean {
    if (events.length === 0 || !this.transport.isOpen()) return false;
    return this.transport.sendRaw({
      type: "telemetry.events",
      events,
    });
  }

  private setTelemetryWatched(enabled: boolean): void {
    const next = Boolean(enabled);
    if (next === this.telemetryWatched) return;
    this.telemetryWatched = next;
    try {
      this.options.onTelemetryWatchChange?.(next);
    } catch {
      // Never let telemetry observer failures affect remote control transport.
    }
  }

  private async resolveWsUrl(signal: AbortSignal) {
    const settings = await this.options.settings();
    if (!settings.url || signal.aborted) {
      return { ok: false as const, fatal: false };
    }
    const fetcher = this.options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    const ticketRes = await fetcher(serverApiUrl(settings.url, "/remote-control/ws-ticket"), {
      method: "POST",
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
      ]),
      headers: serverRequestHeaders(settings, {}),
      credentials: "omit",
      redirect: "error",
    });
    if (ticketRes.status === 401 || ticketRes.status === 403) {
      return {
        ok: false as const,
        fatal: true,
        reason: `Remote Control authentication rejected (${ticketRes.status})`,
      };
    }
    if (!ticketRes.ok) {
      return {
        ok: false as const,
        fatal: false,
        reason: `Remote Control ws-ticket failed (HTTP ${ticketRes.status})`,
      };
    }
    const { ticket } = RemoteWsTicketResponseSchema.parse(await ticketRes.json());
    const wsUrl = new URL(serverApiUrl(settings.url, "/remote-control/ws"));
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    wsUrl.searchParams.set("ticket", ticket);
    return { ok: true as const, url: wsUrl.href };
  }

  private parseHelloEndpoints(rawEndpoints: RemoteEndpoint[]): RemoteEndpoint[] {
    const valid: RemoteEndpoint[] = [];
    for (const input of rawEndpoints) {
      const parsed = RemoteEndpointSchema.safeParse(input);
      if (parsed.success) {
        valid.push(parsed.data);
      } else {
        const tabId =
          input && typeof input === "object" && "tab" in input
            ? String((input as { tab?: { tabId?: unknown } }).tab?.tabId ?? "unknown")
            : "unknown";
        const issue = parsed.error.issues[0]?.message ?? "invalid endpoint";
        this.options.onConnectError?.(
          new Error(`Skipped invalid remote endpoint (${tabId}): ${issue}`),
        );
      }
    }
    if (valid.length <= MAX_HELLO_ENDPOINTS) {
      return valid;
    }
    const agentEndpoints = valid.filter((ep) => isRemoteAgentTabId(ep.tab.tabId));
    const tabEndpoints = valid.filter((ep) => !isRemoteAgentTabId(ep.tab.tabId));
    const tabLimit = Math.max(0, MAX_HELLO_ENDPOINTS - agentEndpoints.length);
    return [...tabEndpoints.slice(0, tabLimit), ...agentEndpoints].slice(0, MAX_HELLO_ENDPOINTS);
  }

  private async sendHello(endpoints: RemoteEndpoint[]): Promise<void> {
    const clientName =
      (await this.options.clientName?.().catch(() => "")) || endpoints[0]?.clientName || "";
    await this.transport.sendRequest({
      type: "client.hello",
      clientId: this.options.clientId,
      clientName,
      endpoints,
    });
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
        this.transport.setHeartbeatInterval(msg.heartbeatMs);
        return;
      case "pong":
        this.transport.markAlive();
        return;
      case "ack": {
        this.transport.resolveRequest(msg.requestId, msg.ok, msg.data, msg.error ?? msg.code);
        return;
      }
      case "task.cancel":
        this.active.get(msg.taskId)?.controller?.abort();
        this.options.cancel?.(msg.taskId);
        return;
      case "telemetry.watch":
        this.setTelemetryWatched(msg.enabled);
        return;
      case "rpc.call": {
        void (async () => {
          if (!this.options.handleRpc) {
            this.transport.sendRaw({
              type: "rpc.result",
              requestId: msg.requestId,
              ok: false,
              code: "REMOTE_RPC_UNSUPPORTED",
              error: "Client does not support RPC",
            });
            return;
          }
          try {
            const data = await this.options.handleRpc(msg.method, msg.params);
            this.transport.sendRaw({
              type: "rpc.result",
              requestId: msg.requestId,
              ok: true,
              data,
            });
          } catch (error) {
            this.transport.sendRaw({
              type: "rpc.result",
              requestId: msg.requestId,
              ok: false,
              code: "REMOTE_RPC_FAILED",
              error: error instanceof Error ? error.message : "Client RPC failed",
            });
          }
        })();
        return;
      }
      case "task.dispatch": {
        try {
          const endpoints = (await this.options.endpoints()).map((input) =>
            RemoteEndpointSchema.parse(input),
          );
          const targetTabId = msg.task.claim?.tabId;
          const endpoint = targetTabId
            ? endpoints.find((ep) => ep.tab.tabId === targetTabId)
            : endpoints[0];
          if (!endpoint) return;
          await this.handleDispatchedTask(msg.task, msg.claimToken, endpoint);
        } catch {
          // Guard against unhandled rejections on transient dispatch failures; server claim TTL retries.
        }
        return;
      }
    }
  }

  private async handoffOpeningEndpoints(endpoints: RemoteEndpoint[]): Promise<void> {
    for (const endpoint of endpoints) {
      if (!this.options.openingTaskId(endpoint)) continue;
      await this.handleOpeningEndpoint(endpoint).catch(() => undefined);
    }
  }

  private async handleOpeningEndpoint(endpoint: RemoteEndpoint): Promise<void> {
    const openingTaskId = this.options.openingTaskId(endpoint);
    if (!openingTaskId || this.seen.has(openingTaskId) || this.inFlightAccepts.has(openingTaskId)) {
      return;
    }
    const data = await this.transport.sendRequest({
      type: "task.handoff",
      taskId: openingTaskId,
      endpoint,
    });
    const task = RemotePublicTaskSchema.parse(data?.task);
    const claimToken = typeof data?.claimToken === "string" ? data.claimToken : "";
    if (!claimToken || this.seen.has(task.taskId) || this.inFlightAccepts.has(task.taskId)) return;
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
      const result = await this.transport.sendRequest({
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
    if (this.seen.has(task.taskId) || this.inFlightAccepts.has(task.taskId)) return;
    this.inFlightAccepts.add(task.taskId);
    try {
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
    } finally {
      this.inFlightAccepts.delete(task.taskId);
    }
  }

  private async accept(
    task: ReturnType<typeof RemotePublicTaskSchema.parse> | RemoteTask,
    claimToken: string,
    endpoint: RemoteEndpoint,
    target: { tabId: string; convId: string },
  ): Promise<RemoteTask> {
    if (!this.transport.isOpen()) {
      return this.httpFallback.recoverAcceptance({
        ...task,
        claimToken,
        resolvedTabId: target.tabId,
        resolvedConvId: target.convId,
      });
    }
    const data = await this.transport.sendRequest({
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
}
