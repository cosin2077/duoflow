import type { EvalJobStore, EvalJobStreamEvent } from "../evals/job-store.js";
import type { LiveTelemetryEvent } from "../http/contracts.js";
import type { TrajectoryIndexItem } from "../http/routes/trajectory-routes.js";
import type { PublicRemoteTask } from "../remote-control/model.js";
import type { RemoteStoreEvent, RemoteTaskStore } from "../remote-control/task-coordinator.js";

const MAX_LIVE_RUNS = 50;
const MAX_STEPS_PER_RUN = 120;
const COMPLETED_RUN_TTL_MS = 2 * 60 * 1000;
const IDLE_RUNNING_TTL_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 30 * 1000;
const CLIENT_CHANGE_COALESCE_MS = 150;
const DEFAULT_DELTA_COALESCE_MS = 50;
const MAX_TASK_STREAM_BUFFERS = 64;
const MAX_TASK_BUFFER_EVENTS = 150;
const MAX_TASK_BUFFER_BYTES = 64 * 1024;
const MAX_TASK_SNAPSHOT_TEXT_CHARS = 16 * 1024;
const MAX_TASK_SNAPSHOT_REASONING_CHARS = 4 * 1024;
const MAX_TASK_SNAPSHOT_STEPS = 40;
const TERMINAL_TASK_BUFFER_TTL_MS = 60 * 1000;
const MAX_COALESCED_TEXT_CHARS = 12 * 1024;

export interface TaskDeltaPayload {
  readonly kind: "text" | "thinking" | "tool" | "status";
  readonly text?: string;
  readonly detail?: Record<string, unknown>;
}

export interface TaskStreamBufferedEvent {
  readonly seq: number;
  readonly ts: number;
  readonly delta: TaskDeltaPayload;
}

export interface TaskStreamSnapshotStep {
  readonly id: string;
  readonly callId?: string;
  readonly kind: "tool" | "status";
  readonly name: string;
  readonly detail: string;
  readonly status: "running" | "ok" | "error";
  readonly startedAt: number;
  readonly finishedAt?: number;
}

export interface TaskStreamSnapshot {
  readonly taskId: string;
  readonly lastSeq: number;
  readonly textTail: string;
  readonly textMessageId: string;
  readonly reasoningTail: string;
  readonly lastStatus: string;
  readonly steps: readonly TaskStreamSnapshotStep[];
  readonly truncatedLeading: boolean;
  readonly updatedAt: number;
}

export type TaskStreamReplayResult =
  | {
      readonly mode: "replay";
      readonly taskId: string;
      readonly lastSeq: number;
      readonly events: readonly TaskStreamBufferedEvent[];
    }
  | {
      readonly mode: "snapshot";
      readonly taskId: string;
      readonly lastSeq: number;
      readonly snapshot: TaskStreamSnapshot;
    };

export type LiveRunStatus = "running" | "completed" | "failed" | "aborted" | "disconnected";
export type LiveRunRemoveReason = "archived" | "expired" | "evicted";

