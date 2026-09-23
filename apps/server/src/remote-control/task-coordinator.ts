import crypto from "node:crypto";
import { AppError } from "../shared/errors.js";
import { JsonRemoteTaskRepository } from "./json-task-repository.js";
import type {
  ConversationMode,
  PublicRemoteTask,
  RemoteAction,
  RemoteClient,
  RemoteExecution,
  RemoteTarget,
  RemoteTask,
  RemoteTaskStatus,
} from "./model.js";
import type { RemoteTaskRepository } from "./task-repository.js";

const TERMINAL = new Set<RemoteTaskStatus>(["completed", "failed", "cancelled"]);
const ACTIONS = new Set<RemoteAction>(["agent.run", "agent.steer", "tab.open_run"]);
const MODES = new Set<ConversationMode>(["last", "new", "id"]);
const TASK_TEXT_MAX = 32 * 1024;
const TASK_RESULT_MAX = 64 * 1024;
const MAX_TTL = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_TTL = 60 * 60 * 1000;
const CLAIM_TTL = 30 * 1000;
const CLIENT_TTL = 90 * 1000;
const EXECUTION_STALE_MS = 5 * 60 * 1000;
const LATE_RESULT_WINDOW_MS = 5 * 60 * 1000;
const ACTIVE_TASK_MAX = 1000;
const TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const CANCEL_RETRY_MS = 25_000;
const DEADLINE_STATUSES = new Set<RemoteTaskStatus>(["cancel_requested", "uncertain"]);

type UnknownRecord = Record<string, unknown>;
export interface RemoteTaskStoreOptions {
  readonly root: string;
  readonly repository?: RemoteTaskRepository;
  readonly storagePolicy?: import("../storage/storage-policy.js").StoragePolicy;
  readonly now?: () => number;
  readonly randomId?: (prefix: string) => string;
  readonly beforeWaitForChange?: () => Promise<void>;
  readonly warn?: (message: string) => void;
}

export interface RemoteTaskStore {
  create(input: unknown): Promise<{ task: PublicRemoteTask; created: boolean }>;
  get(taskId: string): Promise<PublicRemoteTask | null>;
  claim(
    client: unknown,
    waitMs?: number,
    signal?: AbortSignal,
  ): Promise<{
    task: PublicRemoteTask | null;
    claimToken: string;
    cancelCommands: Array<{ taskId: string; executionToken: string; tabId: string }>;
  }>;
  accept(
    taskId: string,
    claimToken: string,
    target: unknown,
  ): Promise<{ task: PublicRemoteTask; executionToken: string }>;
  transition(
    taskId: string,
    executionToken: string,
    event: unknown,
  ): Promise<{ task: PublicRemoteTask; duplicate: boolean }>;
  cancel(taskId: string): Promise<PublicRemoteTask>;
  disconnect(clientId: string): Promise<{ disconnected: true; changed: number }>;
  clients(): Promise<RemoteClient[]>;
  sweep(): Promise<{ changed: number }>;
  shutdown(): Promise<void>;
  ready(): Promise<void>;
  stats(): Promise<RemoteTaskStats>;
}

export interface RemoteTaskStats {
  readonly statusCounts: Readonly<Partial<Record<RemoteTaskStatus, number>>>;
  readonly onlineClients: number;
  readonly activeLongPolls: number;
}

function record(value: unknown): UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function remoteString(value: unknown, name: string, maxLength: number, required = false): string {
  const result = String(value ?? "").trim();
  if (required && !result) throw new AppError(400, "REMOTE_INVALID_INPUT", `缺少 ${name}`);
  if (result.length > maxLength) {
    throw new AppError(400, "REMOTE_INVALID_INPUT", `${name} 超过 ${maxLength} 字符上限`);
  }
  return result;
}

