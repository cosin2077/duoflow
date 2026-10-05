import {
  RemoteCancelCommandSchema,
  type RemoteEndpoint,
  RemoteEndpointSchema,
  RemotePublicTaskSchema,
  type RemoteTask,
  RemoteTaskSchema,
  type ServerSettings,
} from "@web-assist/contracts";

import { type ServerFetcher, serverRequestHeaders } from "../server/client";
import { serverApiUrl } from "../server/types";

type EventType = "running" | "completed" | "failed" | "cancelled" | "uncertain";
const CLIENT_ID_STORAGE_KEY = "web-assist.remote-control.client-id";
const DOCUMENT_SEQUENCE_STORAGE_KEY = "web-assist.remote-control.document-sequences";
let documentSequenceQueue: Promise<unknown> = Promise.resolve();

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

  async pull(waitMs = 0): Promise<void> {
    if (this.lifecycle.signal.aborted) return;
    const settings = await this.options.settings();
    if (!settings.url) return;
    const endpoints = (await this.options.endpoints()).map((input) =>
      RemoteEndpointSchema.parse(input),
    );
    const results = await Promise.allSettled(
      endpoints.map((endpoint) => this.pollEndpoint(settings, endpoint, waitMs)),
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
      waitMs: 0,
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
    this.active.set(task.taskId, { executionToken: task.executionToken });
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

  private async pollEndpoint(
    settings: ServerSettings,
    endpoint: RemoteEndpoint,
    waitMs: number,
  ): Promise<void> {
    const key = endpointKey(endpoint);
    if (this.polling.has(key)) return;
    const operation = this.pullEndpoint(settings, endpoint, waitMs);
    this.polling.set(key, operation);
    try {
      await operation;
    } finally {
      if (this.polling.get(key) === operation) this.polling.delete(key);
    }
  }

  private async pullEndpoint(
    settings: ServerSettings,
    endpoint: RemoteEndpoint,
    waitMs: number,
  ): Promise<void> {
    const openingTaskId = this.options.openingTaskId(endpoint);
    let raw: unknown;
    if (openingTaskId) {
      await this.request(settings, "/remote-control/pull", "POST", {
        endpoint,
        waitMs: 0,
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
        waitMs,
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
    const target = await this.options.prepareTarget(
      task,
      withoutOpeningMarker(endpoint),
      claimToken,
    );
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
