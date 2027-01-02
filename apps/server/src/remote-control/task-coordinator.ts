import crypto from "node:crypto";
import { AppError, errorMessage } from "../shared/errors.js";
import { type Access, createAccess } from "./access.js";
import {
  type ClientDirectoryPatch,
  createClientDirectory,
  type KnownClientRecord,
} from "./client-directory.js";
import { createEndpointRegistry } from "./endpoint-registry.js";
import { JsonRemoteTaskRepository } from "./json-task-repository.js";
import {
  type ConversationMode,
  isRemoteAgentTabId,
  type PublicRemoteTask,
  type RemoteAction,
  type RemoteClient,
  type RemoteEndpoint,
  type RemoteExecution,
  type RemoteTarget,
  type RemoteTask,
  type RemoteTaskStatus,
} from "./model.js";
import type { RemoteTaskRepository } from "./task-repository.js";

const TERMINAL = new Set<RemoteTaskStatus>(["completed", "failed", "cancelled"]);
const ACTIONS = new Set<RemoteAction>(["agent.run", "agent.steer", "tab.open_run"]);
const MODES = new Set<ConversationMode>(["last", "new", "id", "session"]);
const TASK_TEXT_MAX = 32_000;
const TASK_RESULT_MAX = 64 * 1024;
const MAX_TTL = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_TTL = 60 * 60 * 1000;
const CLAIM_TTL = 30 * 1000;
const EXECUTION_STALE_MS = 5 * 60 * 1000;
const LATE_RESULT_WINDOW_MS = 5 * 60 * 1000;
const ACTIVE_TASK_MAX = 1000;
const TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
// 终态任务单个 JSON 文件常驻，只按时间淘汰等于没有上限（7 天内能堆任意多）。
// 与 ACTIVE_TASK_MAX 同量级即可覆盖排障窗口，超出后按 finishedAt 从旧到新淘汰。
const TERMINAL_TASK_MAX = 1000;
// sweep 是维护性工作：请求只做 O(1) 的时间戳比较，真正扫描交给定时任务兜底。
const SWEEP_INTERVAL_MS = 60 * 1000;
const DEADLINE_STATUSES = new Set<RemoteTaskStatus>(["cancel_requested", "uncertain"]);

type UnknownRecord = Record<string, unknown>;
type CancelCommand = { taskId: string; executionToken: string; tabId: string };
export interface RemoteTaskStoreOptions {
  readonly root: string;
  readonly repository?: RemoteTaskRepository;
  readonly storagePolicy?: import("../storage/storage-policy.js").StoragePolicy;
  readonly now?: () => number;
  readonly randomId?: (prefix: string) => string;
  readonly warn?: (message: string) => void;
}

export type RemoteStoreEvent =
  | { readonly type: "task.created"; readonly task: PublicRemoteTask }
  | { readonly type: "task.updated"; readonly task: PublicRemoteTask }
  | {
      readonly type: "task.delta";
      readonly task: PublicRemoteTask;
      readonly delta: {
        readonly kind: "text" | "thinking" | "tool" | "status";
        readonly text?: string;
        readonly detail?: Record<string, unknown>;
      };
    }
  | {
      readonly type: "task.cancel_requested";
      readonly task: PublicRemoteTask;
      readonly cancelCommand: {
        readonly taskId: string;
        readonly executionToken: string;
        readonly tabId: string;
      };
    }
  | {
      readonly type: "clients.changed";
      readonly clientId?: string;
    };

export interface RemoteTaskListOptions {
  readonly taskId?: string | undefined;
  readonly offset?: number | undefined;
  readonly group?: "active" | "scheduled" | "attention" | "history" | undefined;
  readonly source?: "a2a" | "remote" | undefined;
  readonly limit?: number | undefined;
  readonly status?: RemoteTaskStatus | undefined;
  readonly clientId?: string | undefined;
  readonly convId?: string | undefined;
}