function normalizeTaskInput(
  input: unknown,
  timestamp: number,
): {
  normalized: {
    idempotencyKey: string;
    action: RemoteAction;
    target: RemoteTarget;
    input: { text: string; url: string };
  };
  expiresAt: number;
  requestHash: string;
} {
  const raw = record(input);
  if (Object.keys(raw).length === 0)
    throw new AppError(400, "REMOTE_INVALID_INPUT", "任务参数格式无效");
  const action = remoteString(raw.action, "action", 32, true) as RemoteAction;
  if (!ACTIONS.has(action))
    throw new AppError(400, "REMOTE_INVALID_ACTION", `不支持的 action：${action}`);
  const rawTarget = record(raw.target);
  const rawConversation = record(rawTarget.conversation);
  const mode = remoteString(
    rawConversation.mode || "last",
    "conversation.mode",
    16,
  ) as ConversationMode;
  if (!MODES.has(mode))
    throw new AppError(400, "REMOTE_INVALID_INPUT", "conversation.mode 仅支持 last、new 或 id");
  const conversationId = remoteString(rawConversation.id, "conversation.id", 200);
  if (mode === "id" && !conversationId) {
    throw new AppError(
      400,
      "REMOTE_INVALID_INPUT",
      "conversation.mode 为 id 时必须提供 conversation.id",
    );
  }
  const rawInput = record(raw.input);
  const text = remoteString(rawInput.text, "input.text", TASK_TEXT_MAX, true);
  const url = remoteString(rawInput.url, "input.url", 4096);
  if (action === "tab.open_run") {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new AppError(400, "REMOTE_INVALID_URL", "tab.open_run 必须提供有效的 http/https URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new AppError(400, "REMOTE_INVALID_URL", "tab.open_run 仅允许 http/https URL");
    }
  }
  const numericTtl = Number(raw.expiresInMs);
  const expiresInMs = Number.isFinite(numericTtl) ? Math.floor(numericTtl) : DEFAULT_TTL;
  if (expiresInMs <= 0 || expiresInMs > MAX_TTL) {
    throw new AppError(400, "REMOTE_INVALID_INPUT", "expiresInMs 必须大于 0 且不超过 7 天");
  }
  const normalized = {
    idempotencyKey: remoteString(raw.idempotencyKey, "idempotencyKey", 200),
    action,
    target: {
      clientId: remoteString(rawTarget.clientId, "target.clientId", 200),
      tabId: remoteString(rawTarget.tabId, "target.tabId", 200),
      host: remoteString(rawTarget.host, "target.host", 512).toLowerCase(),
      conversation: { mode, id: conversationId },
    },
    input: { text, url },
  };
  return {
    normalized,
    expiresAt: timestamp + expiresInMs,
    requestHash: crypto
      .createHash("sha256")
      .update(JSON.stringify({ ...normalized, expiresInMs }), "utf8")
      .digest("hex"),
  };
}

function normalizeClient(value: unknown, timestamp: number): RemoteClient {
  const raw = record(value);
  if (Object.keys(raw).length === 0)
    throw new AppError(400, "REMOTE_INVALID_CLIENT", "缺少 client");
  const rawTabs = Array.isArray(raw.tabs) ? raw.tabs : [];
  if (rawTabs.length > 100)
    throw new AppError(400, "REMOTE_INVALID_CLIENT", "client.tabs 最多上报 100 个 Tab");
  return {
    clientId: remoteString(raw.clientId, "client.clientId", 200, true),
    clientName: remoteString(raw.clientName, "client.clientName", 200),
    leaderTabId: remoteString(raw.leaderTabId, "client.leaderTabId", 200, true),
    tabs: rawTabs.map((item) => {
      const tab = record(item);
      const recent = Array.isArray(tab.recentConversations) ? tab.recentConversations : [];
      return {
        tabId: remoteString(tab.tabId, "tab.tabId", 200, true),
        host: remoteString(tab.host, "tab.host", 512).toLowerCase(),
        url: remoteString(tab.url, "tab.url", 4096),
        title: remoteString(tab.title, "tab.title", 1000),
        state: remoteString(tab.state, "tab.state", 32),
        activeConvId: remoteString(tab.activeConvId, "tab.activeConvId", 200),
        recentConversations: recent.slice(0, 20).map((conversation) => {
          const rawConversation = record(conversation);
          return {
            id: remoteString(rawConversation.id, "conversation.id", 200, true),
            title: remoteString(rawConversation.title, "conversation.title", 300),
            updatedAt: Number(rawConversation.updatedAt) || 0,
          };
        }),
      };
    }),
    updatedAt: timestamp,
  };
}

