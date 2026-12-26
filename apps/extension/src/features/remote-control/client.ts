import {
  RemoteCancelCommandSchema,
  type RemoteEndpoint,
  RemoteEndpointSchema,
  RemotePublicTaskSchema,
  type RemoteTask,
  RemoteTaskSchema,
  type ServerSettings,
} from "@duoflow/contracts";

import { type ServerFetcher, serverRequestHeaders } from "../server/client";
import { serverApiUrl } from "../server/types";

type EventType = "running" | "completed" | "failed" | "cancelled" | "uncertain";

/**
 * 准备阶段的失败不都是确定性的：resolveTarget 里含数据库读写与 workflow 加载，
 * 这些瞬时异常重试就能自愈。只有"归属不符 / 目标已换 / URL 非法"这类重试也不会变好的
 * 情况才应上报取消并丢弃本地准备态，否则一次存储抖动就让任务被永久放弃。
 */
const DETERMINISTIC_PREPARE_FAILURES = [
  /does not belong to the current registered Tab document/,
  /no longer matches the current Tab document/,
  /does not match the endpoint that claimed it/,
  /host does not match the registered Tab/,
  /origin does not match tab\.open_run target/,
  /only supports HTTP\(S\) URLs/,
  /rejects URLs with embedded credentials/,
  /A2A can only continue conversations created via A2A/,
];

function isDeterministicPrepareFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return DETERMINISTIC_PREPARE_FAILURES.some((pattern) => pattern.test(message));
}
const CLIENT_ID_STORAGE_KEY = "duoflow.remote-control.client-id";
const DOCUMENT_SEQUENCE_STORAGE_KEY = "duoflow.remote-control.document-sequences";
const SESSION_CONVERSATION_STORAGE_KEY = "duoflow.remote-control.session-conversations";
const MAX_STORED_REMOTE_SESSIONS = 200;
let documentSequenceQueue: Promise<unknown> = Promise.resolve();
let sessionConversationQueue: Promise<unknown> = Promise.resolve();

export interface RemoteClientIdStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
}

export async function getOrCreateRemoteClientId(
  storage: RemoteClientIdStorage,
  extensionId: string,
): Promise<string> {
  const stored = (await storage.get(CLIENT_ID_STORAGE_KEY))[CLIENT_ID_STORAGE_KEY];
  if (typeof stored === "string" && stored.startsWith(`${extensionId}:`)) return stored;
  const clientId = `${extensionId}:${crypto.randomUUID()}`;
  await storage.set({ [CLIENT_ID_STORAGE_KEY]: clientId });
  return clientId;
}

export async function getRemoteDocumentSequence(
  storage: RemoteClientIdStorage,
  tabId: string,
  documentId: string,
): Promise<number> {
  const operation = documentSequenceQueue.then(async () => {
    const stored = (await storage.get(DOCUMENT_SEQUENCE_STORAGE_KEY))[
      DOCUMENT_SEQUENCE_STORAGE_KEY
    ];
    const records =
      stored !== null && typeof stored === "object" && !Array.isArray(stored)
        ? (stored as Record<string, unknown>)
        : {};
    const previous = records[tabId];
    if (
      previous !== null &&
      typeof previous === "object" &&
      !Array.isArray(previous) &&
      "documentId" in previous &&
      previous.documentId === documentId &&
      "sequence" in previous &&
      typeof previous.sequence === "number" &&
      Number.isSafeInteger(previous.sequence) &&
      previous.sequence > 0
    ) {
      return previous.sequence;
    }
    const previousSequence =
      previous !== null &&
      typeof previous === "object" &&
      !Array.isArray(previous) &&
      "sequence" in previous &&
      typeof previous.sequence === "number" &&
      Number.isSafeInteger(previous.sequence) &&
      previous.sequence > 0
        ? previous.sequence
        : 0;
    const sequence = previousSequence + 1;
    const entries = Object.entries(records)
      .filter(([key]) => key !== tabId)
      .slice(-499);
    await storage.set({
      [DOCUMENT_SEQUENCE_STORAGE_KEY]: {
        ...Object.fromEntries(entries),
        [tabId]: { documentId, sequence },
      },
    });
    return sequence;
  });
  documentSequenceQueue = operation.catch(() => undefined);
  return operation;
}

