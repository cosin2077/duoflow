import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AppError, isNodeError } from "../shared/errors.js";

export type EvalJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type EvalJobLogLevel = "info" | "warn" | "error" | "case";
export type EvalJobCaseStatus = "passed" | "retry_passed" | "failed" | "blocked" | "skipped";
export type EvalJobVerdict = "baseline" | "ship" | "reject" | "experiment" | "running";

export interface EvalJobLogEntry {
  seq: number;
  ts: number;
  level: EvalJobLogLevel;
  text: string;
  taskId?: string | null;
  status?: EvalJobCaseStatus | null;
}

export interface EvalJobLiveCase {
  taskId: string;
  status: EvalJobCaseStatus;
  durationSec?: number | null;
  turns?: number | null;
  error?: string | null;
  updatedAt: number;
}

export interface EvalJobOptions {
  taskIds?: string[] | undefined;
  model?: string | null | undefined;
  label?: string | null | undefined;
  subset?: string | null | undefined;
  tier?: string | null | undefined;
  mode?: string | null | undefined;
  repeat?: number | null | undefined;
  verdict?: EvalJobVerdict | undefined;
  notes?: string | null | undefined;
}

export interface EvalJobProgress {
  total: number | null;
  completed: number;
  passed: number;
  failed: number;
  blocked: number;
  currentTaskId: string | null;
  phase: string | null;
}

export interface EvalRunnerCapabilities {
  supportsTaskIds?: string[] | undefined;
  supportsModelOverride?: string[] | undefined;
  supportsRepeat?: string[] | undefined;
  platform?: string | null | undefined;
  host?: string | null | undefined;
  version?: string | null | undefined;
}

interface InternalEvalRunner {
  runnerId: string;
  runnerName: string;
  suites: string[];
  capabilities: EvalRunnerCapabilities;
  lastSeenAt: number;
  currentJobId: string | null;
}

export interface PublicEvalRunner {
  runnerId: string;
  runnerName: string;
  suites: string[];
  capabilities: EvalRunnerCapabilities;
  lastSeenAt: number;
  currentJobId: string | null;
  online: boolean;
  busy: boolean;
}

interface InternalEvalJob {
  jobId: string;
  suite: string;
  runnerId: string | null;
  claimedBy: { runnerId: string; runnerName: string } | null;
  claimToken: string | null;
  status: EvalJobStatus;
  cancelRequested: boolean;
  options: EvalJobOptions;
  progress: EvalJobProgress;
  logs: EvalJobLogEntry[];
  liveCases: EvalJobLiveCase[];
  nextLogSeq: number;
  resultRunId: string | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  updatedAt: number;
  finishedAt: number | null;
  lastHeartbeatAt: number | null;
}

export type PublicEvalJob = Omit<InternalEvalJob, "claimToken" | "nextLogSeq"> & {
  summaryOnly?: boolean | undefined;
};

export interface ClaimedEvalJob extends PublicEvalJob {
  claimToken: string;
}

export interface CreateEvalJobInput {
  suite: string;
  runnerId?: string | null | undefined;
  options?: EvalJobOptions | undefined;
}

export interface RunnerRegisterInput {
  runnerId: string;
  runnerName?: string | undefined;
  suites: string[];
  capabilities?: EvalRunnerCapabilities | undefined;
  currentJobId?: string | null | undefined;
}

export interface EvalJobProgressInput {
  phase?: string | null | undefined;
  currentTaskId?: string | null | undefined;
  total?: number | null | undefined;
  completed?: number | undefined;
  passed?: number | undefined;
  failed?: number | undefined;
  blocked?: number | undefined;
  logs?:
    | Array<{
        ts?: number | undefined;
        level?: EvalJobLogLevel | undefined;
        text: string;
        taskId?: string | null | undefined;
        status?: EvalJobCaseStatus | null | undefined;
      }>
    | undefined;
  cases?:
    | Array<{
        taskId: string;
        status: EvalJobCaseStatus;
        durationSec?: number | null | undefined;
        turns?: number | null | undefined;
        error?: string | null | undefined;
      }>
    | undefined;
}

export interface EvalJobCompleteInput {
  status: "completed" | "failed" | "cancelled";
  resultRunId?: string | null | undefined;
  error?: string | null | undefined;
  progress?:
    | {
        total?: number | null | undefined;
        completed?: number | undefined;
        passed?: number | undefined;
        failed?: number | undefined;
        blocked?: number | undefined;
      }
    | undefined;
}

