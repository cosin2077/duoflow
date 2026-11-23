import {
  type RuntimeTask,
  type RuntimeTaskAction,
  RuntimeTaskDefinitionSchema,
  RuntimeTaskSchema,
} from "@web-assist/contracts";

import { RuntimeTaskRepository } from "../../platform/storage/repositories";

export const RUNTIME_TASK_ALARM = "web-assist-runtime-tasks";

interface AlarmAdapter {
  create(name: string, info: { when: number }): Promise<void> | void;
  clear(name: string): Promise<boolean> | boolean;
}

export type RuntimeTaskOutcome =
  | { status: "handled" }
  | { status: "committed" }
  | { status: "failed"; error: unknown }
  | { status: "skipped"; reason?: string }
  | {
      status: "deferred";
      mode?: "busy" | "queued" | "running" | "claim-lost";
      retryAfterMs?: number;
    };

interface SchedulerOptions {
  repository: RuntimeTaskRepository;
  alarms: AlarmAdapter;
  execute: (task: RuntimeTask, signal: AbortSignal) => Promise<RuntimeTaskOutcome>;
  owner: string;
  now?: () => number;
  maxRetries?: number;
  claimTtlMs?: number;
  onError?: (error: unknown, task: RuntimeTask, phase: "execute" | "renewal") => void;
}

function errorMessage(error: unknown): string {
  return String(error instanceof Error ? error.message : error || "runtime task failed").slice(
    0,
    500,
  );
}

function nextIntervalAt(task: RuntimeTask, at: number): number | null {
  if (task.schedule.type !== "interval") return null;
  const interval = task.schedule.intervalMs;
  const base = task.nextRunAt ?? at;
  if (base + interval > at) return base + interval;
  const steps = Math.floor((at - base) / interval) + 1;
  return base + steps * interval;
}

function isUncertain(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "uncertain" in error && error.uncertain === true
  );
}

export class RuntimeScheduler {
  private readonly now: () => number;
  private readonly maxRetries: number;
  private readonly claimTtlMs: number;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly activeExecutions = new Map<string, AbortController>();

  constructor(private readonly options: SchedulerOptions) {
    this.now = options.now ?? Date.now;
    this.maxRetries = options.maxRetries ?? 5;
    this.claimTtlMs = Math.max(1_000, options.claimTtlMs ?? 30_000);
  }

  static open(
    database: import("../../platform/storage/database").WebAssistDatabase,
    options: Omit<SchedulerOptions, "repository">,
  ): RuntimeScheduler {
    return new RuntimeScheduler({ ...options, repository: new RuntimeTaskRepository(database) });
  }

  async schedule(input: unknown): Promise<RuntimeTask> {
    const definition = RuntimeTaskDefinitionSchema.parse(input);
    const now = this.now();
    const id = definition.id ?? `task-${crypto.randomUUID()}`;
    const nextRunAt =
      definition.schedule.type === "delay"
        ? now + definition.schedule.delayMs
        : definition.schedule.type === "once"
          ? definition.schedule.runAt
          : now + definition.schedule.intervalMs;
    const task = RuntimeTaskSchema.parse({
      ...definition,
      id,
      nextRunAt,
      failureCount: 0,
      lastStatus: "pending",
      createdAt: now,
      updatedAt: now,
    });
    let stored: RuntimeTask;
    try {
      stored = definition.id
        ? await this.options.repository.add(task)
        : await this.options.repository.put(task);
    } catch (error) {
      if (
        definition.id &&
        error instanceof Error &&
        (error.name === "ConstraintError" || /constraint/iu.test(error.message))
      ) {
        throw new Error(`Runtime Task 已存在: ${definition.id}`, { cause: error });
      }
      throw error;
    }
    await this.arm();
    return stored;
  }

