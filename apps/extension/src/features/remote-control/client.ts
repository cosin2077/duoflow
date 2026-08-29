import {
  RemoteCancelCommandSchema,
  type RemoteClient,
  RemotePublicTaskSchema,
  type RemoteTask,
  RemoteTaskSchema,
  type ServerSettings,
} from "@web-assist/contracts";

import { type ServerFetcher, serverRequestHeaders } from "../server/client";
import { serverApiUrl } from "../server/types";

type EventType = "running" | "completed" | "failed" | "cancelled" | "uncertain";
const CLIENT_ID_STORAGE_KEY = "web-assist.remote-control.client-id";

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

type ClientSnapshot = Omit<RemoteClient, "clientId" | "updatedAt">;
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
  client(): Promise<ClientSnapshot>;
  persistClaim(
    task: ReturnType<typeof RemotePublicTaskSchema.parse>,
    claimToken: string,
  ): Promise<void>;
  prepareTarget(
    task: ReturnType<typeof RemotePublicTaskSchema.parse>,
    client: RemoteClient,
    claimToken: string,
  ): Promise<ResolvedRemoteTarget>;
  commitAcceptance(task: RemoteTask): Promise<void>;
  discardPrepared(taskId: string): Promise<void>;
  allocateSequence(taskId: string, observedSequence: number): Promise<number>;
  execute(task: RemoteTask, signal: AbortSignal): Promise<void>;
  cancel?(taskId: string): void;
  fetch?: ServerFetcher;
  requestTimeoutMs?: number;
  continuousPolling?: boolean;
}

export class RemoteControlClient {
  private readonly fetcher: ServerFetcher;
  private readonly lifecycle = new AbortController();
  private readonly seen = new Set<string>();
  private readonly active = new Map<string, ActiveRemoteExecution>();
  private readonly sequences = new Map<string, number>();
  private readonly eventQueues = new Map<string, Promise<void>>();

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

  async pull(waitMs = 0): Promise<void> {
    const settings = await this.options.settings();
    if (!settings.url) return;
    const client: RemoteClient = {
      clientId: this.options.clientId,
      ...(await this.options.client()),
    };
    const response = await this.request(settings, "/remote-control/pull", "POST", {
      client,
      waitMs,
    });
    const value = (await response.json()) as {
      task?: unknown;
      claimToken?: unknown;
      cancelCommands?: unknown[];
    };
    for (const input of value.cancelCommands ?? []) {
      const command = RemoteCancelCommandSchema.parse(input);
      this.active.get(command.taskId)?.controller?.abort();
      this.options.cancel?.(command.taskId);
    }
    if (value.task === null || value.task === undefined) return;
    const task = RemotePublicTaskSchema.parse(value.task);
    const claimToken = typeof value.claimToken === "string" ? value.claimToken : "";
    if (!claimToken || this.seen.has(task.taskId)) return;
    await this.options.persistClaim(task, claimToken);
    const target = await this.options.prepareTarget(task, client, claimToken);
    let accepted: RemoteTask;
    try {
      accepted = await this.accept(task, claimToken, target);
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
    await this.options.commitAcceptance(accepted);
    this.seen.add(accepted.taskId);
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

  async recoverAcceptance(input: unknown): Promise<RemoteTask> {
    const task = RemoteTaskSchema.parse(input);
    if (!task.claimToken) throw new Error("Recovered Remote task has no claim token");
    const accepted = await this.accept(task, task.claimToken, {
      tabId: task.resolvedTabId,
      convId: task.resolvedConvId,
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

  private async pollContinuously(): Promise<void> {
    while (!this.lifecycle.signal.aborted) {
      try {
        await this.pull(25_000);
      } catch {
        if (this.lifecycle.signal.aborted) return;
        await waitForRetry(1_000, this.lifecycle.signal);
      }
    }
  }

  private async accept(
    task: ReturnType<typeof RemotePublicTaskSchema.parse> | RemoteTask,
    claimToken: string,
    target: { tabId: string; convId: string },
  ): Promise<RemoteTask> {
    const settings = await this.options.settings();
    const response = await this.request(
      settings,
      `/remote-control/tasks/${encodeURIComponent(task.taskId)}/accept`,
      "POST",
      {
        claimToken,
        clientId: this.options.clientId,
        tabId: target.tabId,
        convId: target.convId,
      },
    );
    const value = (await response.json()) as { task?: unknown; executionToken?: unknown };
    const accepted = RemotePublicTaskSchema.parse(value.task);
    if (typeof value.executionToken !== "string" || !value.executionToken) {
      throw new Error("Remote accept did not return an execution token");
    }
    return RemoteTaskSchema.parse({
      ...accepted,
      claimToken,
      executionToken: value.executionToken,
    });
  }

  private async request(
    settings: ServerSettings,
    endpoint: string,
    method: "GET" | "POST",
    body?: unknown,
  ) {
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs ?? 30_000);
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
