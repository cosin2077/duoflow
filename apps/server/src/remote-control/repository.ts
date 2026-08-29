import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import {
  type RemoteClient,
  RemoteClientSchema,
  type RemoteEventRequest,
  type RemotePublicTask,
  RemotePublicTaskSchema,
  type RemoteTaskCreate,
  RemoteTaskCreateSchema,
} from "@web-assist/contracts";

import { ServerError } from "../errors";
import { atomicWriteJson, readJson } from "../storage";

const CLAIM_TTL_MS = 30_000;
const CLIENT_TTL_MS = 90_000;
const EXECUTION_STALE_MS = 5 * 60_000;
const TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60_000;
const MAX_ACTIVE_TASKS = 1_000;
const terminal = new Set<RemotePublicTask["status"]>(["completed", "failed", "cancelled"]);

type InternalClaim = NonNullable<RemotePublicTask["claim"]> & { token: string };
type InternalExecution = NonNullable<RemotePublicTask["execution"]> & {
  token: string;
  claimToken: string;
};
type InternalTask = Omit<RemotePublicTask, "claim" | "execution"> & {
  claim: InternalClaim | null;
  execution: InternalExecution | null;
  requestHash: string;
};

interface StoredRemoteControl {
  tasks: InternalTask[];
  clients: Record<string, RemoteClient>;
}

const empty = (): StoredRemoteControl => ({ tasks: [], clients: {} });
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

function publicTask(task: InternalTask): RemotePublicTask {
  const { requestHash: _requestHash, claim, execution, ...base } = task;
  return RemotePublicTaskSchema.parse({
    ...base,
    claim:
      claim === null
        ? null
        : {
            clientId: claim.clientId,
            leaderTabId: claim.leaderTabId,
            claimedAt: claim.claimedAt,
            expiresAt: claim.expiresAt,
          },
    execution:
      execution === null
        ? null
        : {
            clientId: execution.clientId,
            tabId: execution.tabId,
            convId: execution.convId,
            acceptedAt: execution.acceptedAt,
            lastEventAt: execution.lastEventAt,
            lastSequence: execution.lastSequence,
            lastEventHash: execution.lastEventHash,
          },
  });
}

function internalTask(value: unknown): InternalTask {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Remote task storage is invalid");
  }
  const record = value as Record<string, unknown>;
  const rawClaim =
    record.claim && typeof record.claim === "object" && !Array.isArray(record.claim)
      ? (record.claim as Record<string, unknown>)
      : undefined;
  const rawExecution =
    record.execution && typeof record.execution === "object" && !Array.isArray(record.execution)
      ? (record.execution as Record<string, unknown>)
      : undefined;
  const parsed = publicTask({
    ...(record as unknown as InternalTask),
    claim:
      rawClaim === undefined
        ? null
        : ({ ...rawClaim, token: String(rawClaim.token ?? "") } as InternalClaim),
    execution:
      rawExecution === undefined
        ? null
        : ({
            ...rawExecution,
            token: String(rawExecution.token ?? ""),
            claimToken: String(rawExecution.claimToken ?? ""),
          } as InternalExecution),
    requestHash: String(record.requestHash ?? ""),
  });
  return {
    ...parsed,
    claim: parsed.claim === null ? null : { ...parsed.claim, token: String(rawClaim?.token ?? "") },
    execution:
      parsed.execution === null
        ? null
        : {
            ...parsed.execution,
            token: String(rawExecution?.token ?? ""),
            claimToken: String(rawExecution?.claimToken ?? ""),
          },
    requestHash: String(record.requestHash ?? ""),
  };
}

function matches(task: InternalTask, client: RemoteClient): boolean {
  if (task.target.clientId && task.target.clientId !== client.clientId) return false;
  if (task.action === "tab.open_run") return true;
  if (task.target.tabId && !client.tabs.some(({ tabId }) => tabId === task.target.tabId))
    return false;
  if (
    task.target.host &&
    !client.tabs.some(
      ({ host, tabId }) =>
        host === task.target.host && (!task.target.tabId || tabId === task.target.tabId),
    )
  ) {
    return false;
  }
  return true;
}

