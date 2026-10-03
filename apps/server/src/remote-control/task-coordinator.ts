import crypto from "node:crypto";
import { AppError } from "../shared/errors.js";
import { createEndpointRegistry } from "./endpoint-registry.js";
import { JsonRemoteTaskRepository } from "./json-task-repository.js";
import type {
  ConversationMode,
  PublicRemoteTask,
  RemoteAction,
  RemoteClient,
  RemoteEndpoint,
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
    registerOnly?: boolean,
  ): Promise<{
    task: PublicRemoteTask | null;
    claimToken: string;
    cancelCommands: Array<{ taskId: string; executionToken: string; tabId: string }>;
  }>;
  accept(
    taskId: string,
    claimToken: string,
    target: unknown,
  ): Promise<{ task: PublicRemoteTask; executionToken: string; executionId: string }>;
  transition(
    taskId: string,
    executionToken: string,
    event: unknown,
  ): Promise<{ task: PublicRemoteTask; duplicate: boolean }>;
  cancel(taskId: string): Promise<PublicRemoteTask>;
  navigate(taskId: string, token: string, url: string): Promise<PublicRemoteTask>;
  resume(
    taskId: string,
    token: string,
    endpoint: unknown,
    convId: string,
  ): Promise<PublicRemoteTask>;
  handoff(
    taskId: string,
    endpoint: unknown,
  ): Promise<{ task: PublicRemoteTask; claimToken: string }>;
  open(
    taskId: string,
    claimToken: string,
    endpoint: unknown,
  ): Promise<{ task: PublicRemoteTask; duplicate: boolean }>;
  disconnect(
    clientId: string,
    tabId?: string,
    documentId?: string,
  ): Promise<{ disconnected: true; changed: number }>;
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