function cloneTask(task: RemoteTask): RemoteTask {
  return structuredClone(task);
}

function enterState(task: RemoteTask, status: RemoteTaskStatus, timestamp: number): void {
  const was = task.status;
  task.status = status;
  if (DEADLINE_STATUSES.has(status)) {
    if (was !== status || !Number.isFinite(task.stateDeadlineAt)) {
      task.stateDeadlineAt = timestamp + LATE_RESULT_WINDOW_MS;
    }
  } else {
    task.stateDeadlineAt = null;
  }
}

function normalizePersistedTask(task: RemoteTask): { task: RemoteTask; changed: boolean } {
  const current = (task as RemoteTask & { stateDeadlineAt?: number | null }).stateDeadlineAt;
  const deadline = DEADLINE_STATUSES.has(task.status)
    ? Number.isFinite(current)
      ? current
      : task.updatedAt + LATE_RESULT_WINDOW_MS
    : null;
  if (current === deadline) return { task, changed: false };
  const next = cloneTask(task);
  next.stateDeadlineAt = deadline;
  return { task: next, changed: true };
}

export function publicRemoteTask(task: RemoteTask | null): PublicRemoteTask | null {
  if (!task) return null;
  const {
    requestHash: _requestHash,
    claim: rawClaim,
    execution: rawExecution,
    ...rest
  } = structuredClone(task);
  const claim = rawClaim ? (({ token: _token, ...publicClaim }) => publicClaim)(rawClaim) : null;
  const execution = rawExecution
    ? (({ token: _token, claimToken: _claimToken, ...publicExecution }) => publicExecution)(
        rawExecution,
      )
    : null;
  return { ...rest, claim, execution };
}

function exposeTask(task: RemoteTask): PublicRemoteTask {
  const result = publicRemoteTask(task);
  if (!result) throw new Error("无法公开 Remote Control 任务");
  return result;
}