interface TraceNode {
  taskId: string;
  parentTaskId: string | null;
  controllerId: string | null;
  clientId: string;
  status: RemoteTaskStatus;
  createdAt: number;
  finishedAt: number | null;
  action: RemoteAction;
  contextId?: string | null;
  directChat?: boolean;
}
export interface RemoteTaskStore {
  collaboration(): Promise<TraceNode[]>;
  access(): Promise<Access>;
  saveAccess(input: unknown): Promise<Access>;
  checkRpc(clientId: string): Promise<void>;
  page(options?: RemoteTaskListOptions): Promise<{
    total: number;
    tasks: PublicRemoteTask[];
    summary: {
      activeCount: number;
      a2aTaskCount: number;
      a2aActiveCount: number;
      scheduledCount: number;
      attentionCount: number;
    };
  }>;
  listHosted(controllerId: string): Promise<Array<{ task: PublicRemoteTask; notBefore?: number }>>;
  listA2A(): Promise<PublicRemoteTask[]>;
  create(
    input: unknown,
    channel?: "remote" | "a2a",
    notBefore?: number,
    controllerId?: string,
    parentTaskId?: string,
  ): Promise<{ task: PublicRemoteTask; created: boolean }>;
  get(taskId: string): Promise<PublicRemoteTask | null>;
  list(options?: RemoteTaskListOptions): Promise<PublicRemoteTask[]>;
  claim(
    client: unknown,
    options?: { signal?: AbortSignal; registerOnly?: boolean },
  ): Promise<{
    task: PublicRemoteTask | null;
    claimToken: string;
    cancelCommands: Array<{ taskId: string; executionToken: string; tabId: string }>;
  }>;
  upsertEndpoint(rawEndpoint: unknown): Promise<void>;
  replaceClientEndpoints(
    clientId: string,
    rawEndpoints: unknown[],
    clientName?: string,
  ): Promise<void>;
  touchClient(clientId: string): void;
  knownClients(): Promise<KnownClientRecord[]>;
  recordClient(patch: ClientDirectoryPatch): Promise<KnownClientRecord | null>;
  setClientArchived(
    clientId: string,
    archived: boolean,
    fallbackName?: string,
  ): Promise<KnownClientRecord>;
  claimForClient(clientId: string): Promise<Array<{ task: PublicRemoteTask; claimToken: string }>>;
  cancelCommandsForClient(
    clientId: string,
  ): Promise<Array<{ taskId: string; executionToken: string; tabId: string }>>;
  emitDelta(
    taskId: string,
    executionToken: string,
    delta: {
      kind: "text" | "thinking" | "tool" | "status";
      text?: string;
      detail?: Record<string, unknown>;
    },
  ): Promise<void>;
  subscribe(listener: (event: RemoteStoreEvent) => void): () => void;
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
  readonly activePulls: number;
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
  const sessionKey = remoteString(
    rawConversation.sessionKey ?? raw.sessionKey,
    "conversation.sessionKey",
    200,
  );
  const ephemeralRaw =
    rawConversation.ephemeral !== undefined ? rawConversation.ephemeral : raw.ephemeral;
  if (ephemeralRaw !== undefined && typeof ephemeralRaw !== "boolean") {
    throw new AppError(400, "REMOTE_INVALID_INPUT", "conversation.ephemeral 必须为布尔值");
  }
  const ephemeral = ephemeralRaw === true;
  const rawMode = remoteString(rawConversation.mode, "conversation.mode", 16);
  const mode = (rawMode || (sessionKey ? "session" : "last")) as ConversationMode;
  if (!MODES.has(mode)) {
    throw new AppError(
      400,
      "REMOTE_INVALID_INPUT",
      "conversation.mode 仅支持 last、new、id 或 session",
    );
  }
  const conversationId = remoteString(rawConversation.id, "conversation.id", 200);
  if (mode === "id" && !conversationId) {
    throw new AppError(
      400,
      "REMOTE_INVALID_INPUT",
      "conversation.mode 为 id 时必须提供 conversation.id",
    );
  }
  if (mode === "session" && !sessionKey) {
    throw new AppError(
      400,
      "REMOTE_INVALID_INPUT",
      "conversation.mode 为 session 时必须提供 sessionKey",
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
      conversation: {
        mode,
        id: conversationId,
        ...(sessionKey ? { sessionKey } : {}),
        ...(ephemeral ? { ephemeral: true } : {}),
      },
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
  const rawCaps = Array.isArray(raw.capabilities) ? raw.capabilities : [];
  const capabilities = [
    ...new Set(
      rawCaps
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.length <= 64),
    ),
  ].slice(0, 32);
  return {
    ...(raw.a2aVersion === "1.0" ? { a2aVersion: "1.0" as const } : {}),
    ...(capabilities.length > 0 ? { capabilities } : {}),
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

function publicBlockedReason(task: RemoteTask) {
  const { runProgress, notBefore } = task;
  if (
    runProgress &&
    runProgress.state !== "working" &&
    ["dispatched", "running"].includes(task.status)
  )
    return `run:${runProgress.state}`;
  if (notBefore !== undefined && task.status === "queued" && task.blockedReason === "scheduled")
    return `scheduled:${notBefore}`;
  return task.blockedReason;
}

export function publicRemoteTask(task: RemoteTask | null): PublicRemoteTask | null {
  if (!task) return null;
  const {
    requestHash: _requestHash,
    notBefore: _notBefore,
    controllerId: _controllerId,
    parentTaskId: _parentTaskId,
    runProgress: _runProgress,
    queueSeq: _queueSeq,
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
  rest.blockedReason = publicBlockedReason(task);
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
  // IDs are generated by the store. A native request cannot opt into the A2A namespace.
  const keyOf = (task: RemoteTask) =>
    `${task.taskId.startsWith("a2a_") ? "a2a" : "remote"}:${task.idempotencyKey}`;
  const registry = createEndpointRegistry(now);
  const access = createAccess(options.root, options.storagePolicy);
  const clientDirectory = createClientDirectory(options.root, options.storagePolicy, now, warn);
  let initializePromise: Promise<void> | undefined;
  let mutationQueue: Promise<unknown> = Promise.resolve();
  let nextQueueSeq = 1;
  // null 表示还从未 sweep 过（含刚重启）：此时定时器不主动开扫，由第一个请求补做一次，
  // 从而保留"重启后立刻清理过期任务"的原语义。
  let lastSweepAt: number | null = null;

  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutationQueue.then(operation, operation);
    mutationQueue = result.catch(() => undefined);
    return result;
  };

  const persist = async (task: RemoteTask): Promise<void> => {
    await repository.save(task);
  };

  const initialize = async (): Promise<void> => {
    // 只有成功才缓存：若把 rejection 缓存在 initializePromise 上，一次瞬时 IO 失败
    // 会让该租户的 remote 路由在进程余生里恒失败，且没有重试入口。
    initializePromise ??= (async () => {
      await access.load();
      await clientDirectory.load();
      let maxQueueSeq = 0;
      for (const task of await repository.loadAll()) {
        tasks.set(task.taskId, task);
        if (task.idempotencyKey) idempotency.set(keyOf(task), task.taskId);
        if (
          typeof task.queueSeq === "number" &&
          Number.isSafeInteger(task.queueSeq) &&
          task.queueSeq > maxQueueSeq
        ) {
          maxQueueSeq = task.queueSeq;
        }
      }
      nextQueueSeq = maxQueueSeq + 1;
    })().catch((error: unknown) => {
      initializePromise = undefined;
      throw error;
    });
    await initializePromise;
  };

  const NON_ACTIVE_TAB_STATES = new Set(["", "idle", "created", "completed", "failed", "aborted"]);
  const isActiveTabState = (state: string): boolean => !NON_ACTIVE_TAB_STATES.has(state);
  const IN_FLIGHT_QUEUE_STATUSES = new Set<RemoteTaskStatus>([
    "claimed",
    "opening",
    "dispatched",
    "running",
    "cancel_requested",
  ]);

  const endpointKey = (clientId: string, tabId: string): string => `${clientId}\0${tabId}`;

  const hasRunningTaskOnEndpoint = (
    endpoint: RemoteEndpoint,
    runningEndpoints?: ReadonlySet<string>,
  ): boolean => {
    if (runningEndpoints) {
      return runningEndpoints.has(endpointKey(endpoint.clientId, endpoint.tab.tabId));
    }
    for (const candidate of tasks.values()) {
      if (
        candidate.action === "agent.steer" ||
        candidate.finishedAt !== null ||
        candidate.status !== "running"
      ) {
        continue;
      }
      const taskClientId = candidate.resolvedClientId || candidate.execution?.clientId || "";
      const taskTabId = candidate.resolvedTabId || candidate.execution?.tabId || "";
      if (taskClientId === endpoint.clientId && taskTabId === endpoint.tab.tabId) {
        return true;
      }
    }
    return false;
  };

  const isEndpointSteerable = (
    endpoint: RemoteEndpoint,
    runningEndpoints?: ReadonlySet<string>,
  ): boolean =>
    isActiveTabState(endpoint.tab.state) || hasRunningTaskOnEndpoint(endpoint, runningEndpoints);

  type QueueKeyTask = Pick<
    RemoteTask,
    | "taskId"
    | "action"
    | "target"
    | "resolvedClientId"
    | "resolvedTabId"
    | "resolvedConvId"
    | "claim"
    | "execution"
    | "opening"
  >;

  const encodeQueueKey = (...parts: readonly string[]): string => JSON.stringify(parts);

  interface ConversationQueueKeySet {
    readonly exact: string[];
    readonly lookup: string[];
  }

  const buildConversationQueueKeys = (
    task: QueueKeyTask,
    endpoint?: RemoteEndpoint,
  ): ConversationQueueKeySet => {
    if (task.action === "agent.steer") return { exact: [], lookup: [] };
    const exact = new Set<string>();
    const lookup = new Set<string>();
    const addExact = (key: string) => {
      exact.add(key);
      lookup.add(key);
    };
    const origin = task.taskId.startsWith("a2a_") ? "a2a" : "remote";
    const clientScope =
      task.resolvedClientId ||
      task.execution?.clientId ||
      task.claim?.clientId ||
      task.opening?.clientId ||
      endpoint?.clientId ||
      task.target.clientId ||
      "*";
    const resolvedConvId = task.resolvedConvId || task.execution?.convId || "";
    if (resolvedConvId) {
      addExact(encodeQueueKey("conv", resolvedConvId));
    }
    const conv = task.target.conversation;
    if (conv.mode === "id" && conv.id) {
      addExact(encodeQueueKey("conv", conv.id));
    } else if (conv.mode === "session" && conv.sessionKey) {
      addExact(encodeQueueKey("session", origin, clientScope, conv.sessionKey));
      if (clientScope !== "*") {
        lookup.add(encodeQueueKey("session", origin, "*", conv.sessionKey));
      }
    } else if (conv.mode === "last" && task.action !== "tab.open_run") {
      const tabScope =
        task.resolvedTabId ||
        task.execution?.tabId ||
        task.claim?.tabId ||
        task.opening?.tabId ||
        endpoint?.tab.tabId ||
        task.target.tabId ||
        task.target.host ||
        "*";
      addExact(encodeQueueKey("last", clientScope, tabScope));
      if (clientScope !== "*") {
        lookup.add(encodeQueueKey("last", "*", tabScope));
      }
    }
    return { exact: [...exact], lookup: [...lookup] };
  };

  const headOfLineBlockKeys = (task: QueueKeyTask): string[] => {
    if (task.action === "agent.steer") return [];
    const keys = new Set<string>();
    const origin = task.taskId.startsWith("a2a_") ? "a2a" : "remote";
    const clientScope =
      task.resolvedClientId ||
      task.execution?.clientId ||
      task.claim?.clientId ||
      task.opening?.clientId ||
      task.target.clientId ||
      "*";
    const resolvedConvId = task.resolvedConvId || task.execution?.convId || "";
    if (resolvedConvId) {
      keys.add(encodeQueueKey("conv", resolvedConvId));
    }
    const conv = task.target.conversation;
    if (conv.mode === "id" && conv.id) {
      keys.add(encodeQueueKey("conv", conv.id));
    } else if (conv.mode === "session" && conv.sessionKey) {
      keys.add(encodeQueueKey("session", origin, clientScope, conv.sessionKey));
    } else if (conv.mode === "last" && task.action !== "tab.open_run") {
      // Only a queued task pinned to a concrete tabId owns that tab's "last" FIFO queue;
      // wildcard-tab "last" tasks must not starve unrelated tabs.
      const concreteTabId =
        task.resolvedTabId ||
        task.execution?.tabId ||
        task.claim?.tabId ||
        task.opening?.tabId ||
        task.target.tabId ||
        "";
      if (concreteTabId) {
        keys.add(encodeQueueKey("last", clientScope, concreteTabId));
      }
    }
    return [...keys];
  };

  const compareTaskEnqueueOrder = (a: RemoteTask, b: RemoteTask): number => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    const aSeq = a.queueSeq;
    const bSeq = b.queueSeq;
    if (aSeq !== undefined && bSeq !== undefined && aSeq !== bSeq) {
      return aSeq - bSeq;
    }
    if (aSeq !== undefined && bSeq === undefined) return 1;
    if (aSeq === undefined && bSeq !== undefined) return -1;
    return a.taskId.localeCompare(b.taskId);
  };

  interface ClaimScanState {
    readonly busyKeys: Set<string>;
    readonly runningEndpoints: Set<string>;
    readonly latestFinishedAtByEndpoint: Map<string, number>;
    readonly latestFinishedAtByConv: Map<string, number>;
    readonly readyQueued: RemoteTask[];
    readonly allQueued: RemoteTask[];
    readonly cancelCommands: CancelCommand[];
  }

  const latestFinishedAtFromScan = (
    scan: ClaimScanState,
    endpoint: RemoteEndpoint,
    convId?: string,
  ): number => {
    const byEndpoint =
      scan.latestFinishedAtByEndpoint.get(endpointKey(endpoint.clientId, endpoint.tab.tabId)) ?? 0;
    const byConv = convId ? (scan.latestFinishedAtByConv.get(convId) ?? 0) : 0;
    return byConv > byEndpoint ? byConv : byEndpoint;
  };

  const isCandidateConversationBusy = (
    candidate: RemoteTask,
    endpoint: RemoteEndpoint,
    scan: ClaimScanState,
  ): boolean => {
    if (candidate.action === "agent.steer") return false;
    const candidateKeys = buildConversationQueueKeys(candidate, endpoint);
    if (candidateKeys.lookup.some((key) => scan.busyKeys.has(key))) return true;
    // Also respect an active non-remote (e.g. Side Panel) run on the exact same conversation/tab,
    // ignoring stale pre-completion endpoint snapshots captured before our last finished task.
    if (candidate.action === "agent.run" && isActiveTabState(endpoint.tab.state)) {
      const targetConvId =
        candidate.target.conversation.mode === "id" ? candidate.target.conversation.id : "";
      const sameConv = targetConvId !== "" && endpoint.tab.activeConvId === targetConvId;
      const sameLastTab = candidate.target.conversation.mode === "last";
      if (
        (sameConv || sameLastTab) &&
        endpoint.updatedAt > latestFinishedAtFromScan(scan, endpoint, targetConvId || undefined)
      ) {
        return true;
      }
    }
    return false;
  };

  const taskMatchesEndpoint = (
    task: Pick<RemoteTask, "action" | "target" | "taskId">,
    endpoint: RemoteEndpoint,
    runningEndpoints?: ReadonlySet<string>,
  ): boolean => {
    if (task.taskId.startsWith("a2a_") && endpoint.a2aVersion !== "1.0") return false;
    if (task.target.clientId && task.target.clientId !== endpoint.clientId) return false;
    if (task.target.tabId && task.target.tabId !== endpoint.tab.tabId) return false;
    if (isRemoteAgentTabId(endpoint.tab.tabId)) {
      if (task.action === "tab.open_run") return true;
      if (!isRemoteAgentTabId(task.target.tabId)) return false;
      if (task.action === "agent.steer" && !isEndpointSteerable(endpoint, runningEndpoints)) {
        return false;
      }
      return true;
    }
    if (task.action === "tab.open_run") return true;
    if (task.target.host && task.target.host !== endpoint.tab.host) return false;
    if (task.action === "agent.steer" && !isEndpointSteerable(endpoint, runningEndpoints)) {
      return false;
    }
    return true;
  };

  // 先判定"是否需要变更"再 clone：绝大多数任务无需变更，原先无条件 structuredClone
  // 等于每个请求都把全部任务深拷贝一遍，然后把副本丢掉。
  const applySweep = (task: RemoteTask, timestamp: number): RemoteTask | null => {
    if (["queued", "claimed"].includes(task.status) && timestamp >= task.expiresAt) {
      const next = cloneTask(task);
      enterState(next, "failed", timestamp);
      Object.assign(next, {
        error: "远程任务已过期",
        finishedAt: timestamp,
        updatedAt: timestamp,
        claim: null,
      });
      return next;
    }
    if (
      task.status === "queued" &&
      task.blockedReason === "scheduled" &&
      task.notBefore !== undefined &&
      timestamp >= task.notBefore
    ) {
      const next = cloneTask(task);
      next.blockedReason = registry.all().some((endpoint) => taskMatchesEndpoint(task, endpoint))
        ? ""
        : "waiting_target";
      next.updatedAt = timestamp;
      return next;
    }
    if (task.status === "claimed" && task.claim && timestamp >= task.claim.expiresAt) {
      const next = cloneTask(task);
      enterState(next, "queued", timestamp);
      Object.assign(next, { claim: null, updatedAt: timestamp });
      return next;
    }
    if (
      ["dispatched", "running"].includes(task.status) &&
      task.execution &&
      timestamp - task.execution.lastEventAt >= EXECUTION_STALE_MS
    ) {
      const next = cloneTask(task);
      Object.assign(next, {
        blockedReason: "执行超过 5 分钟无状态更新，等待迟到结果",
        updatedAt: timestamp,
      });
      enterState(next, "uncertain", timestamp);
      return next;
    }
    if (task.status === "opening" && task.opening && timestamp >= task.opening.expiresAt) {
      const next = cloneTask(task);
      enterState(next, "uncertain", timestamp);
      Object.assign(next, {
        blockedReason: "开页已派发，目标未接纳，禁止自动重复开页",
        updatedAt: timestamp,
      });
      return next;
    }
    if (
      task.finishedAt === null &&
      DEADLINE_STATUSES.has(task.status) &&
      timestamp >= (task.stateDeadlineAt ?? 0)
    ) {
      const timedOutStatus = task.status;
      const next = cloneTask(task);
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
      return next;
    }
    return null;
  };

  const dropTask = async (task: RemoteTask): Promise<void> => {
    await repository.delete(task.taskId);
    tasks.delete(task.taskId);
    if (task.idempotencyKey) idempotency.delete(keyOf(task));
  };

  // 终态任务超过 TERMINAL_TASK_MAX 时按 finishedAt 从旧到新淘汰，先于时间淘汰执行，
  // 让容量成为硬上限而不是"7 天内随便堆"。
  const enforceTerminalCap = async (timestamp: number): Promise<number> => {
    const terminal: RemoteTask[] = [];
    for (const task of tasks.values()) {
      if (task.finishedAt === null) continue;
      if (timestamp - task.finishedAt > TERMINAL_RETENTION_MS) {
        await dropTask(task);
        continue;
      }
      terminal.push(task);
    }
    if (terminal.length <= TERMINAL_TASK_MAX) return 0;
    terminal.sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
    let removed = 0;
    for (const task of terminal.slice(0, terminal.length - TERMINAL_TASK_MAX)) {
      await dropTask(task);
      removed += 1;
    }
    return removed;
  };

  const sweepLocked = async (): Promise<{ changed: number }> => {
    const timestamp = now();
    let changed = 0;
    const removedEndpoints = registry.sweep();
    if (removedEndpoints > 0) {
      emit({ type: "clients.changed" });
    }
    for (const task of [...tasks.values()]) {
      const next = applySweep(task, timestamp);
      if (!next) continue;
      await persist(next);
      tasks.set(next.taskId, next);
      emit({ type: "task.updated", task: exposeTask(next) });
      changed += 1;
    }
    changed += await enforceTerminalCap(timestamp);
    lastSweepAt = timestamp;
    return { changed };
  };

  // 请求路径只做这一次比较；真正的扫描交给下面的定时器与到期后的 sweep。
  const sweepDue = (): boolean => lastSweepAt === null || now() - lastSweepAt >= SWEEP_INTERVAL_MS;

  // 未持有 mutation 锁的入口（get/clients/stats）用它排队。
  const ensureFresh = async (): Promise<void> => {
    if (!sweepDue()) return;
    await serialize(sweepLocked);
  };

  // 已持有 mutation 锁的入口用它：重入 serialize 会等待自己，直接扫描即可。
  const sweepIfDueLocked = async (): Promise<void> => {
    if (!sweepDue()) return;
    await sweepLocked();
  };

  // 单次全表扫描同时完成：过期 claim 回收、活跃会话锁、运行端点索引、最近完成时间索引、
  // 可认领候选队列与待取消指令提取，避免串行 claim 热路径出现 O(Q * E * N) 重复全表扫描。
  const prepareClaimScanLocked = async (
    timestamp: number,
    options?: {
      readonly collectAllQueued?: boolean;
      readonly cancelFilter?: { readonly clientId: string; readonly tabId?: string };
    },
  ): Promise<ClaimScanState> => {
    const busyKeys = new Set<string>();
    const runningEndpoints = new Set<string>();
    const latestFinishedAtByEndpoint = new Map<string, number>();
    const latestFinishedAtByConv = new Map<string, number>();
    const readyQueued: RemoteTask[] = [];
    const allQueued: RemoteTask[] = [];
    const cancelCommands: CancelCommand[] = [];
    const expiredClaims: RemoteTask[] = [];

    const recordLatestFinished = (map: Map<string, number>, key: string, finishedAt: number) => {
      if (!key) return;
      const prev = map.get(key) ?? 0;
      if (finishedAt > prev) map.set(key, finishedAt);
    };

    for (const task of tasks.values()) {
      if (task.status === "claimed" && task.claim && timestamp >= task.claim.expiresAt) {
        expiredClaims.push(task);
        continue;
      }
      if (task.finishedAt !== null) {
        if (task.action !== "agent.steer") {
          const taskClientId = task.resolvedClientId || task.execution?.clientId || "";
          const taskTabId = task.resolvedTabId || task.execution?.tabId || "";
          if (taskClientId && taskTabId) {
            recordLatestFinished(
              latestFinishedAtByEndpoint,
              endpointKey(taskClientId, taskTabId),
              task.finishedAt,
            );
          }
          if (task.resolvedConvId) {
            recordLatestFinished(latestFinishedAtByConv, task.resolvedConvId, task.finishedAt);
          }
          if (task.target.conversation.mode === "id" && task.target.conversation.id) {
            recordLatestFinished(
              latestFinishedAtByConv,
              task.target.conversation.id,
              task.finishedAt,
            );
          }
        }
        continue;
      }
      if (task.status === "queued") {
        if (options?.collectAllQueued) allQueued.push(task);
        if (!task.execution && timestamp >= (task.notBefore ?? 0) && timestamp < task.expiresAt) {
          readyQueued.push(task);
        }
        continue;
      }
      if (
        task.status === "cancel_requested" &&
        task.execution &&
        options?.cancelFilter &&
        task.execution.clientId === options.cancelFilter.clientId &&
        (!options.cancelFilter.tabId || task.execution.tabId === options.cancelFilter.tabId)
      ) {
        cancelCommands.push({
          taskId: task.taskId,
          executionToken: task.execution.token,
          tabId: task.execution.tabId,
        });
      }
      if (task.action !== "agent.steer" && IN_FLIGHT_QUEUE_STATUSES.has(task.status)) {
        for (const key of buildConversationQueueKeys(task).exact) {
          busyKeys.add(key);
        }
        if (task.status === "running") {
          const taskClientId = task.resolvedClientId || task.execution?.clientId || "";
          const taskTabId = task.resolvedTabId || task.execution?.tabId || "";
          if (taskClientId && taskTabId) {
            runningEndpoints.add(endpointKey(taskClientId, taskTabId));
          }
        }
      }
    }

    for (const expired of expiredClaims) {
      const next = cloneTask(expired);
      enterState(next, "queued", timestamp);
      Object.assign(next, { claim: null, updatedAt: timestamp });
      await persist(next);
      tasks.set(next.taskId, next);
      if (options?.collectAllQueued) allQueued.push(next);
      if (!next.execution && timestamp >= (next.notBefore ?? 0) && timestamp < next.expiresAt) {
        readyQueued.push(next);
      }
    }

    readyQueued.sort(compareTaskEnqueueOrder);
    return {
      busyKeys,
      runningEndpoints,
      latestFinishedAtByEndpoint,
      latestFinishedAtByConv,
      readyQueued,
      allQueued,
      cancelCommands,
    };
  };

  const sweepTimer = setInterval(() => {
    // 还没被任何请求触发过初始化时不主动加载磁盘：sweep 是维护任务，不是启动预热。
    if (lastSweepAt === null) return;
    void serialize(sweepLocked).catch((error: unknown) => {
      warn(`Remote Control 定时 sweep 失败：${errorMessage(error).slice(0, 200)}`);
    });
  }, SWEEP_INTERVAL_MS);
  sweepTimer.unref();

  const requireTask = (taskId: string): RemoteTask => {
    const task = tasks.get(taskId);
    if (!task) throw new AppError(404, "REMOTE_TASK_NOT_FOUND", "Remote Control 任务不存在");
    return task;
  };
  const listeners = new Set<(event: RemoteStoreEvent) => void>();
  const emit = (event: RemoteStoreEvent): void => {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // 订阅方异常不能影响任务状态机持久化。
      }
    }
  };