export class RemoteControlRepository {
  private static readonly pendingByRoot = new Map<string, Promise<void>>();
  private static readonly waitersByRoot = new Map<string, Set<() => void>>();

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  async create(input: RemoteTaskCreate): Promise<{ task: RemotePublicTask; created: boolean }> {
    const create = RemoteTaskCreateSchema.parse(input);
    return this.update((store) => {
      this.sweep(store);
      const requestHash = hash(create);
      const duplicate = store.tasks.find(
        ({ idempotencyKey }) => idempotencyKey && idempotencyKey === create.idempotencyKey,
      );
      if (duplicate) {
        if (duplicate.requestHash !== requestHash) {
          throw new ServerError(409, "idempotencyKey 已被不同任务使用");
        }
        return { task: publicTask(duplicate), created: false };
      }
      if (store.tasks.filter(({ status }) => !terminal.has(status)).length >= MAX_ACTIVE_TASKS) {
        throw new ServerError(429, "未完成的 Remote Control 任务已达上限");
      }
      const timestamp = this.now();
      const task: InternalTask = {
        v: 1,
        taskId: `rt_${randomUUID()}`,
        idempotencyKey: create.idempotencyKey,
        action: create.action,
        target: create.target,
        input: create.input,
        resolvedClientId: "",
        resolvedTabId: "",
        resolvedConvId: "",
        status: "queued",
        blockedReason: Object.values(store.clients).some((client) => matchesTask(create, client))
          ? ""
          : "waiting_target",
        claim: null,
        execution: null,
        result: "",
        error: "",
        requestHash,
        createdAt: timestamp,
        updatedAt: timestamp,
        expiresAt: timestamp + create.expiresInMs,
        finishedAt: null,
      };
      store.tasks.push(task);
      return { task: publicTask(task), created: true };
    });
  }

  async get(taskId: string): Promise<RemotePublicTask | undefined> {
    return this.update((store) => {
      this.sweep(store);
      const task = store.tasks.find((candidate) => candidate.taskId === taskId);
      return task === undefined ? undefined : publicTask(task);
    });
  }

  async claim(
    inputClient: Omit<RemoteClient, "updatedAt">,
    waitMs = 0,
    signal?: AbortSignal,
  ): Promise<{
    task: RemotePublicTask | null;
    claimToken: string;
    cancelCommands: Array<{ taskId: string; executionToken: string; tabId: string }>;
  }> {
    const boundedWait = Math.max(0, Math.min(25_000, waitMs));
    const deadline = this.now() + boundedWait;
    while (true) {
      signal?.throwIfAborted();
      const claimed = await this.update((store) => {
        const client = RemoteClientSchema.parse({ ...inputClient, updatedAt: this.now() });
        store.clients[client.clientId] = client;
        this.sweep(store);
        for (const task of store.tasks) {
          if (task.status !== "queued") continue;
          task.blockedReason = Object.values(store.clients).some((known) => matches(task, known))
            ? ""
            : "waiting_target";
        }
        const task = store.tasks
          .filter((candidate) => candidate.status === "queued" && matches(candidate, client))
          .sort(
            (left, right) =>
              left.createdAt - right.createdAt || left.taskId.localeCompare(right.taskId),
          )[0];
        let result: { task: RemotePublicTask | null; claimToken: string };
        if (task === undefined) {
          result = { task: null, claimToken: "" };
        } else {
          const timestamp = this.now();
          const claimToken = `claim_${randomUUID()}`;
          task.status = "claimed";
          task.blockedReason = "";
          task.claim = {
            token: claimToken,
            clientId: client.clientId,
            leaderTabId: client.leaderTabId,
            claimedAt: timestamp,
            expiresAt: timestamp + CLAIM_TTL_MS,
          };
          task.updatedAt = timestamp;
          result = { task: publicTask(task), claimToken };
        }
        return {
          ...result,
          cancelCommands: store.tasks.flatMap((candidate) =>
            candidate.status === "cancel_requested" &&
            candidate.execution?.clientId === client.clientId
              ? [
                  {
                    taskId: candidate.taskId,
                    executionToken: candidate.execution.token,
                    tabId: candidate.execution.tabId,
                  },
                ]
              : [],
          ),
        };
      });
      if (claimed.task !== null || this.now() >= deadline) return claimed;
      await this.waitForChange(Math.max(1, deadline - this.now()), signal);
    }
  }