export function createRemoteTaskStore(options: RemoteTaskStoreOptions): RemoteTaskStore {
  const now = options.now ?? Date.now;
  const randomId =
    options.randomId ?? ((prefix: string) => `${prefix}_${crypto.randomBytes(16).toString("hex")}`);
  const warn = options.warn ?? (() => undefined);
  const repository =
    options.repository ??
    new JsonRemoteTaskRepository(options.root, {
      warn,
      ...(options.storagePolicy ? { policy: options.storagePolicy } : {}),
    });
  const tasks = new Map<string, RemoteTask>();
  const idempotency = new Map<string, string>();
  const clients = new Map<string, RemoteClient>();
  const waiters = new Set<() => void>();
  const activePolls = new Map<string, Set<AbortController>>();
  const cancelDeliveredAt = new Map<string, number>();
  let initializePromise: Promise<void> | undefined;
  let mutationQueue: Promise<unknown> = Promise.resolve();
  let revision = 0;
  let shuttingDown = false;

  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutationQueue.then(operation, operation);
    mutationQueue = result.catch(() => undefined);
    return result;
  };

  const persist = async (task: RemoteTask): Promise<void> => {
    await repository.save(task);
  };

  const initialize = async (): Promise<void> => {
    initializePromise ??= (async () => {
      for (const loaded of await repository.loadAll()) {
        const normalized = normalizePersistedTask(loaded);
        if (normalized.changed) await persist(normalized.task);
        tasks.set(normalized.task.taskId, normalized.task);
        if (normalized.task.idempotencyKey)
          idempotency.set(normalized.task.idempotencyKey, normalized.task.taskId);
      }
    })();
    await initializePromise;
  };

  const notify = (): void => {
    revision += 1;
    for (const resolve of waiters) resolve();
    waiters.clear();
  };

  const taskMatchesClient = (
    task: Pick<RemoteTask, "action" | "target">,
    client: RemoteClient,
  ): boolean => {
    if (task.target.clientId && task.target.clientId !== client.clientId) return false;
    if (task.action === "tab.open_run") return true;
    if (task.target.tabId && !client.tabs.some((tab) => tab.tabId === task.target.tabId))
      return false;
    return (
      !task.target.host ||
      client.tabs.some(
        (tab) =>
          tab.host === task.target.host && (!task.target.tabId || tab.tabId === task.target.tabId),
      )
    );
  };

  const waitForChange = async (
    waitMs: number,
    observed: number,
    signal: AbortSignal,
  ): Promise<void> => {
    await new Promise<void>((resolve) => {
      let done = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (): void => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        waiters.delete(finish);
        resolve();
      };
      waiters.add(finish);
      signal.addEventListener("abort", finish, { once: true });
      if (revision !== observed || shuttingDown || signal.aborted) finish();
      else timer = setTimeout(finish, waitMs);
    });
  };

  const sweepLocked = async (): Promise<{ changed: number }> => {
    const timestamp = now();
    let changed = 0;
    for (const [clientId, client] of clients)
      if (timestamp - client.updatedAt > CLIENT_TTL) clients.delete(clientId);
    for (const task of [...tasks.values()]) {
      if (
        TERMINAL.has(task.status) &&
        task.finishedAt &&
        timestamp - task.finishedAt > TERMINAL_RETENTION_MS
      ) {
        await repository.delete(task.taskId);
        tasks.delete(task.taskId);
        cancelDeliveredAt.delete(task.taskId);
        if (task.idempotencyKey) idempotency.delete(task.idempotencyKey);
        changed += 1;
        continue;
      }
      const next = cloneTask(task);
      if (["queued", "claimed"].includes(next.status) && timestamp >= next.expiresAt) {
        enterState(next, "failed", timestamp);
        Object.assign(next, {
          error: "远程任务已过期",
          finishedAt: timestamp,
          updatedAt: timestamp,
          claim: null,
        });
      } else if (next.status === "claimed" && next.claim && timestamp >= next.claim.expiresAt) {
        enterState(next, "queued", timestamp);
        Object.assign(next, { claim: null, updatedAt: timestamp });
      } else if (
        ["dispatched", "running"].includes(next.status) &&
        next.execution &&
        timestamp - next.execution.lastEventAt >= EXECUTION_STALE_MS
      ) {
        Object.assign(next, {
          blockedReason: "执行超过 5 分钟无状态更新，等待迟到结果",
          updatedAt: timestamp,
        });
        enterState(next, "uncertain", timestamp);
      } else if (DEADLINE_STATUSES.has(next.status) && timestamp >= (next.stateDeadlineAt ?? 0)) {
        const timedOutStatus = next.status;
        enterState(next, timedOutStatus === "cancel_requested" ? "cancelled" : "failed", timestamp);
        Object.assign(next, {
          error:
            timedOutStatus === "cancel_requested"
              ? "取消请求超时，远程任务未确认终止"
              : "远程执行结果不确定窗口已超时",
          blockedReason:
            timedOutStatus === "cancel_requested"
              ? "等待取消确认超过 5 分钟"
              : "等待迟到终态事件超过 5 分钟",
          finishedAt: timestamp,
          updatedAt: timestamp,
        });
      } else continue;
      await persist(next);
      tasks.set(next.taskId, next);
      changed += 1;
    }
    if (changed) notify();
    return { changed };
  };

  const requireTask = (taskId: string): RemoteTask => {
    const task = tasks.get(taskId);
    if (!task) throw new AppError(404, "REMOTE_TASK_NOT_FOUND", "Remote Control 任务不存在");
    return task;
  };

  return {
    async create(input) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const timestamp = now();
        const { normalized, expiresAt, requestHash } = normalizeTaskInput(input, timestamp);
        const existingId = normalized.idempotencyKey
          ? idempotency.get(normalized.idempotencyKey)
          : undefined;
        if (existingId) {
          const existing = tasks.get(existingId);
          if (existing?.requestHash === requestHash)
            return { task: exposeTask(existing), created: false };
          throw new AppError(409, "REMOTE_IDEMPOTENCY_CONFLICT", "idempotencyKey 已被不同任务使用");
        }
        if (
          [...tasks.values()].filter((task) => !TERMINAL.has(task.status)).length >= ACTIVE_TASK_MAX
        ) {
          throw new AppError(429, "REMOTE_TASK_LIMIT", "未完成的 Remote Control 任务已达上限");
        }
        const task: RemoteTask = {
          v: 1,
          taskId: randomId("rt"),
          ...normalized,
          resolvedClientId: "",
          resolvedTabId: "",
          resolvedConvId: "",
          status: "queued",
          blockedReason: [...clients.values()].some((client) =>
            taskMatchesClient(normalized, client),
          )
            ? ""
            : "waiting_target",
          claim: null,
          execution: null,
          result: "",
          error: "",
          requestHash,
          createdAt: timestamp,
          updatedAt: timestamp,
          expiresAt,
          stateDeadlineAt: null,
          finishedAt: null,
        };
        await persist(task);
        tasks.set(task.taskId, task);
        if (task.idempotencyKey) idempotency.set(task.idempotencyKey, task.taskId);
        notify();
        return { task: exposeTask(task), created: true };
      });
    },
    async get(taskId) {
      await initialize();
      await serialize(sweepLocked);
      return publicRemoteTask(tasks.get(taskId) ?? null);
    },
    async claim(rawClient, waitMs = 0, signal) {
      const clientId = normalizeClient(rawClient, now()).clientId;
      const controller = new AbortController();
      const polls = activePolls.get(clientId) ?? new Set<AbortController>();
      activePolls.set(clientId, polls);
      polls.add(controller);
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      try {
        await initialize();
        const boundedWait = Math.max(0, Math.min(25_000, Number(waitMs) || 0));
        const deadline = now() + boundedWait;
        while (!shuttingDown && !controller.signal.aborted) {
          const observed = revision;
          const client = normalizeClient(rawClient, now());
          const claimed = await serialize(async () => {
            if (shuttingDown || controller.signal.aborted) return null;
            clients.set(client.clientId, client);
            await sweepLocked();
            let targetStateChanged = false;
            for (const queuedTask of [...tasks.values()].filter(
              (candidate) => candidate.status === "queued",
            )) {
              const blockedReason = [...clients.values()].some((knownClient) =>
                taskMatchesClient(queuedTask, knownClient),
              )
                ? ""
                : "waiting_target";
              if (queuedTask.blockedReason === blockedReason) continue;
              const refreshed = cloneTask(queuedTask);
              refreshed.blockedReason = blockedReason;
              refreshed.updatedAt = now();
              await persist(refreshed);
              tasks.set(refreshed.taskId, refreshed);
              targetStateChanged = true;
            }
            if (targetStateChanged) notify();
            const task = [...tasks.values()]
              .filter(
                (candidate) =>
                  candidate.status === "queued" && taskMatchesClient(candidate, client),
              )
              .sort((a, b) => a.createdAt - b.createdAt || a.taskId.localeCompare(b.taskId))[0];
            if (!task) return null;
            const timestamp = now();
            const claimToken = randomId("claim");
            const next = cloneTask(task);
            enterState(next, "claimed", timestamp);
            next.blockedReason = "";
            next.claim = {
              token: claimToken,
              clientId: client.clientId,
              leaderTabId: client.leaderTabId,
              claimedAt: timestamp,
              expiresAt: timestamp + CLAIM_TTL,
            };
            next.updatedAt = timestamp;
            await persist(next);
            tasks.set(next.taskId, next);
            return { task: exposeTask(next), claimToken };
          });
          if (shuttingDown || controller.signal.aborted) break;
          const cancelCommands = [...tasks.values()]
            .filter(
              (task): task is RemoteTask & { execution: RemoteExecution } =>
                task.status === "cancel_requested" && task.execution?.clientId === client.clientId,
            )
            .map((task) => ({
              taskId: task.taskId,
              executionToken: task.execution.token,
              tabId: task.execution.tabId,
            }));
          const newCancellation = cancelCommands.some(({ taskId }) => {
            const deliveredAt = cancelDeliveredAt.get(taskId);
            return deliveredAt === undefined || now() - deliveredAt >= CANCEL_RETRY_MS;
          });
          // 首次取消即时投递；未确认的重复取消等到下一轮结束，避免 pull 空转。
          if (claimed || newCancellation || now() >= deadline) {
            for (const { taskId } of cancelCommands) cancelDeliveredAt.set(taskId, now());
            return { ...(claimed ?? { task: null, claimToken: "" }), cancelCommands };
          }
          await options.beforeWaitForChange?.();
          await waitForChange(Math.max(1, deadline - now()), observed, controller.signal);
        }
        return { task: null, claimToken: "", cancelCommands: [] };
      } finally {
        signal?.removeEventListener("abort", abort);
        polls.delete(controller);
        if (!polls.size) activePolls.delete(clientId);
      }
    },
    async accept(taskId, claimToken, targetValue) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const task = requireTask(taskId);
        const target = record(targetValue);
        const clientId = remoteString(target.clientId, "clientId", 200, true);
        const tabId = remoteString(target.tabId, "tabId", 200, true);
        const convId = remoteString(target.convId, "convId", 200, true);
        if (task.execution) {
          if (
            task.execution.claimToken === claimToken &&
            task.execution.clientId === clientId &&
            task.execution.tabId === tabId &&
            task.execution.convId === convId
          ) {
            return { task: exposeTask(task), executionToken: task.execution.token };
          }
          throw new AppError(
            409,
            "REMOTE_CLAIM_CONFLICT",
            "claimToken 无效或已接受任务的目标不一致",
          );
        }
        if (task.status !== "claimed" || task.claim?.token !== claimToken)
          throw new AppError(409, "REMOTE_CLAIM_INVALID", "claimToken 无效或任务已不再可接受");
        if (now() >= task.claim.expiresAt)
          throw new AppError(409, "REMOTE_CLAIM_EXPIRED", "claim 已过期");
        if (clientId !== task.claim.clientId)
          throw new AppError(409, "REMOTE_CLAIM_CONFLICT", "接受任务的 Client 与 claim 不一致");
        const timestamp = now();
        const executionToken = randomId("exec");
        const next = cloneTask(task);
        enterState(next, "dispatched", timestamp);
        Object.assign(next, {
          resolvedClientId: clientId,
          resolvedTabId: tabId,
          resolvedConvId: convId,
          claim: null,
          updatedAt: timestamp,
        });
        next.execution = {
          token: executionToken,
          claimToken,
          clientId,
          tabId,
          convId,
          acceptedAt: timestamp,
          lastEventAt: timestamp,
          lastSequence: 0,
          lastEventHash: "",
        };
        await persist(next);
        tasks.set(next.taskId, next);
        return { task: exposeTask(next), executionToken };
      });
    },
    async transition(taskId, executionToken, eventValue) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const task = requireTask(taskId);
        if (task.execution?.token !== executionToken)
          throw new AppError(409, "REMOTE_EXECUTION_INVALID", "executionToken 无效");
        const event = record(eventValue);
        const sequence = Number(event.sequence);
        if (!Number.isSafeInteger(sequence) || sequence <= 0)
          throw new AppError(400, "REMOTE_SEQUENCE_INVALID", "sequence 必须为正整数");
        const type = remoteString(event.type, "type", 32, true) as RemoteTaskStatus;
        if (!["queued", "running", "completed", "failed", "cancelled", "uncertain"].includes(type))
          throw new AppError(400, "REMOTE_EVENT_INVALID", `不支持的事件类型：${type}`);
        const result = remoteString(event.result, "result", TASK_RESULT_MAX);
        const error = remoteString(event.error, "error", TASK_RESULT_MAX);
        const eventHash = crypto
          .createHash("sha256")
          .update(JSON.stringify({ type, result, error }), "utf8")
          .digest("hex");
        if (sequence <= task.execution.lastSequence) {
          if (
            sequence === task.execution.lastSequence &&
            eventHash === task.execution.lastEventHash
          )
            return { task: exposeTask(task), duplicate: true };
          throw new AppError(409, "REMOTE_SEQUENCE_CONFLICT", "事件 sequence 重复或乱序");
        }
        const next = cloneTask(task);
        const timestamp = now();
        if (type === "running") {
          if (!["dispatched", "running", "cancel_requested"].includes(next.status))
            throw new AppError(
              409,
              "REMOTE_STATE_CONFLICT",
              `任务状态 ${next.status} 不接受 running`,
            );
          if (next.status !== "cancel_requested") enterState(next, "running", timestamp);
        } else if (type === "queued") {
          if (!["dispatched", "cancel_requested"].includes(next.status))
            throw new AppError(
              409,
              "REMOTE_STATE_CONFLICT",
              `任务状态 ${next.status} 不接受 queued`,
            );
          if (next.status !== "cancel_requested") enterState(next, "queued", timestamp);
        } else if (type === "uncertain") {
          if (TERMINAL.has(next.status))
            throw new AppError(409, "REMOTE_STATE_CONFLICT", `任务状态 ${next.status} 已结束`);
          if (next.status !== "cancel_requested") {
            enterState(next, "uncertain", timestamp);
            next.blockedReason = error || "执行结果不确定";
          } else enterState(next, "cancel_requested", timestamp);
        } else {
          if (!["dispatched", "running", "cancel_requested", "uncertain"].includes(next.status))
            throw new AppError(409, "REMOTE_STATE_CONFLICT", `任务状态 ${next.status} 已结束`);
          enterState(next, type, timestamp);
          next.result = type === "completed" ? result : "";
          next.error = type === "failed" ? error || "远程任务执行失败" : "";
          next.finishedAt = timestamp;
          next.blockedReason = "";
        }
        const nextExecution = next.execution;
        if (!nextExecution) throw new Error("Remote Control execution 状态丢失");
        nextExecution.lastSequence = sequence;
        nextExecution.lastEventHash = eventHash;
        nextExecution.lastEventAt = timestamp;
        next.updatedAt = timestamp;
        await persist(next);
        tasks.set(next.taskId, next);
        if (TERMINAL.has(next.status)) cancelDeliveredAt.delete(taskId);
        notify();
        return { task: exposeTask(next), duplicate: false };
      });
    },
    async cancel(taskId) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const task = requireTask(taskId);
        if (TERMINAL.has(task.status)) return exposeTask(task);
        const next = cloneTask(task);
        const timestamp = now();
        if (["queued", "claimed"].includes(next.status)) {
          enterState(next, "cancelled", timestamp);
          Object.assign(next, { claim: null, finishedAt: timestamp });
        } else {
          enterState(next, "cancel_requested", timestamp);
          next.blockedReason = "Controller 请求取消";
        }
        next.updatedAt = timestamp;
        await persist(next);
        tasks.set(next.taskId, next);
        cancelDeliveredAt.delete(taskId);
        notify();
        return exposeTask(next);
      });
    },
    async disconnect(clientId) {
      await initialize();
      return serialize(async () => {
        const id = remoteString(clientId, "clientId", 200, true);
        await sweepLocked();
        for (const poll of activePolls.get(id) ?? []) poll.abort();
        clients.delete(id);
        let changed = 0;
        for (const task of tasks.values()) {
          if (task.execution?.clientId === id) cancelDeliveredAt.delete(task.taskId);
          const next = cloneTask(task);
          const timestamp = now();
          if (next.status === "claimed" && next.claim?.clientId === id) {
            enterState(next, "queued", timestamp);
            Object.assign(next, { claim: null, updatedAt: timestamp });
          } else if (
            ["dispatched", "running"].includes(next.status) &&
            next.execution?.clientId === id
          ) {
            enterState(next, "uncertain", timestamp);
            Object.assign(next, { blockedReason: "执行 Client 已主动断开", updatedAt: timestamp });
          } else continue;
          await persist(next);
          tasks.set(next.taskId, next);
          changed += 1;
        }
        notify();
        return { disconnected: true, changed };
      });
    },
    async clients() {
      await initialize();
      await serialize(sweepLocked);
      return [...clients.values()].sort((a, b) => a.clientId.localeCompare(b.clientId));
    },
    async sweep() {
      await initialize();
      return serialize(sweepLocked);
    },
    async shutdown() {
      shuttingDown = true;
      notify();
      await mutationQueue;
    },
    async ready() {
      await repository.ready();
      await initialize();
    },
    async stats() {
      await initialize();
      await serialize(sweepLocked);
      const statusCounts: Partial<Record<RemoteTaskStatus, number>> = {};
      for (const task of tasks.values())
        statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
      return { statusCounts, onlineClients: clients.size, activeLongPolls: waiters.size };
    },
  };
}