  async function page(options?: RemoteTaskListOptions) {
    await initialize();
    await ensureFresh();
    const limit = Math.min(200, Math.max(1, Math.floor(options?.limit ?? 50)));
    const statusFilter = options?.status;
    const clientFilter = options?.clientId?.trim();
    const convFilter = options?.convId?.trim();
    const rows = [...tasks.values()]
      .filter((task) => {
        if (options?.taskId && !task.taskId.includes(options.taskId)) return false;
        if (statusFilter && task.status !== statusFilter) return false;
        if (
          clientFilter &&
          task.resolvedClientId !== clientFilter &&
          task.target.clientId !== clientFilter &&
          task.execution?.clientId !== clientFilter &&
          task.claim?.clientId !== clientFilter
        ) {
          return false;
        }
        if (convFilter) {
          const taskConvId =
            task.resolvedConvId ||
            task.execution?.convId ||
            (task.target.conversation.mode === "id" ? task.target.conversation.id : "");
          if (taskConvId !== convFilter) return false;
        }
        return true;
      })
      .sort((a, b) => compareTaskEnqueueOrder(b, a));
    const offset = Math.max(0, options?.offset ?? 0);
    const summary = {
      activeCount: 0,
      a2aTaskCount: 0,
      a2aActiveCount: 0,
      scheduledCount: 0,
      attentionCount: 0,
    };
    const matches = rows.filter((task) => {
      const a2a = task.taskId.startsWith("a2a_");
      const active = task.finishedAt === null;
      const reason = publicBlockedReason(task);
      const scheduled = active && reason.startsWith("scheduled:");
      const attention =
        task.status === "uncertain" ||
        (active && ["run:approval", "run:paused", "run:uncertain"].includes(reason));
      if (a2a) summary.a2aTaskCount++;
      if (a2a && active) summary.a2aActiveCount++;
      if (options?.source && options.source !== (a2a ? "a2a" : "remote")) return false;
      if (active) summary.activeCount++;
      if (scheduled) summary.scheduledCount++;
      if (attention) summary.attentionCount++;
      switch (options?.group) {
        case "active":
          return active;
        case "scheduled":
          return scheduled;
        case "attention":
          return attention;
        case "history":
          return !active;
        default:
          return true;
      }
    });
    return {
      summary,
      total: matches.length,
      tasks: matches.slice(offset, offset + limit).map((task) => exposeTask(task)),
    };
  }
  return {
    async collaboration() {
      await initialize();
      await ensureFresh();
      return [...tasks.values()].sort(compareTaskEnqueueOrder).map((t) => ({
        taskId: t.taskId,
        parentTaskId: t.parentTaskId ?? null,
        controllerId: t.controllerId ?? null,
        clientId:
          t.resolvedClientId ||
          t.execution?.clientId ||
          t.target.clientId ||
          t.claim?.clientId ||
          "",
        status: t.status,
        createdAt: t.createdAt,
        finishedAt: t.finishedAt,
        action: t.action,
        contextId: t.resolvedConvId || t.target.conversation.id || null,
        directChat: isRemoteAgentTabId(t.resolvedTabId || t.target.tabId),
      }));
    },
    async access() {
      await initialize();
      return access.read();
    },
    async saveAccess(input) {
      await initialize();
      return serialize(() => access.save(input));
    },
    async checkRpc(clientId) {
      await initialize();
      access.assert("rpc", clientId);
    },
    async listHosted(controllerId) {
      await initialize();
      await ensureFresh();
      return [...tasks.values()]
        .filter((item) => item.taskId.startsWith("a2a_") && item.controllerId === controllerId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 100)
        .map((item) => ({
          task: exposeTask(item),
          ...(item.notBefore ? { notBefore: item.notBefore } : {}),
        }));
    },
    async listA2A() {
      await initialize();
      await ensureFresh();
      return [...tasks.values()].filter((task) => task.taskId.startsWith("a2a_")).map(exposeTask);
    },
    async create(input, channel = "remote", notBefore, controllerId, parentTaskId) {
      await initialize();
      const outcome = await serialize(async () => {
        await sweepIfDueLocked();
        const timestamp = now();
        const {
          normalized,
          expiresAt,
          requestHash: originalHash,
        } = normalizeTaskInput(input, timestamp);
        if (
          notBefore !== undefined &&
          (!Number.isSafeInteger(notBefore) ||
            notBefore < 0 ||
            notBefore > timestamp + MAX_TTL - DEFAULT_TTL)
        )
          throw new AppError(400, "REMOTE_INVALID_INPUT", "Schedule outside supported window");
        if (
          controllerId !== undefined &&
          (channel !== "a2a" || controllerId === normalized.target.clientId)
        )
          throw new AppError(400, "REMOTE_INVALID_INPUT", "A different browser is required");
        const baseHash =
          notBefore === undefined && !controllerId
            ? originalHash
            : JSON.stringify([originalHash, notBefore, controllerId]);
        const requestHash = parentTaskId ? JSON.stringify([baseHash, parentTaskId]) : baseHash;
        const existingId = normalized.idempotencyKey
          ? idempotency.get(`${channel}:${normalized.idempotencyKey}`)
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
        if (notBefore !== undefined && notBefore <= timestamp)
          throw new AppError(400, "REMOTE_INVALID_INPUT", "Schedule must be in the future");
        access.assert(channel, normalized.target.clientId);
        if (parentTaskId !== undefined && !tasks.has(parentTaskId))
          throw new AppError(400, "INVALID_PARENT", "父任务不存在或已过期");
        const taskId = randomId(channel === "a2a" ? "a2a" : "rt");
        const task: RemoteTask = {
          taskId,
          ...normalized,
          resolvedClientId: "",
          resolvedTabId: "",
          resolvedConvId: "",
          status: "queued",
          blockedReason:
            notBefore !== undefined
              ? "scheduled"
              : registry
                    .all()
                    .some((endpoint) => taskMatchesEndpoint({ ...normalized, taskId }, endpoint))
                ? ""
                : "waiting_target",
          claim: null,
          execution: null,
          opening: null,
          result: "",
          error: "",
          requestHash,
          queueSeq: nextQueueSeq++,
          createdAt: timestamp,
          updatedAt: timestamp,
          expiresAt: notBefore === undefined ? expiresAt : notBefore + DEFAULT_TTL,
          ...(notBefore === undefined ? {} : { notBefore }),
          ...(controllerId ? { controllerId } : {}),
          ...(parentTaskId ? { parentTaskId } : {}),
          stateDeadlineAt: null,
          finishedAt: null,
        };
        await persist(task);
        tasks.set(task.taskId, task);
        if (task.idempotencyKey) idempotency.set(keyOf(task), task.taskId);
        return { task: exposeTask(task), created: true };
      });
      if (outcome.created) emit({ type: "task.created", task: outcome.task });
      return outcome;
    },
    async get(taskId) {
      await initialize();
      await ensureFresh();
      return publicRemoteTask(tasks.get(taskId) ?? null);
    },
    async claim(rawEndpoint, { signal, registerOnly = false } = {}) {
      await initialize();
      const endpoint = normalizeEndpoint(rawEndpoint, now());
      void clientDirectory.record({
        clientId: endpoint.clientId,
        clientName: endpoint.clientName,
        ...(endpoint.a2aVersion ? { a2aVersion: endpoint.a2aVersion } : {}),
        seenAt: endpoint.updatedAt,
        reconnect: true,
      });
      const poll = registry.begin(endpoint, signal);
      try {
        if (!registry.closed() && !poll.signal.aborted) {
          const result = await serialize(async () => {
            if (registry.closed() || poll.signal.aborted) return null;
            await sweepIfDueLocked();
            const timestamp = now();
            // 单次扫描回收过期 claim 并构建会话锁、运行端点与排队候选视图。
            const scan = await prepareClaimScanLocked(timestamp, {
              collectAllQueued: true,
              ...(registerOnly
                ? {}
                : { cancelFilter: { clientId: endpoint.clientId, tabId: endpoint.tab.tabId } }),
            });
            const knownEndpoints = registry.all();
            for (const queued of scan.allQueued) {
              const blockedReason =
                queued.notBefore && queued.notBefore > timestamp
                  ? "scheduled"
                  : knownEndpoints.some((known) =>
                        taskMatchesEndpoint(queued, known, scan.runningEndpoints),
                      )
                    ? ""
                    : "waiting_target";
              if (queued.blockedReason === blockedReason) continue;
              const refreshed = cloneTask(queued);
              Object.assign(refreshed, { blockedReason, updatedAt: timestamp });
              await persist(refreshed);
              tasks.set(refreshed.taskId, refreshed);
            }
            if (registerOnly) return { task: null, claimToken: "", cancelCommands: [] };
            let selected: RemoteTask | null = null;
            for (const candidate of scan.readyQueued) {
              if (
                taskMatchesEndpoint(candidate, endpoint, scan.runningEndpoints) &&
                !isCandidateConversationBusy(candidate, endpoint, scan)
              ) {
                selected = candidate;
                break;
              }
              // 同会话 / 同 sessionKey 队头 FIFO 保序：不可在当前端点执行的队头任务
              // 仍保留其队列锁，阻止同队列后续任务越位抢跑，同时不阻塞无关会话。
              for (const key of headOfLineBlockKeys(candidate)) {
                scan.busyKeys.add(key);
              }
            }
            if (!selected) {
              return { task: null, claimToken: "", cancelCommands: scan.cancelCommands };
            }
            const next = cloneTask(selected);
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
            return {
              task: exposeTask(next),
              claimToken,
              cancelCommands: scan.cancelCommands,
            };
          });
          if (registry.closed() || poll.signal.aborted || !result)
            return { task: null, claimToken: "", cancelCommands: [] };
          if (registerOnly) return { task: null, claimToken: "", cancelCommands: [] };
          return result;
        }
        return { task: null, claimToken: "", cancelCommands: [] };
      } finally {
        poll.finish();
      }
    },
    async open(taskId, claimToken, endpointValue) {
      await initialize();
      return serialize(async () => {
        await sweepIfDueLocked();
        const task = requireTask(taskId);
        const endpoint = normalizeEndpoint(endpointValue, now());
        if (
          task.action !== "tab.open_run" ||
          !taskMatchesEndpoint(task, endpoint) ||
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
        await sweepIfDueLocked();
        const task = requireTask(taskId);
        const endpoint = normalizeEndpoint(endpointValue, now());
        if (
          !task.opening ||
          (taskId.startsWith("a2a_") && endpoint.a2aVersion !== "1.0") ||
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
        await sweepIfDueLocked();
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
        if (!endpoint || (taskId.startsWith("a2a_") && endpoint.a2aVersion !== "1.0"))
          throw new AppError(
            409,
            "REMOTE_ENDPOINT_OFFLINE",
            "执行端点未登记、文档已失效或客户端不支持该任务",
          );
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
        await sweepIfDueLocked();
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
        await sweepIfDueLocked();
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
        await sweepIfDueLocked();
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
        const exposed = exposeTask(next);
        emit({ type: "task.updated", task: exposed });
        return { task: exposed, duplicate: false };
      });
    },
    async cancel(taskId) {
      await initialize();
      const outcome = await serialize(async () => {
        await sweepIfDueLocked();
        const task = requireTask(taskId);
        if (task.finishedAt !== null) return { task: exposeTask(task), cancelCommand: null };
        const next = cloneTask(task);
        const timestamp = now();
        let cancelCommand: { taskId: string; executionToken: string; tabId: string } | null = null;
        if (["queued", "claimed"].includes(next.status)) {
          enterState(next, "cancelled", timestamp);
          Object.assign(next, { claim: null, finishedAt: timestamp });
        } else if (next.execution) {
          enterState(next, "cancel_requested", timestamp);
          next.blockedReason = "Controller 请求取消";
          cancelCommand = {
            taskId: next.taskId,
            executionToken: next.execution.token,
            tabId: next.execution.tabId,
          };
        } else {
          enterState(next, "uncertain", timestamp);
          next.blockedReason = "开页已派发，取消无法确认，禁止重开";
        }
        next.updatedAt = timestamp;
        await persist(next);
        tasks.set(next.taskId, next);
        return { task: exposeTask(next), cancelCommand };
      });
      emit({ type: "task.updated", task: outcome.task });
      if (outcome.cancelCommand) {
        emit({
          type: "task.cancel_requested",
          task: outcome.task,
          cancelCommand: outcome.cancelCommand,
        });
      }
      return outcome.task;
    },
    async disconnect(clientId, tabId = "", documentId = "") {
      await initialize();
      return serialize(async () => {
        const id = remoteString(clientId, "clientId", 200, true);
        await sweepIfDueLocked();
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
        if (!tabId) {
          await clientDirectory.record({
            clientId: id,
            seenAt: now(),
            disconnectedAt: now(),
          });
        }
        let changed = 0;
        for (const task of tasks.values()) {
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
        emit({ type: "clients.changed", clientId: id });
        return { disconnected: true, changed };
      });
    },
    async upsertEndpoint(rawEndpoint) {
      await initialize();
      const endpoint = normalizeEndpoint(rawEndpoint, now());
      await serialize(async () => {
        registry.upsert(endpoint);
        await clientDirectory.record({
          clientId: endpoint.clientId,
          clientName: endpoint.clientName,
          ...(endpoint.a2aVersion ? { a2aVersion: endpoint.a2aVersion } : {}),
          seenAt: endpoint.updatedAt,
          reconnect: true,
        });
        await sweepIfDueLocked();
        for (const queued of [...tasks.values()].filter(
          (candidate) => candidate.status === "queued",
        )) {
          const blockedReason =
            queued.notBefore && queued.notBefore > now()
              ? "scheduled"
              : registry.all().some((known) => taskMatchesEndpoint(queued, known))
                ? ""
                : "waiting_target";
          if (queued.blockedReason === blockedReason) continue;
          const refreshed = cloneTask(queued);
          Object.assign(refreshed, { blockedReason, updatedAt: now() });
          await persist(refreshed);
          tasks.set(refreshed.taskId, refreshed);
        }
        emit({ type: "clients.changed", clientId: endpoint.clientId });
      });
    },
    async replaceClientEndpoints(clientId, rawEndpoints, clientName) {
      await initialize();
      const timestamp = now();
      const normalized = rawEndpoints
        .map((raw) => normalizeEndpoint(raw, timestamp))
        .filter((ep) => ep.clientId === clientId);
      const resolvedName =
        normalized.find((ep) => ep.clientName)?.clientName ||
        String(clientName ?? "")
          .trim()
          .slice(0, 200);
      const a2aVersion = normalized.some((ep) => ep.a2aVersion === "1.0") ? "1.0" : undefined;
      await serialize(async () => {
        registry.replaceClient(clientId, normalized);
        await clientDirectory.record({
          clientId,
          ...(resolvedName ? { clientName: resolvedName } : {}),
          ...(a2aVersion ? { a2aVersion } : {}),
          seenAt: timestamp,
          reconnect: true,
        });
        await sweepIfDueLocked();
        for (const queued of [...tasks.values()].filter(
          (candidate) => candidate.status === "queued",
        )) {
          const blockedReason =
            queued.notBefore && queued.notBefore > now()
              ? "scheduled"
              : registry.all().some((known) => taskMatchesEndpoint(queued, known))
                ? ""
                : "waiting_target";
          if (queued.blockedReason === blockedReason) continue;
          const refreshed = cloneTask(queued);
          Object.assign(refreshed, { blockedReason, updatedAt: now() });
          await persist(refreshed);
          tasks.set(refreshed.taskId, refreshed);
        }
        emit({ type: "clients.changed", clientId });
      });
    },
    touchClient(clientId) {
      registry.touchClient(clientId);
      void clientDirectory.record({
        clientId,
        seenAt: now(),
        heartbeatOnly: true,
      });
    },
    async knownClients() {
      await initialize();
      return clientDirectory.list();
    },
    async recordClient(patch) {
      await initialize();
      return clientDirectory.record(patch);
    },
    async setClientArchived(clientId, archived, fallbackName) {
      await initialize();
      const updated = await serialize(() =>
        clientDirectory.setArchived(clientId, archived, fallbackName),
      );
      emit({ type: "clients.changed", clientId });
      return updated;
    },
    async claimForClient(clientId) {
      await initialize();
      return serialize(async () => {
        if (registry.closed()) return [];
        await sweepIfDueLocked();
        const clientEndpoints = registry.all().filter((endpoint) => endpoint.clientId === clientId);
        if (clientEndpoints.length === 0) return [];
        const timestamp = now();
        const scan = await prepareClaimScanLocked(timestamp);
        const claimed: Array<{ task: PublicRemoteTask; claimToken: string }> = [];
        for (const candidate of scan.readyQueued) {
          const endpoint = clientEndpoints.find(
            (ep) =>
              taskMatchesEndpoint(candidate, ep, scan.runningEndpoints) &&
              !isCandidateConversationBusy(candidate, ep, scan),
          );
          if (!endpoint) {
            // 同会话 / 同 sessionKey 队头 FIFO 保序：不可认领的队头保留其队列锁，
            // 阻止同队列后续任务越位执行，同时不阻塞无关会话或 agent.steer。
            for (const key of headOfLineBlockKeys(candidate)) {
              scan.busyKeys.add(key);
            }
            continue;
          }
          const next = cloneTask(candidate);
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
          for (const key of buildConversationQueueKeys(next, endpoint).exact) {
            scan.busyKeys.add(key);
          }
          claimed.push({ task: exposeTask(next), claimToken });
        }
        return claimed;
      });
    },
    async cancelCommandsForClient(clientId) {
      await initialize();
      const commands: CancelCommand[] = [];
      for (const task of tasks.values()) {
        if (task.status === "cancel_requested" && task.execution?.clientId === clientId) {
          commands.push({
            taskId: task.taskId,
            executionToken: task.execution.token,
            tabId: task.execution.tabId,
          });
        }
      }
      return commands;
    },
    async emitDelta(taskId, executionToken, delta) {
      await initialize();
      const detail = delta.detail;
      if (delta.kind === "status" && detail?.event === "run.state") {
        const { state, revision } = detail;
        if (
          typeof revision !== "number" ||
          !Number.isSafeInteger(revision) ||
          revision < 0 ||
          !(
            state === "working" ||
            state === "approval" ||
            state === "paused" ||
            state === "uncertain"
          )
        )
          return;
        await serialize(async () => {
          const task = tasks.get(taskId);
          if (
            !task ||
            task.execution?.token !== executionToken ||
            task.finishedAt !== null ||
            !["dispatched", "running"].includes(task.status) ||
            (task.runProgress && revision <= task.runProgress.revision)
          )
            return;
          const next = cloneTask(task);
          next.runProgress = { state, revision };
          next.updatedAt = now();
          await persist(next);
          tasks.set(taskId, next);
          emit({ type: "task.updated", task: exposeTask(next) });
        });
        return;
      }
      const task = tasks.get(taskId);
      if (!task || task.execution?.token !== executionToken || task.finishedAt !== null) return;
      emit({ type: "task.delta", task: exposeTask(task), delta });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async clients() {
      await initialize();
      await ensureFresh();
      return registry.clients();
    },
    page,
    async list(options) {
      return (await page(options)).tasks;
    },
    async sweep() {
      await initialize();
      return serialize(sweepLocked);
    },
    async shutdown() {
      clearInterval(sweepTimer);
      registry.shutdown();
      await mutationQueue;
      await clientDirectory.flush();
    },
    async ready() {
      await repository.ready();
      await initialize();
    },
    async stats() {
      await initialize();
      await ensureFresh();
      const statusCounts: Partial<Record<RemoteTaskStatus, number>> = {};
      for (const task of tasks.values())
        statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
      return {
        statusCounts,
        onlineClients: registry.clients().length,
        activePulls: registry.activePulls(),
      };
    },
  };
}