  async cancel(id: string): Promise<boolean> {
    const stored = await this.options.repository.get(id);
    if (stored?.monitor) throw new Error("监控须通过带revision的监控管理入口取消或清除");
    const controller = this.activeExecutions.get(id);
    if (controller && !controller.signal.aborted) {
      controller.abort(new DOMException("Runtime task cancelled", "AbortError"));
    }
    const removed = await this.options.repository.remove(id);
    await this.arm();
    return removed;
  }

  async setEnabled(id: string, enabled: boolean): Promise<RuntimeTask | undefined> {
    const current = await this.options.repository.get(id);
    if (current === undefined) return undefined;
    if (current.monitor) throw new Error("监控须通过带revision的监控管理入口暂停或恢复");
    const now = this.now();
    const nextRunAt =
      !enabled || current.nextRunAt !== null
        ? current.nextRunAt
        : current.schedule.type === "interval"
          ? now + current.schedule.intervalMs
          : current.schedule.type === "delay"
            ? now + current.schedule.delayMs
            : Math.max(now, current.schedule.runAt);
    const next = await this.options.repository.put({
      ...current,
      enabled,
      nextRunAt,
      ...(enabled && current.lastStatus === "cancelled" ? { lastStatus: "pending" } : {}),
      updatedAt: now,
    });
    await this.arm();
    return next;
  }

  async arm(): Promise<void> {
    const tasks = await this.options.repository.list();
    const next = tasks
      .filter((task) => task.enabled && task.nextRunAt !== null)
      .sort(
        (left, right) =>
          (left.nextRunAt ?? Number.MAX_SAFE_INTEGER) -
          (right.nextRunAt ?? Number.MAX_SAFE_INTEGER),
      )[0];
    if (next?.nextRunAt === null || next === undefined) {
      await this.options.alarms.clear(RUNTIME_TASK_ALARM);
      return;
    }
    await this.options.alarms.create(RUNTIME_TASK_ALARM, { when: next.nextRunAt });
  }

  async handleAlarm(name: string): Promise<void> {
    if (name !== RUNTIME_TASK_ALARM) return;
    const existing = this.inFlight.get(name);
    if (existing) return existing;
    const work = this.processDue().finally(() => this.inFlight.delete(name));
    this.inFlight.set(name, work);
    return work;
  }

  async start(): Promise<void> {
    await this.arm();
  }

  private async processDue(): Promise<void> {
    const now = this.now();
    const due = await this.options.repository.list({ dueAt: now });
    const groups = new Map<string, RuntimeTask[]>();
    for (const candidate of due) {
      const key = candidate.conversationId ?? `task:${candidate.id}`;
      groups.set(key, [...(groups.get(key) ?? []), candidate]);
    }
    await Promise.all(
      [...groups.values()].map(async (candidates) => {
        for (const candidate of candidates) {
          const claimed = await this.options.repository.claimDue(
            candidate.id,
            this.options.owner,
            candidate.nextRunAt ?? now,
            this.claimTtlMs,
          );
          if (claimed === undefined || claimed.claim === undefined) continue;
          await this.processClaim(claimed);
        }
      }),
    );
    await this.arm();
  }