export interface LiveRunStep {
  readonly id: string;
  readonly eventType: LiveTelemetryEvent["eventType"];
  readonly ts: number;
  readonly callId?: string;
  readonly name?: string;
  readonly model?: string;
  readonly status?: string;
  readonly durationMs?: number | null;
  readonly prompt?: string;
  readonly argsPreview?: string;
  readonly resultPreview?: string;
  readonly error?: string;
  readonly tokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export interface LiveRunSummary {
  readonly runId: string;
  readonly revision: number;
  readonly conversationId: string | null;
  readonly clientId: string;
  readonly clientName: string;
  readonly title: string;
  readonly origin: string | null;
  readonly siteUrl: string | null;
  readonly model: string | null;
  readonly mode: string | null;
  readonly source: string | null;
  readonly extensionVersion: string | null;
  readonly status: LiveRunStatus;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly endedAt: number | null;
  readonly durationMs: number;
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly toolFailureCount: number;
  readonly totalTokens: number;
  readonly stepCount: number;
  readonly lastStepSummary: string;
  readonly finalizedTrajectoryId: string | null;
}

export interface LiveRunStatusSummary {
  readonly runId: string;
  readonly revision: number;
  readonly conversationId: string | null;
  readonly clientId: string;
  readonly status: LiveRunStatus;
  readonly startedAt: number;
}

export interface LiveRunDetail extends LiveRunSummary {
  readonly steps: readonly LiveRunStep[];
}

export function toLiveRunStatusSummary(run: LiveRunSummary): LiveRunStatusSummary {
  return {
    runId: run.runId,
    revision: run.revision,
    conversationId: run.conversationId,
    clientId: run.clientId,
    status: run.status,
    startedAt: run.startedAt,
  };
}

export type ConsoleBusEvent =
  | { readonly type: "clients.changed"; readonly clientId?: string; readonly ts: number }
  | {
      readonly type: "task.event";
      readonly kind: "created" | "updated" | "delta";
      readonly taskId: string;
      readonly task: PublicRemoteTask;
      readonly seq?: number;
      readonly delta?: TaskDeltaPayload;
      readonly ts: number;
    }
  | {
      readonly type: "trajectory.upserted";
      readonly id: string;
      readonly item: TrajectoryIndexItem;
      readonly overwritten: boolean;
      readonly ts: number;
    }
  | { readonly type: "trajectory.deleted"; readonly id: string; readonly ts: number }
  | { readonly type: "eval.event"; readonly event: EvalJobStreamEvent; readonly ts: number }
  | {
      readonly type: "live_run.updated";
      readonly run: LiveRunSummary;
      readonly step?: LiveRunStep;
      readonly statusChanged: boolean;
      readonly ts: number;
    }
  | {
      readonly type: "live_run.removed";
      readonly runId: string;
      readonly clientId?: string;
      readonly conversationId: string | null;
      readonly finalizedTrajectoryId: string | null;
      readonly reason?: LiveRunRemoveReason;
      readonly ts: number;
    };

export interface ConsoleEventBus {
  subscribe(listener: (event: ConsoleBusEvent) => void): () => void;
  emitClientsChanged(clientId?: string): void;
  emitTrajectoryUpserted(
    id: string,
    item: TrajectoryIndexItem,
    overwritten: boolean,
    options?: { readonly finalizeLiveRun?: boolean },
  ): void;
  emitTrajectoryDeleted(id: string): void;
  ingestLiveTelemetry(
    clientId: string,
    clientName: string,
    events: readonly LiveTelemetryEvent[],
  ): void;
  markClientDisconnected(clientId: string): void;
  clearUnwatchedRuns(): void;
  listLiveRuns(): LiveRunSummary[];
  listActiveLiveRunStatuses(): LiveRunStatusSummary[];
  getLiveRun(runId: string): LiveRunDetail | null;
  findActiveLiveRunForConversation(clientId: string, convId: string): LiveRunDetail | null;
  getTaskStreamReplay(taskId: string, afterSeq?: number): TaskStreamReplayResult | null;
  shutdown(): void;
}

interface InternalLiveRun {
  runId: string;
  revision: number;
  lastEventSeq: number;
  conversationId: string | null;
  clientId: string;
  clientName: string;
  title: string;
  origin: string | null;
  siteUrl: string | null;
  model: string | null;
  mode: string | null;
  source: string | null;
  extensionVersion: string | null;
  status: LiveRunStatus;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
  modelCalls: number;
  toolCalls: number;
  toolFailureCount: number;
  totalTokens: number;
  stepSeq: number;
  lastStepSummary: string;
  finalizedTrajectoryId: string | null;
  steps: LiveRunStep[];
}

function asString(value: unknown, maxLen = 500): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeTerminalStatus(raw: unknown): LiveRunStatus {
  const s = typeof raw === "string" ? raw.toLowerCase() : "";
  if (s === "completed" || s === "complete") return "completed";
  if (s === "aborted" || s === "cancelled" || s === "canceled") return "aborted";
  if (s === "failed" || s === "error") return "failed";
  return "completed";
}

function summarizeStep(step: LiveRunStep): string {
  switch (step.eventType) {
    case "run.start":
      return step.prompt ? `开始：${step.prompt.slice(0, 80)}` : "任务已启动";
    case "model.request":
      return step.model ? `请求模型 ${step.model}` : "请求模型中";
    case "model.response":
      return step.durationMs != null ? `模型响应 (${Math.round(step.durationMs)}ms)` : "模型已响应";
    case "model.failure":
      return step.error ? `模型错误：${step.error.slice(0, 80)}` : "模型请求失败";
    case "tool.call":
      return step.name ? `调用工具 ${step.name}` : "调用工具";
    case "tool.result":
      return step.name
        ? step.status === "failed"
          ? `工具失败 ${step.name}`
          : `工具完成 ${step.name}`
        : "工具执行完成";
    case "tool.failure":
      return step.name ? `工具异常 ${step.name}` : "工具执行异常";
    case "run.end":
      return step.status === "failed"
        ? "运行失败"
        : step.status === "aborted"
          ? "运行已中止"
          : "运行已完成";
  }
}

function toSummary(run: InternalLiveRun, nowMs: number): LiveRunSummary {
  const endRef = run.endedAt ?? nowMs;
  return {
    runId: run.runId,
    revision: run.revision,
    conversationId: run.conversationId,
    clientId: run.clientId,
    clientName: run.clientName,
    title: run.title,
    origin: run.origin,
    siteUrl: run.siteUrl,
    model: run.model,
    mode: run.mode,
    source: run.source,
    extensionVersion: run.extensionVersion,
    status: run.status,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    durationMs: Math.max(0, endRef - run.startedAt),
    modelCalls: run.modelCalls,
    toolCalls: run.toolCalls,
    toolFailureCount: run.toolFailureCount,
    totalTokens: run.totalTokens,
    stepCount: run.steps.length,
    lastStepSummary: run.lastStepSummary,
    finalizedTrajectoryId: run.finalizedTrajectoryId,
  };
}

export function createConsoleEventBus(options: {
  readonly remote: RemoteTaskStore;
  readonly evalJobs: EvalJobStore;
  readonly now?: () => number;
  readonly deltaCoalesceMs?: number;
}): ConsoleEventBus {
  const now = options.now ?? (() => Date.now());
  const deltaCoalesceMs = Math.max(0, options.deltaCoalesceMs ?? DEFAULT_DELTA_COALESCE_MS);
  const listeners = new Set<(event: ConsoleBusEvent) => void>();
  const liveRuns = new Map<string, InternalLiveRun>();
  let clientsChangedTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingClientId: string | undefined;
  let closed = false;

  interface TaskStreamBufferEntry {
    taskId: string;
    lastSeq: number;
    updatedAt: number;
    terminalAt: number | null;
    events: Array<TaskStreamBufferedEvent & { bytes: number }>;
    totalBytes: number;
    textTail: string;
    textMessageId: string;
    reasoningTail: string;
    lastStatus: string;
    steps: TaskStreamSnapshotStep[];
    truncatedLeading: boolean;
    lastEmitAt: number;
    pendingKind: "text" | "thinking" | null;
    pendingText: string;
    pendingDetail: Record<string, unknown> | undefined;
    pendingTask: PublicRemoteTask | null;
    flushTimer: ReturnType<typeof setTimeout> | null;
  }

  const taskBuffers = new Map<string, TaskStreamBufferEntry>();
  const MAX_TRACKED_TASK_SEQS = 4_096;
  const taskLastSeqs = new Map<string, number>();

  const recordTaskLastSeq = (taskId: string, seq: number): void => {
    taskLastSeqs.delete(taskId);
    taskLastSeqs.set(taskId, seq);
    while (taskLastSeqs.size > MAX_TRACKED_TASK_SEQS) {
      const oldest = taskLastSeqs.keys().next().value;
      if (oldest === undefined) break;
      taskLastSeqs.delete(oldest);
    }
  };

  const isTerminalTask = (task: PublicRemoteTask): boolean =>
    task.finishedAt !== null ||
    task.status === "completed" ||
    task.status === "failed" ||
    task.status === "cancelled";

  const getOrCreateTaskBuffer = (taskId: string, ts: number): TaskStreamBufferEntry => {
    let entry = taskBuffers.get(taskId);
    if (entry) {
      taskBuffers.delete(taskId);
      taskBuffers.set(taskId, entry);
      return entry;
    }
    while (taskBuffers.size >= MAX_TASK_STREAM_BUFFERS) {
      let evictKey: string | null = null;
      for (const [k, candidate] of taskBuffers) {
        if (candidate.terminalAt !== null) {
          evictKey = k;
          break;
        }
      }
      if (!evictKey) evictKey = taskBuffers.keys().next().value ?? null;
      if (!evictKey) break;
      const victim = taskBuffers.get(evictKey);
      if (victim?.flushTimer) clearTimeout(victim.flushTimer);
      if (victim && victim.lastSeq > 0) {
        recordTaskLastSeq(evictKey, victim.lastSeq);
      }
      taskBuffers.delete(evictKey);
    }
    const prevSeq = taskLastSeqs.get(taskId) ?? 0;
    entry = {
      taskId,
      lastSeq: prevSeq,
      updatedAt: ts,
      terminalAt: null,
      events: [],
      totalBytes: 0,
      textTail: "",
      textMessageId: "",
      reasoningTail: "",
      lastStatus: "",
      steps: [],
      truncatedLeading: prevSeq > 0,
      lastEmitAt: 0,
      pendingKind: null,
      pendingText: "",
      pendingDetail: undefined,
      pendingTask: null,
      flushTimer: null,
    };
    taskBuffers.set(taskId, entry);
    return entry;
  };

  const applyDeltaToSnapshot = (
    entry: TaskStreamBufferEntry,
    delta: TaskDeltaPayload,
    ts: number,
  ): void => {
    if (delta.kind === "text" && typeof delta.text === "string" && delta.text.length > 0) {
      const msgId =
        delta.detail && typeof delta.detail.messageId === "string"
          ? delta.detail.messageId.trim()
          : "";
      if (
        msgId &&
        entry.textMessageId &&
        msgId !== entry.textMessageId &&
        entry.textTail.length > 0 &&
        !entry.textTail.endsWith("\n\n")
      ) {
        entry.textTail += entry.textTail.endsWith("\n") ? "\n" : "\n\n";
      }
      if (msgId) entry.textMessageId = msgId;
      entry.textTail += delta.text;
      if (entry.textTail.length > MAX_TASK_SNAPSHOT_TEXT_CHARS) {
        entry.textTail = entry.textTail.slice(-MAX_TASK_SNAPSHOT_TEXT_CHARS);
        entry.truncatedLeading = true;
      }
      return;
    }
    if (delta.kind === "thinking" && typeof delta.text === "string" && delta.text.length > 0) {
      entry.reasoningTail += delta.text;
      if (entry.reasoningTail.length > MAX_TASK_SNAPSHOT_REASONING_CHARS) {
        entry.reasoningTail = entry.reasoningTail.slice(-MAX_TASK_SNAPSHOT_REASONING_CHARS);
      }
      return;
    }
    if (delta.kind === "status" && typeof delta.text === "string" && delta.text.trim()) {
      entry.lastStatus = delta.text.trim().slice(0, 160);
      return;
    }
    if (delta.kind === "tool") {
      const detail = delta.detail && typeof delta.detail === "object" ? delta.detail : {};
      const toolName =
        (typeof detail.toolName === "string" && detail.toolName.trim()) ||
        (typeof detail.name === "string" && detail.name.trim()) ||
        (typeof delta.text === "string" ? delta.text.trim() : "");
      if (!toolName) return;
      const callId = typeof detail.callId === "string" ? detail.callId.trim() : "";
      const phase = typeof detail.phase === "string" ? detail.phase : "";
      const statusRaw = typeof detail.status === "string" ? detail.status : "";
      const isResult =
        phase === "result" ||
        statusRaw === "completed" ||
        statusRaw === "failed" ||
        statusRaw === "error" ||
        detail.ok === true ||
        detail.ok === false;
      const outcome: "ok" | "error" =
        statusRaw === "failed" || statusRaw === "error" || detail.ok === false ? "error" : "ok";
      const summaryDetail =
        (typeof detail.summary === "string" && detail.summary.trim()) ||
        (typeof delta.text === "string" ? delta.text.trim() : "");
      if (isResult) {
        let matched: TaskStreamSnapshotStep | undefined;
        for (let i = entry.steps.length - 1; i >= 0; i -= 1) {
          const st = entry.steps[i]!;
          if (st.kind !== "tool" || st.status !== "running") continue;
          if ((callId && st.callId === callId) || (!callId && st.name === toolName)) {
            matched = st;
            break;
          }
        }
        if (matched) {
          entry.steps[entry.steps.indexOf(matched)] = {
            ...matched,
            status: outcome,
            finishedAt: ts,
            ...(summaryDetail && !matched.detail ? { detail: summaryDetail.slice(0, 200) } : {}),
          };
        } else {
          entry.steps.push({
            id: callId || `step_${entry.lastSeq}`,
            ...(callId ? { callId } : {}),
            kind: "tool",
            name: toolName.slice(0, 80),
            detail: summaryDetail.slice(0, 200),
            status: outcome,
            startedAt: ts,
            finishedAt: ts,
          });
        }
      } else {
        entry.steps.push({
          id: callId || `step_${entry.lastSeq}`,
          ...(callId ? { callId } : {}),
          kind: "tool",
          name: toolName.slice(0, 80),
          detail: summaryDetail.slice(0, 200),
          status: "running",
          startedAt: ts,
        });
      }
      if (entry.steps.length > MAX_TASK_SNAPSHOT_STEPS) {
        entry.steps.splice(0, entry.steps.length - MAX_TASK_SNAPSHOT_STEPS);
      }
    }
  };

  const commitAndEmitDelta = (
    entry: TaskStreamBufferEntry,
    task: PublicRemoteTask,
    delta: TaskDeltaPayload,
    ts: number,
  ): void => {
    entry.lastSeq += 1;
    recordTaskLastSeq(entry.taskId, entry.lastSeq);
    entry.updatedAt = ts;
    entry.lastEmitAt = ts;
    const seq = entry.lastSeq;
    const serializedBytes = Buffer.byteLength(JSON.stringify(delta), "utf8");
    entry.events.push({ seq, ts, delta, bytes: serializedBytes });
    entry.totalBytes += serializedBytes;
    while (
      entry.events.length > MAX_TASK_BUFFER_EVENTS ||
      (entry.events.length > 1 && entry.totalBytes > MAX_TASK_BUFFER_BYTES)
    ) {
      const removed = entry.events.shift();
      if (removed) entry.totalBytes = Math.max(0, entry.totalBytes - removed.bytes);
      entry.truncatedLeading = true;
    }
    applyDeltaToSnapshot(entry, delta, ts);
    emit({
      type: "task.event",
      kind: "delta",
      taskId: task.taskId,
      task,
      seq,
      delta,
      ts,
    });
  };

  const flushPendingDelta = (entry: TaskStreamBufferEntry): void => {
    if (entry.flushTimer) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
    }
    if (!entry.pendingKind || !entry.pendingTask) return;
    const delta: TaskDeltaPayload = {
      kind: entry.pendingKind,
      text: entry.pendingText,
      ...(entry.pendingDetail ? { detail: entry.pendingDetail } : {}),
    };
    const task = entry.pendingTask;
    entry.pendingKind = null;
    entry.pendingText = "";
    entry.pendingDetail = undefined;
    entry.pendingTask = null;
    commitAndEmitDelta(entry, task, delta, now());
  };