function normalizeSessionMap(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key === "string" && key.trim() && typeof value === "string" && value.trim()) {
      result[key] = value.trim();
    }
  }
  return result;
}

export async function getRemoteSessionConversationId(
  storage: RemoteClientIdStorage,
  sessionKey: string,
): Promise<string | undefined> {
  const key = sessionKey.trim();
  if (!key) return undefined;
  await sessionConversationQueue;
  const stored = (await storage.get(SESSION_CONVERSATION_STORAGE_KEY))[
    SESSION_CONVERSATION_STORAGE_KEY
  ];
  return normalizeSessionMap(stored)[key];
}

export async function setRemoteSessionConversationId(
  storage: RemoteClientIdStorage,
  sessionKey: string,
  conversationId: string,
): Promise<void> {
  const key = sessionKey.trim();
  const value = conversationId.trim();
  if (!key || !value) return;
  const operation = sessionConversationQueue.then(async () => {
    const stored = (await storage.get(SESSION_CONVERSATION_STORAGE_KEY))[
      SESSION_CONVERSATION_STORAGE_KEY
    ];
    const records = normalizeSessionMap(stored);
    const entries = Object.entries(records)
      .filter(([existingKey]) => existingKey !== key)
      .slice(-(MAX_STORED_REMOTE_SESSIONS - 1));
    await storage.set({
      [SESSION_CONVERSATION_STORAGE_KEY]: {
        ...Object.fromEntries(entries),
        [key]: value,
      },
    });
  });
  sessionConversationQueue = operation.catch(() => undefined);
  await operation;
}

interface ActiveRemoteExecution {
  executionToken: string;
  controller?: AbortController;
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    const abort = () => finish();
    signal.addEventListener("abort", abort, { once: true });
    timer = setTimeout(finish, delayMs);
  });
}

export interface ResolvedRemoteTarget {
  tabId: string;
  convId: string;
  rollback?(): Promise<void>;
}

export interface RemoteControlClientOptions {
  clientId: string;
  settings(): Promise<ServerSettings>;
  endpoints(): Promise<RemoteEndpoint[]>;
  persistClaim(
    task: ReturnType<typeof RemotePublicTaskSchema.parse>,
    claimToken: string,
    endpoint: RemoteEndpoint,
  ): Promise<void>;
  prepareTarget(
    task: ReturnType<typeof RemotePublicTaskSchema.parse>,
    endpoint: RemoteEndpoint,
    claimToken: string,
  ): Promise<ResolvedRemoteTarget>;
  openTarget(
    task: ReturnType<typeof RemotePublicTaskSchema.parse>,
    endpoint: RemoteEndpoint,
    claimToken: string,
  ): Promise<void>;
  openingTaskId(endpoint: RemoteEndpoint): string;
  clearOpeningTaskId(endpoint: RemoteEndpoint, taskId: string): Promise<void>;
  commitAcceptance(task: RemoteTask): Promise<void>;
  discardPrepared(taskId: string): Promise<void>;
  allocateSequence(taskId: string, observedSequence: number): Promise<number>;
  execute(task: RemoteTask, signal: AbortSignal): Promise<void>;
  cancel?(taskId: string): void;
  /** 后台失败的统一出口；缺省时保持静默，不改变控制流。 */
  reportDiagnostic?(stage: string, detail: Record<string, unknown>): void;
  fetch?: ServerFetcher;
  requestTimeoutMs?: number;
  continuousPolling?: boolean;
}

function endpointKey(endpoint: RemoteEndpoint): string {
  return `${endpoint.clientId}:${endpoint.tab.tabId}:${endpoint.documentId}`;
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

function parsePullResponse(value: unknown): {
  task: unknown | null;
  claimToken: string;
  cancelCommands: unknown[];
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Remote Control pull response is invalid");
  }
  const response = value as Record<string, unknown>;
  return {
    task: response.task ?? null,
    claimToken: typeof response.claimToken === "string" ? response.claimToken : "",
    cancelCommands: Array.isArray(response.cancelCommands) ? response.cancelCommands : [],
  };
}