function normalizeEndpoint(value: unknown, timestamp: number): RemoteEndpoint {
  const raw = record(value);
  if (!Number.isSafeInteger(raw.documentSequence) || Number(raw.documentSequence) <= 0)
    throw new AppError(400, "REMOTE_INVALID_INPUT", "documentSequence 必须为正整数");
  const tab = record(raw.tab);
  const recent = Array.isArray(tab.recentConversations) ? tab.recentConversations : [];
  return {
    clientId: remoteString(raw.clientId, "clientId", 200, true),
    clientName: remoteString(raw.clientName, "clientName", 200),
    documentId: remoteString(raw.documentId, "documentId", 200, true),
    documentSequence: Number(raw.documentSequence),
    tab: {
      tabId: remoteString(tab.tabId, "tabId", 200, true),
      host: remoteString(tab.host, "host", 512).toLowerCase(),
      url: remoteString(tab.url, "url", 4096),
      title: remoteString(tab.title, "title", 1000),
      state: remoteString(tab.state, "state", 32),
      activeConvId: remoteString(tab.activeConvId, "activeConvId", 200),
      recentConversations: recent.slice(0, 20).map((item) => {
        const conversation = record(item);
        return {
          id: remoteString(conversation.id, "conversation.id", 200, true),
          title: remoteString(conversation.title, "conversation.title", 300),
          updatedAt: Number(conversation.updatedAt) || 0,
        };
      }),
    },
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
  const registry = createEndpointRegistry(now);
  const cancelDeliveredAt = new Map<string, number>();
  let initializePromise: Promise<void> | undefined;
  let mutationQueue: Promise<unknown> = Promise.resolve();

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
        tasks.set(loaded.taskId, loaded);
        if (loaded.idempotencyKey) idempotency.set(loaded.idempotencyKey, loaded.taskId);
      }
    })();
    await initializePromise;
  };

  const notify = registry.notify;
  const taskMatchesEndpoint = (
    task: Pick<RemoteTask, "action" | "target">,
    endpoint: RemoteEndpoint,
  ): boolean => {
    if (task.target.clientId && task.target.clientId !== endpoint.clientId) return false;
    if (task.target.tabId && task.target.tabId !== endpoint.tab.tabId) return false;
    if (task.action === "tab.open_run") return true;
    if (task.target.host && task.target.host !== endpoint.tab.host) return false;
    if (task.action === "agent.steer" && endpoint.tab.state !== "running") return false;
    return true;
  };

  const sweepLocked = async (): Promise<{ changed: number }> => {
    const timestamp = now();
    let changed = 0;
    registry.sweep();
    for (const task of [...tasks.values()]) {
      if (task.finishedAt !== null && timestamp - task.finishedAt > TERMINAL_RETENTION_MS) {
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
      } else if (next.status === "opening" && next.opening && timestamp >= next.opening.expiresAt) {
        enterState(next, "uncertain", timestamp);
        Object.assign(next, {
          blockedReason: "开页已派发，目标未接纳，禁止自动重复开页",
          updatedAt: timestamp,
        });
      } else if (
        next.finishedAt === null &&
        DEADLINE_STATUSES.has(next.status) &&
        timestamp >= (next.stateDeadlineAt ?? 0)
      ) {
        const timedOutStatus = next.status;
        enterState(next, "uncertain", timestamp);
        next.stateDeadlineAt = null;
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
          [...tasks.values()].filter((task) => task.finishedAt === null).length >= ACTIVE_TASK_MAX
        ) {
          throw new AppError(429, "REMOTE_TASK_LIMIT", "未完成的 Remote Control 任务已达上限");
        }
        const task: RemoteTask = {
          taskId: randomId("rt"),
          ...normalized,
          resolvedClientId: "",
          resolvedTabId: "",
          resolvedConvId: "",
          status: "queued",
          blockedReason: registry
            .all()
            .some((endpoint) => taskMatchesEndpoint(normalized, endpoint))
            ? ""
            : "waiting_target",
          claim: null,
          execution: null,
          opening: null,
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
    async claim(rawEndpoint, waitMs = 0, signal, registerOnly = false) {
      await initialize();
      const endpoint = normalizeEndpoint(rawEndpoint, now());
      const poll = registry.begin(endpoint, signal);
      try {
        const deadline = now() + Math.max(0, Math.min(25_000, Number(waitMs) || 0));
        while (!registry.closed() && !poll.signal.aborted) {
          const observed = registry.revision();
          const claimed = await serialize(async () => {
            if (registry.closed() || poll.signal.aborted) return null;
            await sweepLocked();
            for (const queued of [...tasks.values()].filter(
              (candidate) => candidate.status === "queued",
            )) {
              const blockedReason = registry
                .all()
                .some((known) => taskMatchesEndpoint(queued, known))
                ? ""
                : "waiting_target";
              if (queued.blockedReason === blockedReason) continue;
              const refreshed = cloneTask(queued);
              Object.assign(refreshed, { blockedReason, updatedAt: now() });
              await persist(refreshed);
              tasks.set(refreshed.taskId, refreshed);
              notify();
            }
            if (registerOnly) return null;
            const task = [...tasks.values()]
              .filter(
                (candidate) =>
                  candidate.status === "queued" &&
                  !candidate.execution &&
                  taskMatchesEndpoint(candidate, endpoint),
              )
              .sort((a, b) => a.createdAt - b.createdAt || a.taskId.localeCompare(b.taskId))[0];
            if (!task) return null;
            const timestamp = now();
            const next = cloneTask(task);
            const claimToken = randomId("claim");
            enterState(next, "claimed", timestamp);
            next.blockedReason = "";
            next.claim = {
              token: claimToken,
              clientId: endpoint.clientId,
              tabId: endpoint.tab.tabId,
              documentId: endpoint.documentId,
              claimedAt: timestamp,
              expiresAt: timestamp + CLAIM_TTL,
            };
            next.updatedAt = timestamp;
            await persist(next);
            tasks.set(next.taskId, next);
            return { task: exposeTask(next), claimToken };
          });
          if (registry.closed() || poll.signal.aborted) break;
          if (registerOnly) return { task: null, claimToken: "", cancelCommands: [] };
          const cancelCommands = [...tasks.values()]
            .filter(
              (task): task is RemoteTask & { execution: RemoteExecution } =>
                task.status === "cancel_requested" &&
                task.execution?.clientId === endpoint.clientId &&
                task.execution.tabId === endpoint.tab.tabId,
            )
            .map((task) => ({
              taskId: task.taskId,
              executionToken: task.execution.token,
              tabId: task.execution.tabId,
            }));
          const newCancellation = cancelCommands.some(({ taskId }) => {
            const delivered = cancelDeliveredAt.get(taskId);
            return delivered === undefined || now() - delivered >= CANCEL_RETRY_MS;
          });
          if (claimed || newCancellation || now() >= deadline) {
            for (const { taskId } of cancelCommands) cancelDeliveredAt.set(taskId, now());
            return { ...(claimed ?? { task: null, claimToken: "" }), cancelCommands };
          }
          await options.beforeWaitForChange?.();
          await registry.wait(Math.max(1, deadline - now()), observed, poll.signal);
        }
        return { task: null, claimToken: "", cancelCommands: [] };
      } finally {
        poll.finish();
      }
    },
    async open(taskId, claimToken, endpointValue) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const task = requireTask(taskId);
        const endpoint = normalizeEndpoint(endpointValue, now());
        if (
          task.action !== "tab.open_run" ||
          task.claim?.token !== claimToken ||
          task.claim.clientId !== endpoint.clientId ||
          task.claim.tabId !== endpoint.tab.tabId ||
          task.claim.documentId !== endpoint.documentId
        ) {
          throw new AppError(409, "REMOTE_CLAIM_INVALID", "开页 claim 与端点不一致");
        }
        if (task.opening) return { task: exposeTask(task), duplicate: true };
        if (task.status !== "claimed")
          throw new AppError(409, "REMOTE_STATE_CONFLICT", "任务不接受开页");
        const next = cloneTask(task);
        enterState(next, "opening", now());
        next.opening = {
          clientId: endpoint.clientId,
          tabId: endpoint.tab.tabId,
          url: task.input.url,
          expiresAt: now() + 120_000,
        };
        next.updatedAt = now();
        await persist(next);
        tasks.set(taskId, next);
        return { task: exposeTask(next), duplicate: false };
      });
    },
    async handoff(taskId, endpointValue) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const task = requireTask(taskId);
        const endpoint = normalizeEndpoint(endpointValue, now());
        if (
          !task.opening ||
          task.opening.clientId !== endpoint.clientId ||
          new URL(task.opening.url).origin !== new URL(endpoint.tab.url).origin ||
          endpoint.tab.tabId === task.opening.tabId ||
          task.finishedAt !== null ||
          !registry
            .all()
            .some(
              (item) =>
                item.clientId === endpoint.clientId &&
                item.tab.tabId === endpoint.tab.tabId &&
                item.documentId === endpoint.documentId,
            )
        ) {
          throw new AppError(409, "REMOTE_HANDOFF_INVALID", "新标签任务与当前已登记端点不匹配");
        }
        const currentClaim = task.claim;
        if (task.execution) {
          if (task.execution.tabId !== endpoint.tab.tabId)
            throw new AppError(409, "REMOTE_HANDOFF_CONFLICT", "目标已被其他 Tab 接纳");
          return { task: exposeTask(task), claimToken: task.execution.claimToken };
        }
        if (
          currentClaim &&
          currentClaim.tabId !== task.opening.tabId &&
          currentClaim.tabId !== endpoint.tab.tabId
        ) {
          throw new AppError(409, "REMOTE_HANDOFF_CONFLICT", "开页任务已交接给另一个 Tab");
        }
        if (
          currentClaim?.tabId === endpoint.tab.tabId &&
          currentClaim.documentId === endpoint.documentId
        ) {
          return { task: exposeTask(task), claimToken: currentClaim.token };
        }
        if (task.status !== "opening" || now() >= task.opening.expiresAt)
          throw new AppError(409, "REMOTE_HANDOFF_EXPIRED", "开页交接已过期或已结束");
        const next = cloneTask(task);
        next.claim = {
          token: randomId("claim"),
          clientId: endpoint.clientId,
          tabId: endpoint.tab.tabId,
          documentId: endpoint.documentId,
          claimedAt: now(),
          expiresAt: task.opening.expiresAt,
        };
        // Retain opening state: expiry must never requeue an already opened page.
        next.updatedAt = now();
        await persist(next);
        tasks.set(taskId, next);
        return { task: exposeTask(next), claimToken: next.claim.token };
      });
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
        const documentId = remoteString(target.documentId, "documentId", 200, true);
        const endpoint = registry
          .all()
          .find(
            (item) =>
              item.clientId === clientId &&
              item.tab.tabId === tabId &&
              item.documentId === documentId,
          );
        if (!endpoint)
          throw new AppError(409, "REMOTE_ENDPOINT_OFFLINE", "执行端点未登记或文档已失效");
        if (task.execution) {
          if (
            task.execution.claimToken === claimToken &&
            task.execution.clientId === clientId &&
            task.execution.tabId === tabId &&
            task.execution.convId === convId &&
            new URL(endpoint.tab.url || `https://${endpoint.tab.host || "localhost"}`).origin ===
              task.execution.origin
          ) {
            return {
              task: exposeTask(task),
              executionToken: task.execution.token,
              executionId: task.execution.id,
            };
          }
          throw new AppError(
            409,
            "REMOTE_CLAIM_CONFLICT",
            "claimToken 无效或已接受任务的目标不一致",
          );
        }
        if (!["claimed", "opening"].includes(task.status) || task.claim?.token !== claimToken)
          throw new AppError(409, "REMOTE_CLAIM_INVALID", "claimToken 无效或任务已不再可接受");
        if (now() >= (task.opening?.expiresAt ?? task.claim.expiresAt))
          throw new AppError(409, "REMOTE_CLAIM_EXPIRED", "claim 已过期");
        if (clientId !== task.claim.clientId)
          throw new AppError(409, "REMOTE_CLAIM_CONFLICT", "接受任务的 Client 与 claim 不一致");
        if (tabId !== task.claim.tabId)
          throw new AppError(409, "REMOTE_TARGET_MISMATCH", "执行 Tab 与 claim 不一致");
        if (task.action === "tab.open_run") {
          if (
            !task.opening ||
            new URL(endpoint.tab.url).origin !== new URL(task.input.url).origin
          ) {
            throw new AppError(409, "REMOTE_TARGET_MISMATCH", "开页目标与执行页面不一致");
          }
        } else if (tabId !== task.claim.tabId) {
          throw new AppError(409, "REMOTE_TARGET_MISMATCH", "执行 Tab 与 claim 不一致");
        }
        const timestamp = now();
        const executionToken = randomId("exec");
        const executionId = randomId("execution");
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
          id: executionId,
          phase: "accepted",
          origin: new URL(endpoint.tab.url || `https://${endpoint.tab.host || "localhost"}`).origin,
          navigation: null,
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
        return { task: exposeTask(next), executionToken, executionId };
      });
    },
    async navigate(taskId, token, url) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const task = requireTask(taskId);
        if (
          task.execution?.token !== token ||
          task.finishedAt !== null ||
          !["dispatched", "running"].includes(task.status)
        )
          throw new AppError(409, "REMOTE_EXECUTION_INVALID", "执行已结束或不接受导航");
        let target: URL;
        try {
          target = new URL(url);
        } catch {
          throw new AppError(400, "REMOTE_TARGET_INVALID", "导航 URL 无效");
        }
        if (!["http:", "https:"].includes(target.protocol))
          throw new AppError(400, "REMOTE_TARGET_INVALID", "导航仅支持 http/https");
        const next = cloneTask(task);
        if (!next.execution) throw new Error("执行状态丢失");
        next.execution.navigation = { url: target.href, expiresAt: now() + 120_000 };
        next.updatedAt = now();
        await persist(next);
        tasks.set(taskId, next);
        return exposeTask(next);
      });
    },
    async resume(taskId, token, endpointValue, convId) {
      await initialize();
      return serialize(async () => {
        await sweepLocked();
        const task = requireTask(taskId);
        const endpoint = normalizeEndpoint(endpointValue, now());
        const execution = task.execution;
        if (
          !execution ||
          execution.token !== token ||
          task.finishedAt !== null ||
          task.status === "cancel_requested" ||
          endpoint.clientId !== execution.clientId ||
          endpoint.tab.tabId !== execution.tabId ||
          !registry
            .all()
            .some(
              (item) =>
                item.clientId === endpoint.clientId &&
                item.tab.tabId === endpoint.tab.tabId &&
                item.documentId === endpoint.documentId,
            )
        ) {
          throw new AppError(409, "REMOTE_RESUME_INVALID", "执行与恢复端点不匹配或已结束");
        }
        const target = new URL(endpoint.tab.url || `https://${endpoint.tab.host || "localhost"}`);
        if (execution.navigation) {
          const expected = new URL(execution.navigation.url);
          target.hash = "";
          expected.hash = "";
          if (now() >= execution.navigation.expiresAt || target.href !== expected.href)
            throw new AppError(409, "REMOTE_RESUME_INVALID", "导航目标与恢复页面不匹配");
        } else if (target.origin !== execution.origin || convId !== execution.convId)
          throw new AppError(409, "REMOTE_RESUME_INVALID", "恢复会话或 origin 不匹配");
        const next = cloneTask(task);
        if (!next.execution) throw new Error("执行状态丢失");
        next.execution.origin = target.origin;
        next.execution.convId = remoteString(convId, "convId", 200, true);
        next.execution.navigation = null;
        next.execution.lastEventAt = now();
        next.resolvedConvId = next.execution.convId;
        next.blockedReason = "";
        next.updatedAt = now();
        enterState(next, "dispatched", now());
        await persist(next);
        tasks.set(taskId, next);
        return exposeTask(next);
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
        if (sequence !== task.execution.lastSequence + 1)
          throw new AppError(409, "REMOTE_SEQUENCE_GAP", "事件 sequence 必须连续");
        const next = cloneTask(task);
        const timestamp = now();
        if (next.finishedAt !== null)
          throw new AppError(409, "REMOTE_STATE_CONFLICT", "任务已结束");
        if (type === "running") {
          if (!["dispatched", "running", "cancel_requested", "uncertain"].includes(next.status))
            throw new AppError(
              409,
              "REMOTE_STATE_CONFLICT",
              `任务状态 ${next.status} 不接受 running`,
            );
          if (next.status !== "cancel_requested") enterState(next, "running", timestamp);
          if (next.execution) next.execution.phase = "running";
        } else if (type === "queued") {
          if (!["dispatched", "cancel_requested", "uncertain"].includes(next.status))
            throw new AppError(
              409,
              "REMOTE_STATE_CONFLICT",
              `任务状态 ${next.status} 不接受 queued`,
            );
          if (next.execution) next.execution.phase = "queued";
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
        if (task.finishedAt !== null) return exposeTask(task);
        const next = cloneTask(task);
        const timestamp = now();
        if (["queued", "claimed"].includes(next.status)) {
          enterState(next, "cancelled", timestamp);
          Object.assign(next, { claim: null, finishedAt: timestamp });
        } else if (next.execution) {
          enterState(next, "cancel_requested", timestamp);
          next.blockedReason = "Controller 请求取消";
        } else {
          enterState(next, "uncertain", timestamp);
          next.blockedReason = "开页已派发，取消无法确认，禁止重开";
        }
        next.updatedAt = timestamp;
        await persist(next);
        tasks.set(next.taskId, next);
        cancelDeliveredAt.delete(taskId);
        notify();
        return exposeTask(next);
      });
    },
    async disconnect(clientId, tabId = "", documentId = "") {
      await initialize();
      return serialize(async () => {
        const id = remoteString(clientId, "clientId", 200, true);
        await sweepLocked();
        if (
          tabId &&
          documentId &&
          !registry
            .all()
            .some(
              (endpoint) =>
                endpoint.clientId === id &&
                endpoint.tab.tabId === tabId &&
                endpoint.documentId === documentId,
            )
        )
          return { disconnected: true, changed: 0 };
        registry.disconnect(id, tabId, documentId);
        let changed = 0;
        for (const task of tasks.values()) {
          if (task.execution?.clientId === id) cancelDeliveredAt.delete(task.taskId);
          const next = cloneTask(task);
          const timestamp = now();
          if (
            next.status === "claimed" &&
            next.claim?.clientId === id &&
            (!tabId || next.claim.tabId === tabId)
          ) {
            enterState(next, "queued", timestamp);
            Object.assign(next, { claim: null, updatedAt: timestamp });
          } else if (
            ["dispatched", "running"].includes(next.status) &&
            next.execution?.clientId === id &&
            (!tabId || next.execution.tabId === tabId)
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
      return registry.clients();
    },
    async sweep() {
      await initialize();
      return serialize(sweepLocked);
    },
    async shutdown() {
      registry.shutdown();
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
      return {
        statusCounts,
        onlineClients: registry.clients().length,
        activeLongPolls: registry.activeLongPolls(),
      };
    },
  };
}