  const enqueueDelta = (task: PublicRemoteTask, delta: TaskDeltaPayload): void => {
    const ts = now();
    const entry = getOrCreateTaskBuffer(task.taskId, ts);
    const isCoalesceable =
      deltaCoalesceMs > 0 &&
      (delta.kind === "text" || delta.kind === "thinking") &&
      typeof delta.text === "string" &&
      delta.text.length > 0;

    if (!isCoalesceable) {
      flushPendingDelta(entry);
      commitAndEmitDelta(entry, task, delta, ts);
      return;
    }

    const incomingMsgId =
      delta.detail && typeof delta.detail.messageId === "string" ? delta.detail.messageId : "";
    const pendingMsgId =
      entry.pendingDetail && typeof entry.pendingDetail.messageId === "string"
        ? entry.pendingDetail.messageId
        : "";

    // Leading-edge immediate emit when quiet for >= deltaCoalesceMs so time-to-first-token is 0ms.
    if (!entry.pendingKind && ts - entry.lastEmitAt >= deltaCoalesceMs) {
      commitAndEmitDelta(entry, task, delta, ts);
      return;
    }

    if (
      entry.pendingKind &&
      (entry.pendingKind !== delta.kind ||
        incomingMsgId !== pendingMsgId ||
        entry.pendingText.length + delta.text!.length > MAX_COALESCED_TEXT_CHARS)
    ) {
      flushPendingDelta(entry);
    }

    if (!entry.pendingKind) {
      entry.pendingKind = delta.kind;
      entry.pendingText = delta.text!;
      entry.pendingDetail = delta.detail;
      entry.pendingTask = task;
    } else {
      entry.pendingText += delta.text!;
      entry.pendingTask = task;
    }

    if (!entry.flushTimer) {
      entry.flushTimer = setTimeout(() => {
        entry.flushTimer = null;
        if (!closed) flushPendingDelta(entry);
      }, deltaCoalesceMs);
      entry.flushTimer.unref?.();
    }
  };