export class RemoteControlClient {
  private readonly fetcher: ServerFetcher;
  private readonly lifecycle = new AbortController();
  private readonly seen = new Set<string>();
  private readonly opened = new Set<string>();
  private readonly active = new Map<string, ActiveRemoteExecution>();
  private readonly sequences = new Map<string, number>();
  private readonly eventQueues = new Map<string, Promise<void>>();
  private readonly polling = new Map<string, Promise<void>>();

  constructor(private readonly options: RemoteControlClientOptions) {
    this.fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  async start(beforePull?: () => Promise<void>): Promise<void> {
    const settings = await this.options.settings();
    if (!settings.url) return;
    await beforePull?.();
    await this.pull();
    if (this.options.continuousPolling !== false) void this.pollContinuously();
  }

  stop(): void {
    this.lifecycle.abort(new DOMException("Remote Control permission was revoked", "AbortError"));
    for (const { controller } of this.active.values()) {
      controller?.abort(this.lifecycle.signal.reason);
    }
    this.active.clear();
  }

  removeTab(tabId: number, documentId?: string): void {
    void this.options
      .settings()
      .then((settings) =>
        settings.url
          ? this.request(settings, "/remote-control/clients/disconnect", "POST", {
              clientId: this.options.clientId,
              tabId: String(tabId),
              ...(documentId === undefined ? {} : { documentId }),
            })
          : undefined,
      )
      .catch(() => undefined);
  }

  async pull(): Promise<void> {
    if (this.lifecycle.signal.aborted) return;
    const settings = await this.options.settings();
    if (!settings.url) return;
    const endpoints = (await this.options.endpoints()).map((input) =>
      RemoteEndpointSchema.parse(input),
    );
    const results = await Promise.allSettled(
      endpoints.map((endpoint) => this.pollEndpoint(settings, endpoint)),
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Remote endpoints failed to poll");
  }

  async prepareNavigation(task: RemoteTask, url: string): Promise<RemoteTask> {
    if (!task.executionToken || !task.execution?.id) {
      throw new Error("Remote execution identity is missing for navigation");
    }
    const settings = await this.options.settings();
    if (!settings.url) throw new Error("Remote Control Server is unavailable");
    const response = await this.request(
      settings,
      `/remote-control/tasks/${encodeURIComponent(task.taskId)}/navigate`,
      "POST",
      { executionToken: task.executionToken, url },
    );
    const body = (await response.json()) as { task?: unknown };
    const publicTask = RemotePublicTaskSchema.parse(body.task);
    const navigation = publicTask.execution?.navigation;
    if (
      publicTask.taskId !== task.taskId ||
      publicTask.execution?.id !== task.execution.id ||
      navigation?.url !== new URL(url).href ||
      navigation.expiresAt <= Date.now()
    ) {
      throw new Error("Remote Control Server did not confirm the requested navigation");
    }
    const prepared = RemoteTaskSchema.parse({ ...task, ...publicTask });
    return prepared;
  }

  async resumeExecution(task: RemoteTask, endpointValue: RemoteEndpoint): Promise<RemoteTask> {
    if (!task.executionToken || !task.execution?.id) {
      throw new Error("Remote execution identity is missing for resume");
    }
    const endpoint = RemoteEndpointSchema.parse(endpointValue);
    if (
      endpoint.clientId !== this.options.clientId ||
      endpoint.tab.tabId !== task.execution.tabId
    ) {
      throw new Error("Remote execution does not belong to the current Tab endpoint");
    }
    const settings = await this.options.settings();
    if (!settings.url) throw new Error("Remote Control Server is unavailable");
    await this.request(settings, "/remote-control/pull", "POST", {
      endpoint,
      registerOnly: true,
    });
    const response = await this.request(
      settings,
      `/remote-control/tasks/${encodeURIComponent(task.taskId)}/resume`,
      "POST",
      {
        executionToken: task.executionToken,
        endpoint,
        convId: task.execution.convId,
      },
    );
    const body = (await response.json()) as { task?: unknown };
    const publicTask = RemotePublicTaskSchema.parse(body.task);
    if (
      publicTask.taskId !== task.taskId ||
      publicTask.execution?.id !== task.execution.id ||
      publicTask.execution.navigation !== null ||
      publicTask.execution.clientId !== endpoint.clientId ||
      publicTask.execution.tabId !== endpoint.tab.tabId ||
      publicTask.execution.convId !== task.execution.convId
    ) {
      throw new Error("Remote Control Server rejected the resumed execution context");
    }
    const resumed = RemoteTaskSchema.parse({ ...task, ...publicTask });
    this.sequences.set(task.taskId, publicTask.execution.lastSequence);
    const active = this.active.get(task.taskId);
    this.active.set(task.taskId, {
      executionToken: task.executionToken,
      ...(active?.controller === undefined ? {} : { controller: active.controller }),
    });
    return resumed;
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
  }

  async report(
    taskId: string,
    executionToken: string,
    type: EventType,
    payload: Record<string, unknown>,
    sequence?: number,
  ): Promise<number> {
    if (!executionToken) throw new Error("Remote execution token is missing");
    const previous = this.eventQueues.get(taskId) ?? Promise.resolve();
    const queued = previous.then(async () => {
      const nextSequence =
        sequence ?? (await this.options.allocateSequence(taskId, this.sequences.get(taskId) ?? 0));
      this.sequences.set(taskId, Math.max(this.sequences.get(taskId) ?? 0, nextSequence));
      const settings = await this.options.settings();
      await this.request(
        settings,
        `/remote-control/tasks/${encodeURIComponent(taskId)}/event`,
        "POST",
        {
          executionToken,
          sequence: nextSequence,
          type,
          result: typeof payload.result === "string" ? payload.result : "",
          error: typeof payload.error === "string" ? payload.error : "",
        },
      );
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
    await Promise.all(
      [...this.active].map(([taskId, { executionToken }]) =>
        this.report(taskId, executionToken, "running", {}).catch(() => undefined),
      ),
    );
  }

  private async pollEndpoint(settings: ServerSettings, endpoint: RemoteEndpoint): Promise<void> {
    const key = endpointKey(endpoint);
    if (this.polling.has(key)) return;
    const operation = this.pullEndpoint(settings, endpoint);
    this.polling.set(key, operation);
    try {
      await operation;
    } finally {
      if (this.polling.get(key) === operation) this.polling.delete(key);
    }
  }

  private async pullEndpoint(settings: ServerSettings, endpoint: RemoteEndpoint): Promise<void> {
    const openingTaskId = this.options.openingTaskId(endpoint);
    let raw: unknown;
    if (openingTaskId) {
      await this.request(settings, "/remote-control/pull", "POST", {
        endpoint,
        registerOnly: true,
      });
      const handoff = await this.request(
        settings,
        `/remote-control/tasks/${encodeURIComponent(openingTaskId)}/handoff`,
        "POST",
        endpoint,
      );
      const handoffValue = (await handoff.json()) as Record<string, unknown>;
      raw = {
        task: handoffValue.task,
        claimToken: handoffValue.claimToken,
        cancelCommands: [],
      };
    } else {
      const response = await this.request(settings, "/remote-control/pull", "POST", {
        endpoint,
      });
      raw = await response.json();
    }
    const value = parsePullResponse(raw);
    for (const input of value.cancelCommands) {
      const command = RemoteCancelCommandSchema.parse(input);
      this.active.get(command.taskId)?.controller?.abort();
      this.options.cancel?.(command.taskId);
    }
    if (value.task === null) return;
    const task = RemotePublicTaskSchema.parse(value.task);
    const claimToken = value.claimToken;
    if (!claimToken || this.seen.has(task.taskId)) return;

    if (task.action === "tab.open_run" && !openingTaskId) {
      const response = await this.request(
        settings,
        `/remote-control/tasks/${encodeURIComponent(task.taskId)}/open`,
        "POST",
        { claimToken, endpoint },
      );
      const result = (await response.json()) as { duplicate?: unknown };
      if (result.duplicate === true || this.opened.has(task.taskId)) return;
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

    await this.acceptAndExecute(
      task,
      claimToken,
      endpoint,
      openingTaskId ? () => this.options.clearOpeningTaskId(endpoint, openingTaskId) : undefined,
    );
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
      // 准备阶段并不全是确定性失败：resolveTarget 里含数据库读写与 workflow 加载，
      // 这些瞬时异常重试就能自愈。把它们也标记 seen 会让任务被永久放弃。
      // 只有确定性失败（claim 归属不符、目标文档已换）才上报取消并丢弃准备态。
      if (!isDeterministicPrepareFailure(error)) {
        throw error;
      }
      this.seen.add(task.taskId);
      await this.abandonPrepared(task.taskId, error);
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

  /**
   * 准备阶段失败时 claim 已落库，服务端仍在等终态。
   * 此时还没有 executionToken，无法走 /event 上报，只能由客户端就地取消该任务并清掉本地准备态，
   * 否则每个轮询周期都会重放同一条无法完成的任务。
   */
  private async abandonPrepared(taskId: string, error: unknown): Promise<void> {
    this.options.reportDiagnostic?.("remote-control:prepare-target", { taskId, error });
    try {
      const settings = await this.options.settings();
      if (settings.url) {
        await this.request(
          settings,
          `/remote-control/tasks/${encodeURIComponent(taskId)}/cancel`,
          "POST",
          {},
        );
      }
    } catch {
      // 服务端取消是尽力而为；本地准备态无论如何都要清掉。
    }
    await this.options.discardPrepared(taskId).catch(() => undefined);
  }

  private async pollContinuously(): Promise<void> {
    let delayMs = 20_000;
    let failures = 0;
    while (!this.lifecycle.signal.aborted) {
      await waitForRetry(delayMs, this.lifecycle.signal);
      if (this.lifecycle.signal.aborted) return;
      try {
        await this.pull();
        failures = 0;
        delayMs = 20_000;
      } catch {
        if (this.lifecycle.signal.aborted) return;
        failures += 1;
        delayMs = Math.round(
          Math.min(60_000, 1_000 * 2 ** Math.min(6, failures - 1)) * (0.85 + Math.random() * 0.3),
        );
      }
    }
  }

  private async accept(
    task: ReturnType<typeof RemotePublicTaskSchema.parse> | RemoteTask,
    claimToken: string,
    endpoint: RemoteEndpoint,
    target: { tabId: string; convId: string },
  ): Promise<RemoteTask> {
    if (endpoint.tab.tabId !== target.tabId) {
      throw new Error("Remote target Tab does not match its registered endpoint");
    }
    const settings = await this.options.settings();
    const response = await this.request(
      settings,
      `/remote-control/tasks/${encodeURIComponent(task.taskId)}/accept`,
      "POST",
      {
        claimToken,
        clientId: this.options.clientId,
        tabId: target.tabId,
        documentId: endpoint.documentId,
        convId: target.convId,
      },
    );
    const value = (await response.json()) as {
      task?: unknown;
      executionToken?: unknown;
      executionId?: unknown;
    };
    const accepted = RemotePublicTaskSchema.parse(value.task);
    if (typeof value.executionToken !== "string" || !value.executionToken) {
      throw new Error("Remote accept did not return an execution token");
    }
    if (typeof value.executionId !== "string" || !value.executionId) {
      throw new Error("Remote accept did not return an execution id");
    }
    if (accepted.execution?.id !== value.executionId) {
      throw new Error("Remote accept execution identity does not match its task");
    }
    return RemoteTaskSchema.parse({
      ...accepted,
      claimToken,
      executionToken: value.executionToken,
      ...((task as RemoteTask).openTabPrepared === true ? { openTabPrepared: true } : {}),
    });
  }

  private async request(
    settings: ServerSettings,
    endpoint: string,
    method: "GET" | "POST",
    body?: unknown,
  ) {
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs ?? 8_000);
    const response = await this.fetcher(serverApiUrl(settings.url, endpoint), {
      method,
      signal: AbortSignal.any([this.lifecycle.signal, timeout]),
      headers: serverRequestHeaders(
        settings,
        body === undefined ? {} : { "content-type": "application/json" },
      ),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "omit",
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Remote Control HTTP ${response.status}`);
    return response;
  }
}