export type EvalJobStreamEvent =
  | { type: "job"; job: PublicEvalJob }
  | { type: "log"; jobId: string; entry: EvalJobLogEntry }
  | { type: "case"; jobId: string; liveCase: EvalJobLiveCase };

export interface EvalJobStoreOptions {
  readonly root: string;
  readonly runnerOnlineTtlMs?: number;
  readonly jobHeartbeatTimeoutMs?: number;
  readonly jobQueueTimeoutMs?: number;
}

export interface EvalJobStore {
  listRunners(): Promise<PublicEvalRunner[]>;
  listJobs(filter?: {
    suite?: string | undefined;
    status?: EvalJobStatus | undefined;
    limit?: number | undefined;
    summaryOnly?: boolean | undefined;
  }): Promise<{ jobs: PublicEvalJob[]; activeCount: number; runners: PublicEvalRunner[] }>;
  getJob(jobId: string): Promise<PublicEvalJob | null>;
  createJob(input: CreateEvalJobInput): Promise<PublicEvalJob>;
  cancelJob(jobId: string): Promise<PublicEvalJob>;
  pull(
    runner: RunnerRegisterInput,
    waitMs: number,
    signal?: AbortSignal,
  ): Promise<{
    job: ClaimedEvalJob | null;
    cancelJobIds: string[];
    runner: PublicEvalRunner;
  }>;
  reportProgress(
    jobId: string,
    claimToken: string,
    payload: EvalJobProgressInput,
  ): Promise<{ job: PublicEvalJob; cancelRequested: boolean }>;
  completeJob(
    jobId: string,
    claimToken: string,
    payload: EvalJobCompleteInput,
  ): Promise<PublicEvalJob>;
  subscribe(listener: (event: EvalJobStreamEvent) => void): () => void;
  shutdown(): Promise<void>;
}

const DEFAULT_RUNNER_ONLINE_TTL_MS = 45_000;
const DEFAULT_JOB_HEARTBEAT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_JOB_QUEUE_TIMEOUT_MS = 30 * 60 * 1000;
const RUNNER_STALE_PRUNE_MS = 24 * 60 * 60 * 1000;
const MAX_JOBS = 100;
const MAX_LOGS_PER_JOB = 500;
const MAX_LOG_TEXT_CHARS = 1000;
const MAX_WAIT_MS = 25_000;
const JOBS_FILENAME = "jobs.json";

function secureEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

function toPublicJob(job: InternalEvalJob): PublicEvalJob {
  const { claimToken: _ct, nextLogSeq: _seq, ...rest } = job;
  return {
    ...rest,
    options: {
      ...rest.options,
      ...(rest.options.taskIds ? { taskIds: [...rest.options.taskIds] } : {}),
    },
    progress: { ...rest.progress },
    logs: rest.logs.map((l) => ({ ...l })),
    liveCases: rest.liveCases.map((c) => ({ ...c })),
    claimedBy: rest.claimedBy ? { ...rest.claimedBy } : null,
  };
}

function toPublicJobSummary(job: InternalEvalJob): PublicEvalJob {
  const { claimToken: _ct, nextLogSeq: _seq, logs: _logs, liveCases: _cases, ...rest } = job;
  return {
    ...rest,
    options: {
      ...rest.options,
      ...(rest.options.taskIds ? { taskIds: [...rest.options.taskIds] } : {}),
    },
    progress: { ...rest.progress },
    logs: [],
    liveCases: [],
    claimedBy: rest.claimedBy ? { ...rest.claimedBy } : null,
    summaryOnly: true,
  };
}

function toPublicRunner(
  runner: InternalEvalRunner,
  now: number,
  onlineTtlMs: number,
): PublicEvalRunner {
  const online = now - runner.lastSeenAt <= onlineTtlMs;
  return {
    runnerId: runner.runnerId,
    runnerName: runner.runnerName,
    suites: [...runner.suites],
    capabilities: { ...runner.capabilities },
    lastSeenAt: runner.lastSeenAt,
    currentJobId: online ? runner.currentJobId : null,
    online,
    busy: online && runner.currentJobId !== null,
  };
}