  private async processClaim(task: RuntimeTask): Promise<void> {
    const claim = task.claim;
    if (claim === undefined) return;
    const now = this.now();
    if (
      task.misfire === "skip" &&
      task.schedule.type === "interval" &&
      (task.nextRunAt ?? now) + task.schedule.intervalMs < now
    ) {
      await this.options.repository.complete(task.id, claim.token, {
        nextRunAt: nextIntervalAt(task, now),
        lastStatus: "skipped",
      });
      return;
    }

    const controller = new AbortController();
    this.activeExecutions.set(task.id, controller);
    let claimLost = false;
    let renewalPending = false;
    let renewalPromise: Promise<void> | undefined;
    const reportError = (error: unknown, phase: "execute" | "renewal") => {
      try {
        this.options.onError?.(error, task, phase);
      } catch {
        // Error reporting must not change task ownership or completion semantics.
      }
    };
    const loseClaim = () => {
      claimLost = true;
      if (!controller.signal.aborted) {
        controller.abort(new DOMException("Runtime task claim lost", "AbortError"));
      }
    };
    const renewalTimer = setInterval(
      () => {
        if (renewalPending || claimLost) return;
        renewalPending = true;
        renewalPromise = this.options.repository
          .renewClaim(task.id, claim.token, this.claimTtlMs)
          .then((renewed) => {
            if (!renewed) loseClaim();
          })
          .catch((error: unknown) => {
            reportError(error, "renewal");
            loseClaim();
          })
          .finally(() => {
            renewalPending = false;
          });
      },
      Math.max(100, Math.floor(this.claimTtlMs / 3)),
    );

    let outcome: Awaited<ReturnType<SchedulerOptions["execute"]>>;
    try {
      outcome = await this.options.execute(task, controller.signal);
    } catch (error) {
      reportError(error, "execute");
      outcome = { status: "failed", error };
    } finally {
      clearInterval(renewalTimer);
      await renewalPromise;
      if (this.activeExecutions.get(task.id) === controller) {
        this.activeExecutions.delete(task.id);
      }
    }
    if (outcome.status === "committed") return;
    if (claimLost || (outcome.status === "deferred" && outcome.mode === "claim-lost")) return;
    const finishedAt = this.now();
    if (outcome.status === "deferred") {
      if (outcome.mode === "queued") {
        await this.options.repository.complete(task.id, claim.token, {
          nextRunAt: nextIntervalAt(task, finishedAt),
          enabled: task.schedule.type === "interval",
          lastRunAt: finishedAt,
          failureCount: 0,
          lastStatus: "queued",
          lastError: undefined,
        });
        return;
      }
      await this.options.repository.complete(task.id, claim.token, {
        nextRunAt: finishedAt + Math.max(1_000, outcome.retryAfterMs ?? 5_000),
        lastStatus: "deferred",
      });
      return;
    }
    if (outcome.status === "failed") {
      const failureCount = task.failureCount + 1;
      if (task.schedule.type === "interval" || isUncertain(outcome.error)) {
        await this.options.repository.complete(task.id, claim.token, {
          nextRunAt: nextIntervalAt(task, finishedAt),
          enabled: task.schedule.type === "interval",
          lastRunAt: finishedAt,
          failureCount,
          lastStatus: "failed",
          lastError: errorMessage(outcome.error),
        });
        return;
      }
      if (failureCount <= this.maxRetries) {
        await this.options.repository.complete(task.id, claim.token, {
          nextRunAt: finishedAt + Math.min(60_000, 1_000 * 2 ** (failureCount - 1)),
          failureCount,
          lastStatus: "failed",
          lastError: errorMessage(outcome.error),
          enabled: true,
        });
        return;
      }
      await this.options.repository.complete(task.id, claim.token, {
        nextRunAt: null,
        enabled: false,
        lastRunAt: finishedAt,
        failureCount,
        lastStatus: "failed",
        lastError: errorMessage(outcome.error),
      });
      return;
    }
    if (outcome.status === "skipped") {
      await this.options.repository.complete(task.id, claim.token, {
        nextRunAt: nextIntervalAt(task, finishedAt),
        enabled: task.schedule.type === "interval",
        lastRunAt: finishedAt,
        lastStatus: "skipped",
        lastError: outcome.reason,
      });
      return;
    }
    await this.options.repository.complete(task.id, claim.token, {
      nextRunAt: nextIntervalAt(task, finishedAt),
      enabled: task.schedule.type === "interval",
      lastRunAt: finishedAt,
      failureCount: 0,
      lastStatus: "completed",
      lastError: undefined,
    });
  }
}

export function isAgentRuntimeAction(
  action: RuntimeTaskAction,
): action is Extract<RuntimeTaskAction, { type: "agent" }> {
  return action.type === "agent";
}