  const pruneTaskBuffers = (ts: number): void => {
    for (const [taskId, entry] of taskBuffers) {
      if (entry.terminalAt !== null && ts - entry.terminalAt > TERMINAL_TASK_BUFFER_TTL_MS) {
        if (entry.flushTimer) clearTimeout(entry.flushTimer);
        taskBuffers.delete(taskId);
      }
    }
  };

  const emit = (event: ConsoleBusEvent): void => {
    if (closed) return;
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so one broken socket never disrupts others.
      }
    }
  };

  const emitClientsChanged = (clientId?: string): void => {
    if (closed) return;
    if (pendingClientId === undefined) pendingClientId = clientId;
    else if (clientId !== pendingClientId) pendingClientId = undefined;
    if (clientsChangedTimer) return;
    clientsChangedTimer = setTimeout(() => {
      clientsChangedTimer = null;
      const cid = pendingClientId;
      pendingClientId = undefined;
      emit({
        type: "clients.changed",
        ...(cid ? { clientId: cid } : {}),
        ts: now(),
      });
    }, CLIENT_CHANGE_COALESCE_MS);
    clientsChangedTimer.unref?.();
  };

  const unsubscribeRemote = options.remote.subscribe((event: RemoteStoreEvent) => {
    if (event.type === "clients.changed") {
      emitClientsChanged(event.clientId);
      return;
    }
    if (event.type === "task.created") {
      const existing = taskBuffers.get(event.task.taskId);
      if (existing) flushPendingDelta(existing);
      emit({
        type: "task.event",
        kind: "created",
        taskId: event.task.taskId,
        task: event.task,
        ts: now(),
      });
      return;
    }
    if (event.type === "task.updated") {
      const ts = now();
      const existing = taskBuffers.get(event.task.taskId);
      if (existing) {
        flushPendingDelta(existing);
        if (isTerminalTask(event.task) && existing.terminalAt === null) {
          existing.terminalAt = ts;
        }
      }
      emit({
        type: "task.event",
        kind: "updated",
        taskId: event.task.taskId,
        task: event.task,
        ts,
      });
      return;
    }
    if (event.type === "task.delta") {
      enqueueDelta(event.task, event.delta);
    }
  });

  const unsubscribeEvals = options.evalJobs.subscribe((event: EvalJobStreamEvent) => {
    emit({ type: "eval.event", event, ts: now() });
  });

  const pruneLiveRuns = (): void => {
    const ts = now();
    pruneTaskBuffers(ts);
    for (const [runId, run] of liveRuns) {
      const expired =
        run.status === "running"
          ? ts - run.updatedAt > IDLE_RUNNING_TTL_MS
          : ts - (run.endedAt ?? run.updatedAt) > COMPLETED_RUN_TTL_MS;
      if (expired) {
        liveRuns.delete(runId);
        emit({
          type: "live_run.removed",
          runId,
          clientId: run.clientId,
          conversationId: run.conversationId,
          finalizedTrajectoryId: run.finalizedTrajectoryId,
          reason: run.finalizedTrajectoryId ? "archived" : "expired",
          ts,
        });
      }
    }
    while (liveRuns.size > MAX_LIVE_RUNS) {
      let oldestId: string | null = null;
      let oldestTs = Number.POSITIVE_INFINITY;
      for (const [runId, run] of liveRuns) {
        // Prefer evicting non-running entries first.
        const weight = run.status === "running" ? run.updatedAt + 1e12 : run.updatedAt;
        if (weight < oldestTs) {
          oldestTs = weight;
          oldestId = runId;
        }
      }
      if (!oldestId) break;
      const evicted = liveRuns.get(oldestId);
      liveRuns.delete(oldestId);
      if (evicted) {
        emit({
          type: "live_run.removed",
          runId: evicted.runId,
          clientId: evicted.clientId,
          conversationId: evicted.conversationId,
          finalizedTrajectoryId: evicted.finalizedTrajectoryId,
          reason: evicted.finalizedTrajectoryId ? "archived" : "evicted",
          ts,
        });
      }
    }
  };

  const sweepTimer = setInterval(pruneLiveRuns, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emitClientsChanged,
    emitTrajectoryUpserted(id, item, overwritten, options) {
      const ts = now();
      emit({ type: "trajectory.upserted", id, item, overwritten, ts });
      if (options?.finalizeLiveRun === false) return;
      // Transition matching live runs so the UI can smoothly hand off to the archived trajectory.
      // When item.runId is present, match strictly by runId so sibling runs in the same conversation
      // are never misassociated. Only fall back to constrained conversationId matching for legacy uploads
      // without runId.
      const itemRunId =
        typeof item.runId === "string" && item.runId.trim() ? item.runId.trim() : "";
      const matchedRunIds: string[] = [];
      if (itemRunId) {
        if (liveRuns.has(itemRunId)) matchedRunIds.push(itemRunId);
      } else if (item.conversationId) {
        let bestId: string | null = null;
        let bestUpdatedAt = -1;
        for (const [runId, run] of liveRuns) {
          if (
            run.conversationId === item.conversationId &&
            run.status !== "running" &&
            (!item.clientId || run.clientId === item.clientId) &&
            run.updatedAt >= bestUpdatedAt
          ) {
            bestId = runId;
            bestUpdatedAt = run.updatedAt;
          }
        }
        if (bestId) matchedRunIds.push(bestId);
      }

      for (const runId of matchedRunIds) {
        const run = liveRuns.get(runId);
        if (!run) continue;
        run.finalizedTrajectoryId = id;
        if (run.status === "running") {
          run.status = normalizeTerminalStatus(item.outcome);
          run.endedAt = ts;
        }
        run.revision += 1;
        run.updatedAt = ts;
        liveRuns.delete(runId);
        emit({
          type: "live_run.removed",
          runId: run.runId,
          clientId: run.clientId,
          conversationId: run.conversationId,
          finalizedTrajectoryId: id,
          reason: "archived",
          ts,
        });
      }
    },
    emitTrajectoryDeleted(id) {
      emit({ type: "trajectory.deleted", id, ts: now() });
    },
    ingestLiveTelemetry(clientId, clientName, events) {
      if (closed || events.length === 0) return;
      const tsNow = now();
      for (const ev of events) {
        const evTs = Number.isFinite(ev.ts) ? ev.ts : tsNow;
        const data = ev.data ?? {};
        let run = liveRuns.get(ev.runId);
        const existed = Boolean(run);
        const prevStatus = run?.status;
        const prevConversationId = run?.conversationId ?? null;
        const prevClientId = run?.clientId ?? null;
        const prevStartedAt = run?.startedAt ?? null;
        if (!run) {
          // When a new run starts in the same conversation, clear any stale terminal runs for that
          // conversation so completed runs never pile up alongside the newly active run.
          if (ev.eventType === "run.start" && ev.conversationId) {
            for (const [staleId, staleRun] of liveRuns) {
              if (
                staleId !== ev.runId &&
                staleRun.conversationId === ev.conversationId &&
                staleRun.status !== "running"
              ) {
                liveRuns.delete(staleId);
                emit({
                  type: "live_run.removed",
                  runId: staleRun.runId,
                  clientId: staleRun.clientId,
                  conversationId: staleRun.conversationId,
                  finalizedTrajectoryId: staleRun.finalizedTrajectoryId,
                  reason: staleRun.finalizedTrajectoryId ? "archived" : "evicted",
                  ts: tsNow,
                });
              }
            }
          }
          run = {
            runId: ev.runId,
            revision: 0,
            lastEventSeq: 0,
            conversationId: ev.conversationId ?? null,
            clientId,
            clientName: clientName || clientId,
            title: ev.title || asString(data.prompt, 120) || "运行中任务",
            origin: ev.origin ?? null,
            siteUrl: ev.siteUrl ?? null,
            model: ev.model ?? null,
            mode: ev.mode ?? null,
            source: ev.source ?? null,
            extensionVersion: ev.extensionVersion ?? null,
            status: "running",
            startedAt: evTs,
            updatedAt: tsNow,
            endedAt: null,
            modelCalls: 0,
            toolCalls: 0,
            toolFailureCount: 0,
            totalTokens: 0,
            stepSeq: 0,
            lastStepSummary: "",
            finalizedTrajectoryId: null,
            steps: [],
          };
          liveRuns.set(ev.runId, run);
        }

        // Deduplicate replayed numbered events (seq > 0) for an existing run.
        // Never drop terminal `run.end`, and allow a new worker epoch (`run.start` with seq=1 and
        // resumed !== true, e.g. after service worker restart) to reset `lastEventSeq`.
        const evSeq =
          typeof ev.seq === "number" && Number.isFinite(ev.seq) && ev.seq > 0
            ? Math.trunc(ev.seq)
            : undefined;
        const isNewWorkerEpochStart =
          existed && ev.eventType === "run.start" && evSeq === 1 && data.resumed !== true;
        if (isNewWorkerEpochStart) {
          run.lastEventSeq = 1;
        } else if (
          existed &&
          ev.eventType !== "run.end" &&
          evSeq !== undefined &&
          evSeq <= run.lastEventSeq
        ) {
          if (run.status === "disconnected") {
            run.status = "running";
            run.endedAt = null;
            run.revision += 1;
            run.updatedAt = tsNow;
            emit({
              type: "live_run.updated",
              run: toSummary(run, tsNow),
              statusChanged: true,
              ts: tsNow,
            });
          }
          continue;
        } else if (evSeq !== undefined && evSeq > run.lastEventSeq) {
          run.lastEventSeq = evSeq;
        }

        if (ev.conversationId) run.conversationId = ev.conversationId;
        if (clientName) run.clientName = clientName;
        if (ev.title) run.title = ev.title;
        if (ev.origin) run.origin = ev.origin;
        if (ev.siteUrl) run.siteUrl = ev.siteUrl;
        if (ev.model) run.model = ev.model;
        if (ev.mode) run.mode = ev.mode;
        if (ev.source) run.source = ev.source;
        if (ev.extensionVersion) run.extensionVersion = ev.extensionVersion;

        // Recover disconnected runs when live telemetry resumes after extension reconnect.
        const recoveredFromDisconnect = ev.eventType !== "run.end" && run.status === "disconnected";
        if (recoveredFromDisconnect) {
          run.status = "running";
          run.endedAt = null;
        }

        run.updatedAt = tsNow;

        // Mid-run reconnect snapshot (run.start on an already tracked run, or data.resumed === true
        // with existing steps): refresh metadata/status without appending a duplicate run.start step.
        if (
          ev.eventType === "run.start" &&
          existed &&
          (data.resumed === true || run.steps.length > 0)
        ) {
          run.revision += 1;
          if (recoveredFromDisconnect && run.lastStepSummary === "设备连接已断开") {
            const lastStep = run.steps[run.steps.length - 1];
            run.lastStepSummary = lastStep ? summarizeStep(lastStep) : "运行中";
          }
          const statusChanged =
            recoveredFromDisconnect ||
            run.status !== prevStatus ||
            run.conversationId !== prevConversationId ||
            run.clientId !== prevClientId ||
            run.startedAt !== prevStartedAt;
          emit({
            type: "live_run.updated",
            run: toSummary(run, tsNow),
            statusChanged,
            ts: tsNow,
          });
          continue;
        }

        const stepModel = asString(data.model, 200) ?? ev.model;
        if (stepModel && !run.model) run.model = stepModel;
        const rawTotalTokens = asNumber(data.totalTokens) ?? asNumber(data.tokens);
        const inputTokens = asNumber(data.inputTokens);
        const outputTokens = asNumber(data.outputTokens);
        const stepTokens =
          rawTotalTokens !== undefined
            ? rawTotalTokens
            : inputTokens !== undefined || outputTokens !== undefined
              ? (inputTokens ?? 0) + (outputTokens ?? 0)
              : undefined;
        const durationMs = asNumber(data.durationMs);
        const status = asString(data.status, 64);

        if (ev.eventType === "model.response" || ev.eventType === "model.failure") {
          run.modelCalls += 1;
          if (stepTokens !== undefined && stepTokens > 0) run.totalTokens += stepTokens;
        } else if (ev.eventType === "tool.call") {
          run.toolCalls += 1;
        } else if (ev.eventType === "tool.result") {
          if (status === "failed" || data.ok === false) run.toolFailureCount += 1;
        } else if (ev.eventType === "tool.failure") {
          run.toolFailureCount += 1;
        } else if (ev.eventType === "run.end") {
          run.status = normalizeTerminalStatus(data.status);
          run.endedAt = evTs;
        }

        run.stepSeq += 1;
        run.revision += 1;
        const callId = asString(data.callId, 128);
        const stepName = asString(data.name, 128);
        const stepPrompt = asString(data.prompt, 300);
        const argsPreview = asString(data.argsPreview, 500);
        const resultPreview = asString(data.resultPreview, 500);
        const stepError = asString(data.error, 400);
        const step: LiveRunStep = {
          id: `${run.runId}:${run.stepSeq}`,
          eventType: ev.eventType,
          ts: evTs,
          ...(callId !== undefined ? { callId } : {}),
          ...(stepName !== undefined ? { name: stepName } : {}),
          ...(stepModel !== undefined ? { model: stepModel } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(stepPrompt !== undefined ? { prompt: stepPrompt } : {}),
          ...(argsPreview !== undefined ? { argsPreview } : {}),
          ...(resultPreview !== undefined ? { resultPreview } : {}),
          ...(stepError !== undefined ? { error: stepError } : {}),
          ...(stepTokens !== undefined ? { tokens: stepTokens } : {}),
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
        };
        run.steps.push(step);
        if (run.steps.length > MAX_STEPS_PER_RUN) {
          run.steps.splice(0, run.steps.length - MAX_STEPS_PER_RUN);
        }
        run.lastStepSummary = summarizeStep(step);
        const statusChanged =
          !existed ||
          run.status !== prevStatus ||
          run.conversationId !== prevConversationId ||
          run.clientId !== prevClientId ||
          run.startedAt !== prevStartedAt;
        emit({
          type: "live_run.updated",
          run: toSummary(run, tsNow),
          step,
          statusChanged,
          ts: tsNow,
        });
      }
      pruneLiveRuns();
    },
    markClientDisconnected(clientId) {
      if (closed) return;
      const ts = now();
      for (const run of liveRuns.values()) {
        if (run.clientId !== clientId || run.status !== "running") continue;
        run.status = "disconnected";
        run.endedAt = ts;
        run.revision += 1;
        run.updatedAt = ts;
        run.lastStepSummary = "设备连接已断开";
        emit({
          type: "live_run.updated",
          run: toSummary(run, ts),
          statusChanged: true,
          ts,
        });
      }
    },
    clearUnwatchedRuns() {
      // When no admin watcher remains, extensions stop sending telemetry. Clear cached runs so
      // runs that finish while unwatched can never reappear as stale "running" entries; truly
      // active runs re-populate immediately when the next watcher subscribes via telemetry.watch.
      liveRuns.clear();
    },
    listLiveRuns() {
      pruneLiveRuns();
      const ts = now();
      return [...liveRuns.values()]
        .map((run) => toSummary(run, ts))
        .sort((a, b) => b.startedAt - a.startedAt);
    },
    listActiveLiveRunStatuses() {
      pruneLiveRuns();
      const active: LiveRunStatusSummary[] = [];
      for (const run of liveRuns.values()) {
        if (run.status !== "running") continue;
        active.push({
          runId: run.runId,
          revision: run.revision,
          conversationId: run.conversationId,
          clientId: run.clientId,
          status: run.status,
          startedAt: run.startedAt,
        });
      }
      return active.sort((a, b) => b.startedAt - a.startedAt);
    },
    getLiveRun(runId) {
      pruneLiveRuns();
      const run = liveRuns.get(runId);
      if (!run) return null;
      const ts = now();
      return {
        ...toSummary(run, ts),
        steps: [...run.steps],
      };
    },
    findActiveLiveRunForConversation(clientId, convId) {
      pruneLiveRuns();
      if (!clientId || !convId) return null;
      let best: InternalLiveRun | null = null;
      for (const run of liveRuns.values()) {
        if (run.clientId !== clientId || run.conversationId !== convId) continue;
        if (run.status !== "running") continue;
        if (!best || run.updatedAt > best.updatedAt) {
          best = run;
        }
      }
      if (!best) return null;
      const ts = now();
      return {
        ...toSummary(best, ts),
        steps: [...best.steps],
      };
    },
    getTaskStreamReplay(taskId, afterSeq) {
      const entry = taskBuffers.get(taskId);
      if (!entry) return null;
      flushPendingDelta(entry);
      if (entry.lastSeq === 0) return null;
      const requestedAfter =
        typeof afterSeq === "number" && Number.isFinite(afterSeq) && afterSeq > 0
          ? Math.floor(afterSeq)
          : 0;
      if (requestedAfter > 0) {
        if (requestedAfter >= entry.lastSeq) {
          return {
            mode: "replay",
            taskId,
            lastSeq: entry.lastSeq,
            events: [],
          };
        }
        const oldestSeq = entry.events[0]?.seq ?? entry.lastSeq + 1;
        if (requestedAfter >= oldestSeq - 1) {
          return {
            mode: "replay",
            taskId,
            lastSeq: entry.lastSeq,
            events: entry.events
              .filter((ev) => ev.seq > requestedAfter)
              .map(({ seq, ts, delta }) => ({ seq, ts, delta })),
          };
        }
      }
      return {
        mode: "snapshot",
        taskId,
        lastSeq: entry.lastSeq,
        snapshot: {
          taskId,
          lastSeq: entry.lastSeq,
          textTail: entry.textTail,
          textMessageId: entry.textMessageId,
          reasoningTail: entry.reasoningTail,
          lastStatus: entry.lastStatus,
          steps: entry.steps.map((st) => ({ ...st })),
          truncatedLeading: entry.truncatedLeading,
          updatedAt: entry.updatedAt,
        },
      };
    },
    shutdown() {
      closed = true;
      if (clientsChangedTimer) {
        clearTimeout(clientsChangedTimer);
        clientsChangedTimer = null;
      }
      for (const entry of taskBuffers.values()) {
        if (entry.flushTimer) clearTimeout(entry.flushTimer);
      }
      taskBuffers.clear();
      taskLastSeqs.clear();
      clearInterval(sweepTimer);
      unsubscribeRemote();
      unsubscribeEvals();
      listeners.clear();
      liveRuns.clear();
    },
  };
}