  async accept(
    taskId: string,
    claimToken: string,
    target: { clientId: string; tabId: string; convId: string },
  ): Promise<{ task: RemotePublicTask; executionToken: string }> {
    return this.update((store) => {
      this.sweep(store);
      const task = store.tasks.find((candidate) => candidate.taskId === taskId);
      if (!task) throw new ServerError(404, "Remote Control 任务不存在");
      if (task.execution) {
        const same =
          task.execution.claimToken === claimToken &&
          task.execution.clientId === target.clientId &&
          task.execution.tabId === target.tabId &&
          task.execution.convId === target.convId;
        if (!same) throw new ServerError(409, "claimToken 无效或接受目标不一致");
        return { task: publicTask(task), executionToken: task.execution.token };
      }
      if (
        task.status !== "claimed" ||
        !task.claim ||
        task.claim.token !== claimToken ||
        task.claim.expiresAt <= this.now() ||
        task.claim.clientId !== target.clientId
      ) {
        throw new ServerError(409, "claimToken 无效或已过期");
      }
      const timestamp = this.now();
      const executionToken = `exec_${randomUUID()}`;
      task.resolvedClientId = target.clientId;
      task.resolvedTabId = target.tabId;
      task.resolvedConvId = target.convId;
      task.status = "dispatched";
      task.execution = {
        token: executionToken,
        claimToken,
        clientId: target.clientId,
        tabId: target.tabId,
        convId: target.convId,
        acceptedAt: timestamp,
        lastEventAt: timestamp,
        lastSequence: 0,
        lastEventHash: "",
      };
      task.claim = null;
      task.updatedAt = timestamp;
      return { task: publicTask(task), executionToken };
    });
  }

  async transition(
    taskId: string,
    executionToken: string,
    event: Omit<RemoteEventRequest, "executionToken">,
  ): Promise<{ task: RemotePublicTask; duplicate: boolean }> {
    return this.update((store) => {
      const task = store.tasks.find((candidate) => candidate.taskId === taskId);
      if (!task) throw new ServerError(404, "Remote Control 任务不存在");
      if (!task.execution || task.execution.token !== executionToken) {
        throw new ServerError(409, "executionToken 无效");
      }
      const eventHash = hash({ type: event.type, result: event.result, error: event.error });
      if (event.sequence <= task.execution.lastSequence) {
        if (
          event.sequence === task.execution.lastSequence &&
          eventHash === task.execution.lastEventHash
        ) {
          return { task: publicTask(task), duplicate: true };
        }
        throw new ServerError(409, "事件 sequence 重复或乱序");
      }
      const allowed = new Set(["dispatched", "running", "cancel_requested", "uncertain"]);
      if (!allowed.has(task.status)) throw new ServerError(409, `任务状态 ${task.status} 已结束`);
      const timestamp = this.now();
      if (event.type === "queued") {
        if (task.status !== "dispatched" && task.status !== "cancel_requested") {
          throw new ServerError(409, `任务状态 ${task.status} 不接受 queued`);
        }
      } else if (event.type === "running") {
        if (task.status !== "cancel_requested") task.status = "running";
      } else if (event.type === "uncertain") {
        task.status = "uncertain";
        task.blockedReason = event.error || "执行结果不确定";
      } else {
        task.status = event.type;
        task.result = event.type === "completed" ? event.result : "";
        task.error = event.type === "failed" ? event.error || "远程任务执行失败" : "";
        task.finishedAt = timestamp;
        task.blockedReason = "";
      }
      task.execution.lastSequence = event.sequence;
      task.execution.lastEventHash = eventHash;
      task.execution.lastEventAt = timestamp;
      task.updatedAt = timestamp;
      return { task: publicTask(task), duplicate: false };
    });
  }

  async cancel(taskId: string): Promise<RemotePublicTask> {
    return this.update((store) => {
      this.sweep(store);
      const task = store.tasks.find((candidate) => candidate.taskId === taskId);
      if (!task) throw new ServerError(404, "Remote Control 任务不存在");
      if (terminal.has(task.status)) return publicTask(task);
      const timestamp = this.now();
      if (task.status === "queued" || task.status === "claimed") {
        task.status = "cancelled";
        task.claim = null;
        task.finishedAt = timestamp;
      } else {
        task.status = "cancel_requested";
        task.blockedReason = "Controller 请求取消";
      }
      task.updatedAt = timestamp;
      return publicTask(task);
    });
  }

  async disconnect(clientId: string): Promise<{ disconnected: true; changed: number }> {
    return this.update((store) => {
      delete store.clients[clientId];
      const timestamp = this.now();
      let changed = 0;
      for (const task of store.tasks) {
        if (task.status === "claimed" && task.claim?.clientId === clientId) {
          task.status = "queued";
          task.claim = null;
        } else if (
          (task.status === "dispatched" ||
            task.status === "running" ||
            task.status === "cancel_requested") &&
          task.execution?.clientId === clientId
        ) {
          task.status = "uncertain";
          task.blockedReason = "执行 Client 已主动断开";
        } else {
          continue;
        }
        task.updatedAt = timestamp;
        changed += 1;
      }
      return { disconnected: true, changed };
    });
  }