function isTerminal(status: EvalJobStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function createJobId(): string {
  return `ej_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

interface PullWaiter {
  runnerId: string;
  suites: Set<string>;
  resolve: (job: ClaimedEvalJob | null) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

export function createEvalJobStore(options: EvalJobStoreOptions): EvalJobStore {
  const jobsFile = path.join(options.root, "evals", JOBS_FILENAME);
  const runnerOnlineTtlMs = options.runnerOnlineTtlMs ?? DEFAULT_RUNNER_ONLINE_TTL_MS;
  const jobHeartbeatTimeoutMs = options.jobHeartbeatTimeoutMs ?? DEFAULT_JOB_HEARTBEAT_TIMEOUT_MS;
  const jobQueueTimeoutMs = options.jobQueueTimeoutMs ?? DEFAULT_JOB_QUEUE_TIMEOUT_MS;

  const jobs = new Map<string, InternalEvalJob>();
  const runners = new Map<string, InternalEvalRunner>();
  const waiters = new Set<PullWaiter>();
  const listeners = new Set<(event: EvalJobStreamEvent) => void>();

  let loaded = false;
  let loadPromise: Promise<void> | null = null;
  let persistChain: Promise<void> = Promise.resolve();
  let shuttingDown = false;

  const emit = (event: EvalJobStreamEvent) => {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures
      }
    }
  };

  const persist = (): Promise<void> => {
    const snapshot = [...jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_JOBS);
    const payload = JSON.stringify({ schemaVersion: 1, jobs: snapshot }, null, 2);
    persistChain = persistChain
      .catch(() => undefined)
      .then(async () => {
        await fs.promises.mkdir(path.dirname(jobsFile), { recursive: true });
        const tmp = `${jobsFile}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
        await fs.promises.writeFile(tmp, payload, "utf8");
        await fs.promises.rename(tmp, jobsFile);
      });
    return persistChain;
  };

  const ensureLoaded = async (): Promise<void> => {
    if (loaded) return;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      try {
        const text = await fs.promises.readFile(jobsFile, "utf8");
        const parsed = JSON.parse(text) as { jobs?: InternalEvalJob[] };
        if (Array.isArray(parsed.jobs)) {
          for (const item of parsed.jobs) {
            if (item && typeof item.jobId === "string" && typeof item.suite === "string") {
              jobs.set(item.jobId, {
                ...item,
                logs: Array.isArray(item.logs) ? item.logs.slice(-MAX_LOGS_PER_JOB) : [],
                liveCases: Array.isArray(item.liveCases) ? item.liveCases : [],
                nextLogSeq:
                  typeof item.nextLogSeq === "number"
                    ? item.nextLogSeq
                    : (item.logs?.length ?? 0) + 1,
              });
            }
          }
        }
      } catch (err) {
        if (!isNodeError(err) || err.code !== "ENOENT") {
          // Ignore corrupt/unreadable history file rather than crashing startup
        }
      } finally {
        loaded = true;
      }
    })();
    return loadPromise;
  };

  const pruneAndExpire = (): boolean => {
    const now = Date.now();
    let dirty = false;

    for (const [id, r] of runners) {
      if (now - r.lastSeenAt > RUNNER_STALE_PRUNE_MS) {
        runners.delete(id);
      }
    }

    for (const job of jobs.values()) {
      if (job.status === "queued" && jobQueueTimeoutMs > 0) {
        if (now - job.createdAt > jobQueueTimeoutMs) {
          const mins = Math.max(1, Math.round(jobQueueTimeoutMs / 60_000));
          job.status = "failed";
          job.error = `排队超时（超过 ${mins} 分钟无可用宿主机 Runner 认领）`;
          job.finishedAt = now;
          job.updatedAt = now;
          job.progress.phase = "timeout";
          job.logs.push({
            seq: job.nextLogSeq++,
            ts: now,
            level: "error",
            text: job.error,
          });
          if (job.logs.length > MAX_LOGS_PER_JOB) {
            job.logs.splice(0, job.logs.length - MAX_LOGS_PER_JOB);
          }
          emit({ type: "job", job: toPublicJob(job) });
          dirty = true;
        }
        continue;
      }
      if (job.status === "running") {
        const lastBeat = job.lastHeartbeatAt ?? job.startedAt ?? job.updatedAt;
        if (now - lastBeat > jobHeartbeatTimeoutMs) {
          job.status = "failed";
          job.error = "Runner 心跳超时（超过 5 分钟未上报进度）";
          job.finishedAt = now;
          job.updatedAt = now;
          job.progress.phase = "timeout";
          job.logs.push({
            seq: job.nextLogSeq++,
            ts: now,
            level: "error",
            text: job.error,
          });
          if (job.logs.length > MAX_LOGS_PER_JOB) {
            job.logs.splice(0, job.logs.length - MAX_LOGS_PER_JOB);
          }
          if (job.claimedBy) {
            const runner = runners.get(job.claimedBy.runnerId);
            if (runner && runner.currentJobId === job.jobId) {
              runner.currentJobId = null;
            }
          }
          emit({ type: "job", job: toPublicJob(job) });
          dirty = true;
        }
      }
    }

    if (jobs.size > MAX_JOBS) {
      const sorted = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
      for (const extra of sorted.slice(MAX_JOBS)) {
        if (isTerminal(extra.status)) {
          jobs.delete(extra.jobId);
          dirty = true;
        }
      }
    }

    return dirty;
  };

  const claimJobForRunner = (job: InternalEvalJob, runner: InternalEvalRunner): ClaimedEvalJob => {
    const now = Date.now();
    const claimToken = crypto.randomBytes(24).toString("hex");
    job.status = "running";
    job.claimedBy = { runnerId: runner.runnerId, runnerName: runner.runnerName };
    job.claimToken = claimToken;
    job.startedAt = now;
    job.updatedAt = now;
    job.lastHeartbeatAt = now;
    job.progress.phase = "starting";
    const entry: EvalJobLogEntry = {
      seq: job.nextLogSeq++,
      ts: now,
      level: "info",
      text: `Claimed by runner ${runner.runnerName} (${runner.runnerId})`,
    };
    job.logs.push(entry);
    runner.currentJobId = job.jobId;
    runner.lastSeenAt = now;
    void persist();
    emit({ type: "log", jobId: job.jobId, entry });
    emit({ type: "job", job: toPublicJob(job) });
    return { ...toPublicJob(job), claimToken };
  };

  const findNextClaimableJob = (runner: InternalEvalRunner): InternalEvalJob | null => {
    const suiteSet = new Set(runner.suites);
    const candidates = [...jobs.values()]
      .filter(
        (j) =>
          j.status === "queued" &&
          suiteSet.has(j.suite) &&
          (j.runnerId === null || j.runnerId === runner.runnerId),
      )
      .sort((a, b) => a.createdAt - b.createdAt);
    return candidates[0] ?? null;
  };

  const dispatchQueuedToWaiters = (job: InternalEvalJob): boolean => {
    if (job.status !== "queued") return false;
    for (const waiter of waiters) {
      if (!waiter.suites.has(job.suite)) continue;
      if (job.runnerId !== null && job.runnerId !== waiter.runnerId) continue;
      const runner = runners.get(waiter.runnerId);
      if (!runner || runner.currentJobId !== null) continue;
      waiter.cleanup();
      const claimed = claimJobForRunner(job, runner);
      waiter.resolve(claimed);
      return true;
    }
    return false;
  };

  const upsertRunner = (input: RunnerRegisterInput): InternalEvalRunner => {
    const now = Date.now();
    const existing = runners.get(input.runnerId);
    const normalizedSuites = [...new Set(input.suites.map((s) => s.trim()).filter(Boolean))];
    const runner: InternalEvalRunner = {
      runnerId: input.runnerId,
      runnerName: input.runnerName?.trim() || existing?.runnerName || input.runnerId,
      suites: normalizedSuites,
      capabilities: { ...(existing?.capabilities ?? {}), ...(input.capabilities ?? {}) },
      lastSeenAt: now,
      currentJobId:
        input.currentJobId !== undefined ? input.currentJobId : (existing?.currentJobId ?? null),
    };
    if (runner.currentJobId) {
      const activeJob = jobs.get(runner.currentJobId);
      if (!activeJob || isTerminal(activeJob.status)) {
        runner.currentJobId = null;
      }
    }
    runners.set(runner.runnerId, runner);
    return runner;
  };

  const requireClaimedJob = (jobId: string, claimToken: string): InternalEvalJob => {
    const job = jobs.get(jobId);
    if (!job) {
      throw new AppError(404, "EVAL_JOB_NOT_FOUND", "评测运行任务不存在");
    }
    if (!job.claimToken || !claimToken || !secureEqual(claimToken, job.claimToken)) {
      throw new AppError(403, "EVAL_JOB_CLAIM_INVALID", "评测任务执行凭证无效");
    }
    return job;
  };

  return {
    async listRunners() {
      await ensureLoaded();
      if (pruneAndExpire()) void persist();
      const now = Date.now();
      return [...runners.values()]
        .map((r) => toPublicRunner(r, now, runnerOnlineTtlMs))
        .sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt);
    },

    async listJobs(filter = {}) {
      await ensureLoaded();
      if (pruneAndExpire()) void persist();
      const now = Date.now();
      const all = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
      const activeCount = all.filter((j) => j.status === "queued" || j.status === "running").length;
      const mapper = filter.summaryOnly ? toPublicJobSummary : toPublicJob;
      const filtered = all
        .filter((j) => {
          if (filter.suite && j.suite !== filter.suite) return false;
          if (filter.status && j.status !== filter.status) return false;
          return true;
        })
        .slice(0, Math.min(MAX_JOBS, Math.max(1, filter.limit ?? 50)))
        .map(mapper);
      const runnerList = [...runners.values()]
        .map((r) => toPublicRunner(r, now, runnerOnlineTtlMs))
        .sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt);
      return { jobs: filtered, activeCount, runners: runnerList };
    },

    async getJob(jobId) {
      await ensureLoaded();
      if (pruneAndExpire()) void persist();
      const job = jobs.get(jobId);
      return job ? toPublicJob(job) : null;
    },

    async createJob(input) {
      await ensureLoaded();
      pruneAndExpire();
      const now = Date.now();
      const opts = input.options ?? {};
      const taskIds = Array.isArray(opts.taskIds)
        ? [...new Set(opts.taskIds.map((s) => String(s).trim()).filter(Boolean))]
        : undefined;
      const job: InternalEvalJob = {
        jobId: createJobId(),
        suite: input.suite.trim(),
        runnerId: input.runnerId?.trim() || null,
        claimedBy: null,
        claimToken: null,
        status: "queued",
        cancelRequested: false,
        options: {
          ...(taskIds && taskIds.length > 0 ? { taskIds } : {}),
          ...(opts.model ? { model: opts.model.trim() } : {}),
          ...(opts.label ? { label: opts.label.trim() } : {}),
          ...(opts.subset ? { subset: opts.subset.trim() } : {}),
          ...(opts.tier ? { tier: opts.tier.trim() } : {}),
          ...(opts.mode ? { mode: opts.mode.trim() } : {}),
          ...(opts.repeat ? { repeat: opts.repeat } : {}),
          verdict: opts.verdict ?? "experiment",
          ...(opts.notes ? { notes: opts.notes } : {}),
        },
        progress: {
          total: taskIds && taskIds.length > 0 ? taskIds.length : null,
          completed: 0,
          passed: 0,
          failed: 0,
          blocked: 0,
          currentTaskId: null,
          phase: "queued",
        },
        logs: [
          {
            seq: 1,
            ts: now,
            level: "info",
            text: `Queued eval job for ${input.suite.trim()}${taskIds && taskIds.length > 0 ? ` (${taskIds.length} targeted task(s))` : ""}`,
          },
        ],
        liveCases: [],
        nextLogSeq: 2,
        resultRunId: null,
        error: null,
        createdAt: now,
        startedAt: null,
        updatedAt: now,
        finishedAt: null,
        lastHeartbeatAt: null,
      };

      jobs.set(job.jobId, job);
      await persist();
      emit({ type: "job", job: toPublicJob(job) });

      // Immediately wake any matching long-polling runner
      dispatchQueuedToWaiters(job);
      return toPublicJob(job);
    },

    async cancelJob(jobId) {
      await ensureLoaded();
      const job = jobs.get(jobId);
      if (!job) {
        throw new AppError(404, "EVAL_JOB_NOT_FOUND", "评测运行任务不存在");
      }
      if (isTerminal(job.status)) {
        return toPublicJob(job);
      }
      const now = Date.now();
      job.cancelRequested = true;
      job.updatedAt = now;
      if (job.status === "queued") {
        job.status = "cancelled";
        job.finishedAt = now;
        job.progress.phase = "cancelled";
        const entry: EvalJobLogEntry = {
          seq: job.nextLogSeq++,
          ts: now,
          level: "warn",
          text: "Cancelled before execution started.",
        };
        job.logs.push(entry);
        await persist();
        emit({ type: "log", jobId: job.jobId, entry });
        emit({ type: "job", job: toPublicJob(job) });
        return toPublicJob(job);
      }
      const entry: EvalJobLogEntry = {
        seq: job.nextLogSeq++,
        ts: now,
        level: "warn",
        text: "Cancellation requested — waiting for runner to terminate child process.",
      };
      job.logs.push(entry);
      if (job.logs.length > MAX_LOGS_PER_JOB) {
        job.logs.splice(0, job.logs.length - MAX_LOGS_PER_JOB);
      }
      await persist();
      emit({ type: "log", jobId: job.jobId, entry });
      emit({ type: "job", job: toPublicJob(job) });
      return toPublicJob(job);
    },

    async pull(runnerInput, waitMs, signal) {
      await ensureLoaded();
      if (pruneAndExpire()) void persist();
      const runner = upsertRunner(runnerInput);
      const cancelJobIds = [...jobs.values()]
        .filter(
          (j) =>
            j.status === "running" &&
            j.cancelRequested &&
            j.claimedBy?.runnerId === runner.runnerId,
        )
        .map((j) => j.jobId);

      // If runner is already executing a job, don't claim another
      if (runner.currentJobId !== null) {
        return {
          job: null,
          cancelJobIds,
          runner: toPublicRunner(runner, Date.now(), runnerOnlineTtlMs),
        };
      }

      const immediate = findNextClaimableJob(runner);
      if (immediate) {
        const claimed = claimJobForRunner(immediate, runner);
        return {
          job: claimed,
          cancelJobIds,
          runner: toPublicRunner(runner, Date.now(), runnerOnlineTtlMs),
        };
      }

      const clampedWait = Math.min(MAX_WAIT_MS, Math.max(0, Math.floor(waitMs || 0)));
      if (clampedWait === 0 || shuttingDown || signal?.aborted) {
        return {
          job: null,
          cancelJobIds,
          runner: toPublicRunner(runner, Date.now(), runnerOnlineTtlMs),
        };
      }

      const claimed = await new Promise<ClaimedEvalJob | null>((resolve) => {
        let settled = false;
        const onAbort = () => {
          cleanup();
          finish(null);
        };
        const finish = (job: ClaimedEvalJob | null) => {
          if (settled) return;
          settled = true;
          resolve(job);
        };
        const cleanup = () => {
          clearTimeout(timer);
          waiters.delete(waiter);
          signal?.removeEventListener("abort", onAbort);
        };
        const timer = setTimeout(() => {
          cleanup();
          finish(null);
        }, clampedWait);
        timer.unref();
        const waiter: PullWaiter = {
          runnerId: runner.runnerId,
          suites: new Set(runner.suites),
          resolve: finish,
          timer,
          cleanup,
        };
        waiters.add(waiter);
        signal?.addEventListener("abort", onAbort, { once: true });
      });

      runner.lastSeenAt = Date.now();
      return {
        job: claimed,
        cancelJobIds,
        runner: toPublicRunner(runner, Date.now(), runnerOnlineTtlMs),
      };
    },

    async reportProgress(jobId, claimToken, payload) {
      await ensureLoaded();
      const job = requireClaimedJob(jobId, claimToken);
      const now = Date.now();
      job.lastHeartbeatAt = now;
      job.updatedAt = now;

      if (job.claimedBy) {
        const runner = runners.get(job.claimedBy.runnerId);
        if (runner) runner.lastSeenAt = now;
      }

      if (payload.phase !== undefined) job.progress.phase = payload.phase;
      if (payload.currentTaskId !== undefined) job.progress.currentTaskId = payload.currentTaskId;
      if (payload.total !== undefined) job.progress.total = payload.total;
      if (payload.completed !== undefined) job.progress.completed = payload.completed;
      if (payload.passed !== undefined) job.progress.passed = payload.passed;
      if (payload.failed !== undefined) job.progress.failed = payload.failed;
      if (payload.blocked !== undefined) job.progress.blocked = payload.blocked;

      const addedLogs: EvalJobLogEntry[] = [];
      if (Array.isArray(payload.logs)) {
        for (const item of payload.logs) {
          const text = String(item.text || "").slice(0, MAX_LOG_TEXT_CHARS);
          if (!text) continue;
          const entry: EvalJobLogEntry = {
            seq: job.nextLogSeq++,
            ts: item.ts ?? now,
            level: item.level ?? "info",
            text,
            ...(item.taskId !== undefined ? { taskId: item.taskId } : {}),
            ...(item.status !== undefined ? { status: item.status } : {}),
          };
          job.logs.push(entry);
          addedLogs.push(entry);
        }
        if (job.logs.length > MAX_LOGS_PER_JOB) {
          job.logs.splice(0, job.logs.length - MAX_LOGS_PER_JOB);
        }
      }

      const addedCases: EvalJobLiveCase[] = [];
      if (Array.isArray(payload.cases)) {
        for (const c of payload.cases) {
          const tid = String(c.taskId || "").trim();
          if (!tid) continue;
          const liveCase: EvalJobLiveCase = {
            taskId: tid,
            status: c.status,
            ...(c.durationSec !== undefined ? { durationSec: c.durationSec } : {}),
            ...(c.turns !== undefined ? { turns: c.turns } : {}),
            ...(c.error !== undefined ? { error: c.error } : {}),
            updatedAt: now,
          };
          const idx = job.liveCases.findIndex((existing) => existing.taskId === tid);
          if (idx >= 0) job.liveCases[idx] = liveCase;
          else job.liveCases.push(liveCase);
          addedCases.push(liveCase);
        }
        // Derive counters from liveCases if caller didn't explicitly send completed
        if (payload.completed === undefined && job.liveCases.length > 0) {
          job.progress.completed = job.liveCases.length;
          job.progress.passed = job.liveCases.filter(
            (c) => c.status === "passed" || c.status === "retry_passed",
          ).length;
          job.progress.blocked = job.liveCases.filter((c) => c.status === "blocked").length;
          job.progress.failed = job.liveCases.filter((c) => c.status === "failed").length;
        }
      }

      void persist();
      for (const entry of addedLogs) emit({ type: "log", jobId: job.jobId, entry });
      for (const liveCase of addedCases) emit({ type: "case", jobId: job.jobId, liveCase });
      emit({ type: "job", job: toPublicJob(job) });
      return { job: toPublicJob(job), cancelRequested: job.cancelRequested };
    },

    async completeJob(jobId, claimToken, payload) {
      await ensureLoaded();
      const job = requireClaimedJob(jobId, claimToken);
      const now = Date.now();
      job.status = payload.status;
      job.resultRunId = payload.resultRunId ?? job.resultRunId;
      job.error = payload.error ?? null;
      job.finishedAt = now;
      job.updatedAt = now;
      job.lastHeartbeatAt = now;
      job.progress.currentTaskId = null;
      job.progress.phase = payload.status;
      if (payload.progress) {
        if (payload.progress.total !== undefined) job.progress.total = payload.progress.total;
        if (payload.progress.completed !== undefined)
          job.progress.completed = payload.progress.completed;
        if (payload.progress.passed !== undefined) job.progress.passed = payload.progress.passed;
        if (payload.progress.failed !== undefined) job.progress.failed = payload.progress.failed;
        if (payload.progress.blocked !== undefined) job.progress.blocked = payload.progress.blocked;
      }
      const summaryLine =
        payload.status === "completed"
          ? `Job completed${job.resultRunId ? ` → run ${job.resultRunId}` : ""}.`
          : payload.status === "cancelled"
            ? "Job cancelled."
            : `Job failed: ${job.error || "unknown error"}`;
      const entry: EvalJobLogEntry = {
        seq: job.nextLogSeq++,
        ts: now,
        level:
          payload.status === "failed" ? "error" : payload.status === "cancelled" ? "warn" : "info",
        text: summaryLine,
      };
      job.logs.push(entry);
      if (job.logs.length > MAX_LOGS_PER_JOB) {
        job.logs.splice(0, job.logs.length - MAX_LOGS_PER_JOB);
      }
      if (job.claimedBy) {
        const runner = runners.get(job.claimedBy.runnerId);
        if (runner) {
          runner.lastSeenAt = now;
          if (runner.currentJobId === job.jobId) runner.currentJobId = null;
        }
      }
      await persist();
      emit({ type: "log", jobId: job.jobId, entry });
      emit({ type: "job", job: toPublicJob(job) });
      return toPublicJob(job);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async shutdown() {
      shuttingDown = true;
      for (const waiter of [...waiters]) {
        waiter.cleanup();
        waiter.resolve(null);
      }
      await persistChain.catch(() => undefined);
    },
  };
}
