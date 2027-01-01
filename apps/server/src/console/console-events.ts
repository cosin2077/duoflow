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
      readonly delta?: {
        readonly kind: "text" | "thinking" | "tool" | "status";
        readonly text?: string;
        readonly detail?: Record<string, unknown>;
      };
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
}): ConsoleEventBus {
  const now = options.now ?? (() => Date.now());
  const listeners = new Set<(event: ConsoleBusEvent) => void>();
  const liveRuns = new Map<string, InternalLiveRun>();
  let clientsChangedTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingClientId: string | undefined;
  let closed = false;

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
      emit({
        type: "task.event",
        kind: "updated",
        taskId: event.task.taskId,
        task: event.task,
        ts: now(),
      });
      return;
    }
    if (event.type === "task.delta") {
      emit({
        type: "task.event",
        kind: "delta",
        taskId: event.task.taskId,
        task: event.task,
        delta: event.delta,
        ts: now(),
      });
    }
  });

  const unsubscribeEvals = options.evalJobs.subscribe((event: EvalJobStreamEvent) => {
    emit({ type: "eval.event", event, ts: now() });
  });

  const pruneLiveRuns = (): void => {
    const ts = now();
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
    shutdown() {
      closed = true;
      if (clientsChangedTimer) {
        clearTimeout(clientsChangedTimer);
        clientsChangedTimer = null;
      }
      clearInterval(sweepTimer);
      unsubscribeRemote();
      unsubscribeEvals();
      listeners.clear();
      liveRuns.clear();
    },
  };
}