  async clients(): Promise<RemoteClient[]> {
    return this.update((store) => {
      this.sweep(store);
      return Object.values(store.clients).sort((left, right) =>
        left.clientId.localeCompare(right.clientId),
      );
    });
  }

  private sweep(store: StoredRemoteControl): void {
    const timestamp = this.now();
    for (const [clientId, client] of Object.entries(store.clients)) {
      if (timestamp - (client.updatedAt ?? 0) > CLIENT_TTL_MS) delete store.clients[clientId];
    }
    for (const task of store.tasks) {
      if ((task.status === "queued" || task.status === "claimed") && timestamp >= task.expiresAt) {
        task.status = "failed";
        task.error = "远程任务已过期";
        task.finishedAt = timestamp;
        task.claim = null;
        task.updatedAt = timestamp;
      } else if (task.status === "claimed" && task.claim && timestamp >= task.claim.expiresAt) {
        task.status = "queued";
        task.claim = null;
        task.updatedAt = timestamp;
      } else if (
        (task.status === "dispatched" ||
          task.status === "running" ||
          task.status === "cancel_requested") &&
        task.execution &&
        timestamp - task.execution.lastEventAt >= EXECUTION_STALE_MS
      ) {
        task.status = "uncertain";
        task.blockedReason = "执行超过 5 分钟无状态更新，等待迟到结果";
        task.updatedAt = timestamp;
      }
    }
    store.tasks = store.tasks.filter(
      (task) =>
        !terminal.has(task.status) ||
        task.finishedAt === null ||
        timestamp - task.finishedAt <= TERMINAL_RETENTION_MS,
    );
  }

  private async read(): Promise<StoredRemoteControl> {
    const value = await readJson(path.join(this.root, "state.json"));
    if (value === undefined) return empty();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Remote Control storage is invalid");
    }
    const candidate = value as { tasks?: unknown; clients?: unknown };
    return {
      tasks: Array.isArray(candidate.tasks) ? candidate.tasks.map(internalTask) : [],
      clients:
        candidate.clients &&
        typeof candidate.clients === "object" &&
        !Array.isArray(candidate.clients)
          ? Object.fromEntries(
              Object.entries(candidate.clients).map(([id, client]) => [
                id,
                RemoteClientSchema.parse(client),
              ]),
            )
          : {},
    };
  }

  private async update<T>(mutate: (store: StoredRemoteControl) => T): Promise<T> {
    const execute = async () => {
      const store = await this.read();
      const result = mutate(store);
      await atomicWriteJson(path.join(this.root, "state.json"), store);
      this.notify();
      return result;
    };
    const pending = RemoteControlRepository.pendingByRoot.get(this.root) ?? Promise.resolve();
    const result = pending.then(execute, execute);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    RemoteControlRepository.pendingByRoot.set(this.root, settled);
    void settled.finally(() => {
      if (RemoteControlRepository.pendingByRoot.get(this.root) === settled) {
        RemoteControlRepository.pendingByRoot.delete(this.root);
      }
    });
    return result;
  }

  private notify(): void {
    for (const resolve of RemoteControlRepository.waitersByRoot.get(this.root) ?? []) resolve();
    RemoteControlRepository.waitersByRoot.delete(this.root);
  }

  private waitForChange(waitMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const waiters = RemoteControlRepository.waitersByRoot.get(this.root) ?? new Set();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        waiters.delete(finish);
        if (waiters.size === 0) RemoteControlRepository.waitersByRoot.delete(this.root);
      };
      const finish = () => {
        cleanup();
        resolve();
      };
      const abort = () => {
        cleanup();
        reject(signal?.reason ?? new DOMException("Remote Control pull aborted", "AbortError"));
      };
      if (signal?.aborted) {
        abort();
        return;
      }
      waiters.add(finish);
      RemoteControlRepository.waitersByRoot.set(this.root, waiters);
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(finish, waitMs);
    });
  }
}

function matchesTask(task: RemoteTaskCreate, client: RemoteClient): boolean {
  return matches(
    {
      v: 1,
      taskId: "pending",
      ...task,
      resolvedClientId: "",
      resolvedTabId: "",
      resolvedConvId: "",
      status: "queued",
      blockedReason: "",
      claim: null,
      execution: null,
      result: "",
      error: "",
      createdAt: 0,
      updatedAt: 0,
      expiresAt: task.expiresInMs,
      finishedAt: null,
      requestHash: "",
    },
    client,
  );
}
