import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError, isNodeError } from "../../shared/errors.js";
import type { RouteContext } from "../route-context.js";

export const MAX_EVAL_RUN_BODY_BYTES = 16 * 1024 * 1024;
export const MAX_EVAL_RUNS = 500;
const EVALS_DIRNAME = "evals";
const EVALS_RUNS_DIRNAME = "runs";
const EVALS_INDEX_FILENAME = "index.json";
const EVAL_RUN_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const EVAL_JOB_ID_REGEX = /^ej_[a-zA-Z0-9_-]{4,64}$/;
const EVAL_RUNNER_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;

export const EvalJobStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
const EvalJobLogLevelSchema = z.enum(["info", "warn", "error", "case"]);

const JobIdParamsSchema = z.object({
  jobId: z.string().regex(EVAL_JOB_ID_REGEX),
});

const RunnerPullBodySchema = z
  .object({
    runnerId: z.string().trim().regex(EVAL_RUNNER_ID_REGEX),
    runnerName: z.string().trim().min(1).max(120).optional(),
    suites: z.array(z.string().trim().min(1).max(100)).min(1).max(64),
    capabilities: z
      .object({
        supportsTaskIds: z.array(z.string().trim().min(1).max(100)).max(64).optional(),
        supportsModelOverride: z.array(z.string().trim().min(1).max(100)).max(64).optional(),
        supportsRepeat: z.array(z.string().trim().min(1).max(100)).max(64).optional(),
        platform: z.string().trim().max(80).nullable().optional(),
        host: z.string().trim().max(120).nullable().optional(),
        version: z.string().trim().max(40).nullable().optional(),
      })
      .optional(),
    currentJobId: z.string().regex(EVAL_JOB_ID_REGEX).nullable().optional(),
    waitMs: z.number().int().min(0).max(25_000).optional(),
  })
  .strict();

const CreateEvalJobBodySchema = z
  .object({
    suite: z.string().trim().min(1).max(100),
    runnerId: z.string().trim().regex(EVAL_RUNNER_ID_REGEX).nullable().optional(),
    options: z
      .object({
        taskIds: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
        model: z.string().trim().max(200).nullable().optional(),
        label: z.string().trim().max(200).nullable().optional(),
        subset: z.string().trim().max(100).nullable().optional(),
        tier: z.string().trim().max(60).nullable().optional(),
        mode: z.string().trim().max(60).nullable().optional(),
        repeat: z.number().int().min(1).max(20).nullable().optional(),
        verdict: z.enum(["baseline", "ship", "reject", "experiment", "running"]).optional(),
        notes: z.string().max(4000).nullable().optional(),
      })
      .optional(),
  })
  .strict();

const ListEvalJobsQuerySchema = z.object({
  suite: z.string().trim().min(1).max(100).optional(),
  status: EvalJobStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  summaryOnly: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .transform((v) => v === true || v === "true" || v === "1")
    .optional(),
});

const EvalJobProgressBodySchema = z
  .object({
    claimToken: z.string().min(8).max(200),
    phase: z.string().trim().max(80).nullable().optional(),
    currentTaskId: z.string().trim().max(200).nullable().optional(),
    total: z.number().int().nonnegative().nullable().optional(),
    completed: z.number().int().nonnegative().optional(),
    passed: z.number().int().nonnegative().optional(),
    failed: z.number().int().nonnegative().optional(),
    blocked: z.number().int().nonnegative().optional(),
    logs: z
      .array(
        z.object({
          ts: z.number().finite().positive().optional(),
          level: EvalJobLogLevelSchema.optional(),
          text: z.string().max(1200),
          taskId: z.string().max(200).nullable().optional(),
          status: z
            .enum(["passed", "retry_passed", "failed", "blocked", "skipped"])
            .nullable()
            .optional(),
        }),
      )
      .max(100)
      .optional(),
    cases: z
      .array(
        z.object({
          taskId: z.string().trim().min(1).max(200),
          status: z.enum(["passed", "retry_passed", "failed", "blocked", "skipped"]),
          durationSec: z.number().finite().nonnegative().nullable().optional(),
          turns: z.number().finite().nonnegative().nullable().optional(),
          error: z.string().max(1000).nullable().optional(),
        }),
      )
      .max(100)
      .optional(),
  })
  .strict();

const EvalJobCompleteBodySchema = z
  .object({
    claimToken: z.string().min(8).max(200),
    status: z.enum(["completed", "failed", "cancelled"]),
    resultRunId: z.string().regex(EVAL_RUN_ID_REGEX).nullable().optional(),
    error: z.string().max(2000).nullable().optional(),
    progress: z
      .object({
        total: z.number().int().nonnegative().nullable().optional(),
        completed: z.number().int().nonnegative().optional(),
        passed: z.number().int().nonnegative().optional(),
        failed: z.number().int().nonnegative().optional(),
        blocked: z.number().int().nonnegative().optional(),
      })
      .optional(),
  })
  .strict();

export const EvalVerdictSchema = z.enum(["baseline", "ship", "reject", "experiment", "running"]);
export type EvalVerdict = z.infer<typeof EvalVerdictSchema>;

export const EvalCaseStatusSchema = z.enum([
  "passed",
  "retry_passed",
  "failed",
  "blocked",
  "skipped",
]);
export type EvalCaseStatus = z.infer<typeof EvalCaseStatusSchema>;

const EvalCaseInputSchema = z
  .object({
    taskId: z.union([z.string().min(1).max(200), z.number().finite()]),
    status: EvalCaseStatusSchema.optional(),
    passed: z.boolean().optional(),
    passAt1: z.boolean().nullable().optional(),
    retryPassed: z.boolean().nullable().optional(),
    blocked: z.boolean().optional(),
    evalScore: z.number().finite().nullable().optional(),
    site: z.string().max(120).nullable().optional(),
    sites: z.array(z.string().max(120)).max(16).optional(),
    taskType: z.string().max(80).nullable().optional(),
    level: z.string().max(80).nullable().optional(),
    phase: z.string().max(80).nullable().optional(),
    category: z.string().max(120).nullable().optional(),
    durationSec: z.number().finite().nonnegative().nullable().optional(),
    elapsedMs: z.number().finite().nonnegative().nullable().optional(),
    retryDurationSec: z.number().finite().nonnegative().nullable().optional(),
    turns: z.number().finite().nonnegative().nullable().optional(),
    llmTurns: z.number().finite().nonnegative().nullable().optional(),
    retryTurns: z.number().finite().nonnegative().nullable().optional(),
    toolCalls: z.number().finite().nonnegative().nullable().optional(),
    totalTokens: z.number().finite().nonnegative().nullable().optional(),
    stopReason: z.string().max(120).nullable().optional(),
    failureBucket: z.string().max(120).nullable().optional(),
    judgeVerdict: z.string().max(500).nullable().optional(),
    error: z.string().max(1000).nullable().optional(),
    trajectoryId: z.string().max(180).nullable().optional(),
    metrics: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const EvalDimensionStatSchema = z.object({
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  blocked: z.number().int().nonnegative().optional(),
  passRate: z.number().finite().min(0).max(1),
  reachablePassRate: z.number().finite().min(0).max(1).nullable().optional(),
});

const ExternalBaselineSchema = z.object({
  name: z.string().trim().min(1).max(120),
  passRate: z.number().finite().min(0).max(1),
  metric: z.string().trim().max(60).optional(),
  note: z.string().trim().max(300).optional(),
});

const EvalRunSummaryInputSchema = z
  .object({
    total: z.number().int().nonnegative().optional(),
    passed: z.number().int().nonnegative().optional(),
    failed: z.number().int().nonnegative().optional(),
    blocked: z.number().int().nonnegative().optional(),
    reachable: z.number().int().nonnegative().optional(),
    passRate: z.number().finite().min(0).max(1).optional(),
    reachablePassRate: z.number().finite().min(0).max(1).nullable().optional(),
    passAt1Passed: z.number().int().nonnegative().nullable().optional(),
    passAt1Rate: z.number().finite().min(0).max(1).nullable().optional(),
    passAt1ReachableRate: z.number().finite().min(0).max(1).nullable().optional(),
    retryFlippedCount: z.number().int().nonnegative().optional(),
    avgDurationSec: z.number().finite().nonnegative().nullable().optional(),
    medianDurationSec: z.number().finite().nonnegative().nullable().optional(),
    p95DurationSec: z.number().finite().nonnegative().nullable().optional(),
    avgTurns: z.number().finite().nonnegative().nullable().optional(),
    avgToolCalls: z.number().finite().nonnegative().nullable().optional(),
    avgTokens: z.number().finite().nonnegative().nullable().optional(),
    avgCacheHitRatio: z.number().finite().min(0).max(1).nullable().optional(),
  })
  .passthrough();

export const UploadEvalRunBodySchema = z.object({
  schemaVersion: z.number().int().positive().optional(),
  runId: z.string().trim().regex(EVAL_RUN_ID_REGEX).optional(),
  suite: z.string().trim().min(1).max(100),
  subset: z.string().trim().max(100).nullable().optional(),
  label: z.string().trim().max(200).nullable().optional(),
  extensionVersion: z.string().trim().max(40).nullable().optional(),
  gitSha: z.string().trim().max(64).nullable().optional(),
  model: z.string().trim().max(200).nullable().optional(),
  judgeModel: z.string().trim().max(200).nullable().optional(),
  verdict: EvalVerdictSchema.optional(),
  source: z.string().trim().max(64).nullable().optional(),
  createdAt: z.union([z.number().finite().positive(), z.string().trim().min(1).max(64)]).optional(),
  notes: z.string().max(4000).nullable().optional(),
  summary: EvalRunSummaryInputSchema.optional(),
  dimensions: z.record(z.string(), z.record(z.string(), EvalDimensionStatSchema)).optional(),
  failureBuckets: z.record(z.string(), z.number().int().nonnegative()).optional(),
  externalBaselines: z.array(ExternalBaselineSchema).max(32).optional(),
  cases: z.array(EvalCaseInputSchema).max(2000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const ListEvalRunsQuerySchema = z.object({
  suite: z.string().trim().min(1).max(100).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  extensionVersion: z.string().trim().min(1).max(40).optional(),
  verdict: EvalVerdictSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const RunIdParamsSchema = z.object({
  runId: z.string().regex(EVAL_RUN_ID_REGEX),
});

const CompareEvalRunsQuerySchema = z.object({
  base: z.string().regex(EVAL_RUN_ID_REGEX),
  head: z.string().regex(EVAL_RUN_ID_REGEX),
});

const MatrixQuerySchema = z.object({
  suite: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(24).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  verdict: EvalVerdictSchema.optional(),
});

const PatchEvalRunBodySchema = z
  .object({
    verdict: EvalVerdictSchema.optional(),
    label: z.string().trim().max(200).nullable().optional(),
    notes: z.string().max(4000).nullable().optional(),
  })
  .strict();

export interface EvalCaseResult {
  taskId: string;
  status: EvalCaseStatus;
  passed: boolean;
  passAt1: boolean | null;
  retryPassed: boolean | null;
  blocked: boolean;
  evalScore: number | null;
  site: string | null;
  sites: string[];
  taskType: string | null;
  level: string | null;
  phase: string | null;
  category: string | null;
  durationSec: number | null;
  retryDurationSec: number | null;
  turns: number | null;
  retryTurns: number | null;
  toolCalls: number | null;
  totalTokens: number | null;
  stopReason: string | null;
  failureBucket: string | null;
  judgeVerdict: string | null;
  error: string | null;
  trajectoryId: string | null;
  metrics?: Record<string, unknown>;
}

export interface EvalDimensionStat {
  total: number;
  passed: number;
  blocked?: number | undefined;
  passRate: number;
  reachablePassRate?: number | null | undefined;
}

export interface ExternalBaseline {
  name: string;
  passRate: number;
  metric?: string | undefined;
  note?: string | undefined;
}

export interface EvalRunSummary {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  reachable: number;
  passRate: number;
  reachablePassRate: number | null;
  passAt1Passed: number | null;
  passAt1Rate: number | null;
  passAt1ReachableRate: number | null;
  retryFlippedCount: number;
  avgDurationSec: number | null;
  medianDurationSec: number | null;
  p95DurationSec: number | null;
  avgTurns: number | null;
  avgToolCalls: number | null;
  avgTokens: number | null;
  avgCacheHitRatio: number | null;
}

export interface EvalRunIndexItem {
  schemaVersion: 1;
  runId: string;
  suite: string;
  subset: string | null;
  label: string | null;
  extensionVersion: string | null;
  gitSha: string | null;
  model: string | null;
  judgeModel: string | null;
  verdict: EvalVerdict;
  source: string | null;
  createdAt: number;
  uploadedAt: number;
  updatedAt: number;
  notes: string | null;
  summary: EvalRunSummary;
  dimensions: Record<string, Record<string, EvalDimensionStat>>;
  failureBuckets: Record<string, number>;
  externalBaselines: ExternalBaseline[];
  caseCount: number;
  hasCases: boolean;
}

export interface EvalRunRecord extends EvalRunIndexItem {
  cases: EvalCaseResult[];
  metadata?: Record<string, unknown>;
}

export interface EvalsOverviewSummary {
  totalRuns: number;
  suiteCount: number;
  latestUploadedAt: number | null;
  latestBySuite: Array<{
    suite: string;
    runId: string;
    label: string | null;
    extensionVersion: string | null;
    model: string | null;
    verdict: EvalVerdict;
    passRate: number;
    reachablePassRate: number | null;
    passAt1Rate: number | null;
    total: number;
    passed: number;
    blocked: number;
    createdAt: number;
  }>;
}

function evalsBaseDir(tenantBase: string): string {
  return path.join(tenantBase, EVALS_DIRNAME);
}

function evalsIndexPath(tenantBase: string): string {
  return path.join(evalsBaseDir(tenantBase), EVALS_INDEX_FILENAME);
}

function evalsRunPath(tenantBase: string, runId: string): string {
  if (!EVAL_RUN_ID_REGEX.test(runId)) {
    throw new AppError(400, "INVALID_EVAL_RUN_ID", "无效的评测运行 ID");
  }
  return path.join(evalsBaseDir(tenantBase), EVALS_RUNS_DIRNAME, `${runId}.json`);
}

async function writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  await fs.promises.writeFile(tmpPath, JSON.stringify(payload, null, 2), "utf8");
  await fs.promises.rename(tmpPath, filePath);
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.promises.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (err) {
    if (isNodeError(err) && err.code === "ENOENT") return null;
    return null;
  }
}

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round2(sorted[idx] ?? 0);
}

function parseTimestampMs(raw: number | string | undefined, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 10_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      return num < 10_000_000_000 ? Math.round(num * 1000) : Math.round(num);
    }
  }
  return fallback;
}

function normalizeCase(raw: z.infer<typeof EvalCaseInputSchema>): EvalCaseResult {
  const taskId = String(raw.taskId).trim();
  const blocked = Boolean(raw.blocked);
  const passed = raw.passed ?? (raw.status === "passed" || raw.status === "retry_passed");
  const retryPassed =
    raw.retryPassed !== undefined ? raw.retryPassed : raw.status === "retry_passed" ? true : null;
  const passAt1 =
    raw.passAt1 !== undefined
      ? raw.passAt1
      : raw.status === "retry_passed"
        ? false
        : raw.status === "passed"
          ? true
          : null;

  let status: EvalCaseStatus;
  if (raw.status) {
    status = raw.status;
  } else if (blocked) {
    status = "blocked";
  } else if (passed) {
    status = passAt1 === false || retryPassed === true ? "retry_passed" : "passed";
  } else {
    status = "failed";
  }

  const sites = Array.isArray(raw.sites)
    ? raw.sites.map((s) => s.trim()).filter(Boolean)
    : raw.site
      ? [raw.site.trim()].filter(Boolean)
      : [];
  const site = raw.site?.trim() || sites[0] || null;
  const durationSec =
    raw.durationSec !== undefined && raw.durationSec !== null
      ? round2(raw.durationSec)
      : raw.elapsedMs !== undefined && raw.elapsedMs !== null
        ? round2(raw.elapsedMs / 1000)
        : null;
  const turns =
    raw.turns !== undefined && raw.turns !== null
      ? raw.turns
      : raw.llmTurns !== undefined && raw.llmTurns !== null
        ? raw.llmTurns
        : null;

  return {
    taskId,
    status,
    passed: status === "passed" || status === "retry_passed",
    passAt1,
    retryPassed,
    blocked: status === "blocked" || blocked,
    evalScore: raw.evalScore ?? null,
    site,
    sites,
    taskType: raw.taskType?.trim() || null,
    level: raw.level?.trim() || null,
    phase: raw.phase?.trim() || null,
    category: raw.category?.trim() || null,
    durationSec,
    retryDurationSec:
      raw.retryDurationSec !== undefined && raw.retryDurationSec !== null
        ? round2(raw.retryDurationSec)
        : null,
    turns,
    retryTurns: raw.retryTurns ?? null,
    toolCalls: raw.toolCalls ?? null,
    totalTokens: raw.totalTokens ?? null,
    stopReason: raw.stopReason?.trim() || null,
    failureBucket: raw.failureBucket?.trim() || null,
    judgeVerdict: raw.judgeVerdict?.trim() || null,
    error: raw.error?.trim() || null,
    trajectoryId: raw.trajectoryId?.trim() || null,
    ...(raw.metrics ? { metrics: raw.metrics } : {}),
  };
}

function buildSummary(
  inputSummary: z.infer<typeof EvalRunSummaryInputSchema> | undefined,
  cases: EvalCaseResult[],
): EvalRunSummary {
  const hasCases = cases.length > 0;
  const total = inputSummary?.total ?? (hasCases ? cases.length : 0);
  const blocked = inputSummary?.blocked ?? (hasCases ? cases.filter((c) => c.blocked).length : 0);
  const passed = inputSummary?.passed ?? (hasCases ? cases.filter((c) => c.passed).length : 0);
  const failed =
    inputSummary?.failed ??
    (hasCases
      ? cases.filter((c) => !c.passed && !c.blocked && c.status !== "skipped").length
      : Math.max(0, total - passed - blocked));
  const reachable = inputSummary?.reachable ?? Math.max(0, total - blocked);
  const passRate =
    inputSummary?.passRate !== undefined
      ? round4(inputSummary.passRate)
      : total > 0
        ? round4(passed / total)
        : 0;
  const reachablePassRate =
    inputSummary?.reachablePassRate !== undefined
      ? inputSummary.reachablePassRate === null
        ? null
        : round4(inputSummary.reachablePassRate)
      : reachable > 0
        ? round4(passed / reachable)
        : null;

  const hasPassAt1 = cases.some((c) => c.passAt1 !== null);
  const derivedPassAt1Passed = hasPassAt1 ? cases.filter((c) => c.passAt1 === true).length : null;
  const passAt1Passed =
    inputSummary?.passAt1Passed !== undefined ? inputSummary.passAt1Passed : derivedPassAt1Passed;
  const passAt1Rate =
    inputSummary?.passAt1Rate !== undefined
      ? inputSummary.passAt1Rate === null
        ? null
        : round4(inputSummary.passAt1Rate)
      : passAt1Passed !== null && total > 0
        ? round4(passAt1Passed / total)
        : null;
  const passAt1ReachableRate =
    inputSummary?.passAt1ReachableRate !== undefined
      ? inputSummary.passAt1ReachableRate === null
        ? null
        : round4(inputSummary.passAt1ReachableRate)
      : passAt1Passed !== null && reachable > 0
        ? round4(passAt1Passed / reachable)
        : null;

  const retryFlippedCount =
    inputSummary?.retryFlippedCount ??
    cases.filter((c) => c.status === "retry_passed" || (c.passed && c.passAt1 === false)).length;

  const durations = cases
    .map((c) => c.durationSec)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const turnsArr = cases
    .map((c) => c.turns)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const toolCallsArr = cases
    .map((c) => c.toolCalls)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const tokensArr = cases
    .map((c) => c.totalTokens)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

  const avg = (arr: number[]): number | null =>
    arr.length > 0 ? round2(arr.reduce((s, n) => s + n, 0) / arr.length) : null;

  return {
    total,
    passed,
    failed,
    blocked,
    reachable,
    passRate,
    reachablePassRate,
    passAt1Passed,
    passAt1Rate,
    passAt1ReachableRate,
    retryFlippedCount,
    avgDurationSec:
      inputSummary?.avgDurationSec !== undefined ? inputSummary.avgDurationSec : avg(durations),
    medianDurationSec:
      inputSummary?.medianDurationSec !== undefined
        ? inputSummary.medianDurationSec
        : percentile(durations, 50),
    p95DurationSec:
      inputSummary?.p95DurationSec !== undefined
        ? inputSummary.p95DurationSec
        : percentile(durations, 95),
    avgTurns: inputSummary?.avgTurns !== undefined ? inputSummary.avgTurns : avg(turnsArr),
    avgToolCalls:
      inputSummary?.avgToolCalls !== undefined ? inputSummary.avgToolCalls : avg(toolCallsArr),
    avgTokens:
      inputSummary?.avgTokens !== undefined
        ? inputSummary.avgTokens
        : tokensArr.length > 0
          ? Math.round(tokensArr.reduce((s, n) => s + n, 0) / tokensArr.length)
          : null,
    avgCacheHitRatio:
      inputSummary?.avgCacheHitRatio !== undefined ? inputSummary.avgCacheHitRatio : null,
  };
}

function deriveDimensionsFromCases(
  cases: EvalCaseResult[],
): Record<string, Record<string, EvalDimensionStat>> {
  const dims: Record<
    string,
    Record<string, { total: number; passed: number; blocked: number }>
  > = {};
  const bump = (dimName: string, key: string | null, c: EvalCaseResult) => {
    if (!key) return;
    dims[dimName] ??= {};
    dims[dimName][key] ??= { total: 0, passed: 0, blocked: 0 };
    dims[dimName][key].total += 1;
    if (c.passed) dims[dimName][key].passed += 1;
    if (c.blocked) dims[dimName][key].blocked += 1;
  };
  for (const c of cases) {
    if (c.sites.length > 0) {
      for (const s of c.sites) bump("bySite", s, c);
    } else if (c.site) {
      bump("bySite", c.site, c);
    }
    bump("byType", c.taskType, c);
    bump("byLevel", c.level, c);
    bump("byPhase", c.phase, c);
  }
  const result: Record<string, Record<string, EvalDimensionStat>> = {};
  for (const [dimName, entries] of Object.entries(dims)) {
    const out: Record<string, EvalDimensionStat> = {};
    for (const [key, stat] of Object.entries(entries)) {
      const reachable = Math.max(0, stat.total - stat.blocked);
      out[key] = {
        total: stat.total,
        passed: stat.passed,
        ...(stat.blocked > 0 ? { blocked: stat.blocked } : {}),
        passRate: stat.total > 0 ? round4(stat.passed / stat.total) : 0,
        ...(stat.blocked > 0
          ? { reachablePassRate: reachable > 0 ? round4(stat.passed / reachable) : null }
          : {}),
      };
    }
    if (Object.keys(out).length > 0) result[dimName] = out;
  }
  return result;
}

function deriveFailureBuckets(
  inputBuckets: Record<string, number> | undefined,
  cases: EvalCaseResult[],
): Record<string, number> {
  if (inputBuckets && Object.keys(inputBuckets).length > 0) {
    return { ...inputBuckets };
  }
  const counts: Record<string, number> = {};
  for (const c of cases) {
    if (c.passed) continue;
    const bucket =
      c.failureBucket || (c.blocked ? "env_blocked" : c.stopReason || "unclassified_failure");
    counts[bucket] = (counts[bucket] ?? 0) + 1;
  }
  return counts;
}

function toIndexItem(record: EvalRunRecord): EvalRunIndexItem {
  const { cases: _cases, metadata: _metadata, ...rest } = record;
  return rest;
}

export async function loadEvalIndex(tenantBase: string): Promise<EvalRunIndexItem[]> {
  const raw = await readJsonFile<unknown>(evalsIndexPath(tenantBase));
  if (!Array.isArray(raw)) return [];
  return (raw as EvalRunIndexItem[])
    .filter((item) => item && typeof item === "object" && typeof item.runId === "string")
    .sort((a, b) => b.createdAt - a.createdAt || b.uploadedAt - a.uploadedAt);
}

async function saveEvalIndex(tenantBase: string, items: EvalRunIndexItem[]): Promise<void> {
  const sorted = [...items]
    .sort((a, b) => b.createdAt - a.createdAt || b.uploadedAt - a.uploadedAt)
    .slice(0, MAX_EVAL_RUNS);
  await writeJsonAtomic(evalsIndexPath(tenantBase), sorted);
}

export async function loadEvalRun(
  tenantBase: string,
  runId: string,
): Promise<EvalRunRecord | null> {
  return readJsonFile<EvalRunRecord>(evalsRunPath(tenantBase, runId));
}

export async function summarizeEvalsForOverview(tenantBase: string): Promise<EvalsOverviewSummary> {
  const items = await loadEvalIndex(tenantBase);
  const bySuite = new Map<string, EvalRunIndexItem>();
  let latestUploadedAt: number | null = null;
  for (const item of items) {
    if (latestUploadedAt === null || item.uploadedAt > latestUploadedAt) {
      latestUploadedAt = item.uploadedAt;
    }
    if (!bySuite.has(item.suite)) {
      bySuite.set(item.suite, item);
    }
  }
  const latestBySuite = [...bySuite.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((r) => ({
      suite: r.suite,
      runId: r.runId,
      label: r.label,
      extensionVersion: r.extensionVersion,
      model: r.model,
      verdict: r.verdict,
      passRate: r.summary.passRate,
      reachablePassRate: r.summary.reachablePassRate,
      passAt1Rate: r.summary.passAt1Rate,
      total: r.summary.total,
      passed: r.summary.passed,
      blocked: r.summary.blocked,
      createdAt: r.createdAt,
    }));
  return {
    totalRuns: items.length,
    suiteCount: bySuite.size,
    latestUploadedAt,
    latestBySuite,
  };
}

function buildSuiteOverviews(items: EvalRunIndexItem[]) {
  const map = new Map<string, EvalRunIndexItem[]>();
  for (const item of items) {
    const list = map.get(item.suite) ?? [];
    list.push(item);
    map.set(item.suite, list);
  }
  return [...map.entries()]
    .map(([suite, runs]) => {
      const sortedDesc = [...runs].sort(
        (a, b) => b.createdAt - a.createdAt || b.uploadedAt - a.uploadedAt,
      );
      const sortedAsc = [...sortedDesc].reverse();
      const latest = sortedDesc[0] ?? null;
      let bestPassRate = 0;
      let bestReachablePassRate: number | null = null;
      for (const r of runs) {
        if (r.summary.passRate > bestPassRate) bestPassRate = r.summary.passRate;
        if (
          r.summary.reachablePassRate !== null &&
          (bestReachablePassRate === null || r.summary.reachablePassRate > bestReachablePassRate)
        ) {
          bestReachablePassRate = r.summary.reachablePassRate;
        }
      }
      return {
        suite,
        runCount: runs.length,
        latestRun: latest,
        bestPassRate: round4(bestPassRate),
        bestReachablePassRate:
          bestReachablePassRate === null ? null : round4(bestReachablePassRate),
        externalBaselines: latest?.externalBaselines ?? [],
        trend: sortedAsc.map((r) => ({
          runId: r.runId,
          label: r.label,
          extensionVersion: r.extensionVersion,
          gitSha: r.gitSha,
          model: r.model,
          verdict: r.verdict,
          createdAt: r.createdAt,
          passRate: r.summary.passRate,
          reachablePassRate: r.summary.reachablePassRate,
          passAt1Rate: r.summary.passAt1Rate,
          passAt1ReachableRate: r.summary.passAt1ReachableRate,
          avgDurationSec: r.summary.avgDurationSec,
          avgCacheHitRatio: r.summary.avgCacheHitRatio,
          total: r.summary.total,
          passed: r.summary.passed,
          blocked: r.summary.blocked,
          retryFlippedCount: r.summary.retryFlippedCount,
        })),
      };
    })
    .sort((a, b) => (b.latestRun?.createdAt ?? 0) - (a.latestRun?.createdAt ?? 0));
}

function deltaOrNull(head: number | null, base: number | null, roundFn = round4): number | null {
  if (head === null || base === null) return null;
  return roundFn(head - base);
}

function computeRunCompare(baseRun: EvalRunRecord, headRun: EvalRunRecord) {
  const baseMap = new Map<string, EvalCaseResult>();
  for (const c of baseRun.cases) baseMap.set(c.taskId, c);
  const headMap = new Map<string, EvalCaseResult>();
  for (const c of headRun.cases) headMap.set(c.taskId, c);

  const allTaskIds = [...new Set([...baseMap.keys(), ...headMap.keys()])];

  interface DiffCaseEntry {
    taskId: string;
    site: string | null;
    taskType: string | null;
    level: string | null;
    phase: string | null;
    baseStatus: EvalCaseStatus | null;
    headStatus: EvalCaseStatus | null;
    baseDurationSec: number | null;
    headDurationSec: number | null;
    baseTurns: number | null;
    headTurns: number | null;
    baseFailureBucket: string | null;
    baseStopReason: string | null;
    headFailureBucket: string | null;
    headStopReason: string | null;
    baseTrajectoryId: string | null;
    headTrajectoryId: string | null;
  }

  const regressed: DiffCaseEntry[] = [];
  const fixed: DiffCaseEntry[] = [];
  const retryFlipped: DiffCaseEntry[] = [];
  const newlyBlocked: DiffCaseEntry[] = [];
  const unblocked: DiffCaseEntry[] = [];
  const stillFailing: DiffCaseEntry[] = [];
  const stillPassing: DiffCaseEntry[] = [];
  const addedOnly: DiffCaseEntry[] = [];
  const removedOnly: DiffCaseEntry[] = [];

  for (const taskId of allTaskIds) {
    const b = baseMap.get(taskId) ?? null;
    const h = headMap.get(taskId) ?? null;
    const entry: DiffCaseEntry = {
      taskId,
      site: h?.site ?? b?.site ?? null,
      taskType: h?.taskType ?? b?.taskType ?? null,
      level: h?.level ?? b?.level ?? null,
      phase: h?.phase ?? b?.phase ?? null,
      baseStatus: b?.status ?? null,
      headStatus: h?.status ?? null,
      baseDurationSec: b?.durationSec ?? null,
      headDurationSec: h?.durationSec ?? null,
      baseTurns: b?.turns ?? null,
      headTurns: h?.turns ?? null,
      baseFailureBucket: b?.failureBucket ?? null,
      baseStopReason: b?.stopReason ?? null,
      headFailureBucket: h?.failureBucket ?? null,
      headStopReason: h?.stopReason ?? null,
      baseTrajectoryId: b?.trajectoryId ?? null,
      headTrajectoryId: h?.trajectoryId ?? null,
    };

    if (!b && h) {
      addedOnly.push(entry);
      continue;
    }
    if (b && !h) {
      removedOnly.push(entry);
      continue;
    }
    if (!b || !h) continue;

    if (b.passed && !h.passed) {
      if (h.blocked) newlyBlocked.push(entry);
      else regressed.push(entry);
    } else if (!b.passed && h.passed) {
      if (b.blocked) unblocked.push(entry);
      fixed.push(entry);
    } else if (b.passed && h.passed) {
      if (
        b.status !== h.status ||
        (b.passAt1 !== null && h.passAt1 !== null && b.passAt1 !== h.passAt1)
      ) {
        retryFlipped.push(entry);
      } else {
        stillPassing.push(entry);
      }
    } else {
      if (!b.blocked && h.blocked) newlyBlocked.push(entry);
      else if (b.blocked && !h.blocked) unblocked.push(entry);
      stillFailing.push(entry);
    }
  }

  // Dimension deltas across shared dimension keys
  const dimensionDeltas: Record<
    string,
    Array<{
      key: string;
      basePassRate: number | null;
      headPassRate: number | null;
      delta: number | null;
      baseTotal: number;
      headTotal: number;
    }>
  > = {};
  const dimNames = new Set([
    ...Object.keys(baseRun.dimensions || {}),
    ...Object.keys(headRun.dimensions || {}),
  ]);
  for (const dimName of dimNames) {
    const bDim = baseRun.dimensions?.[dimName] ?? {};
    const hDim = headRun.dimensions?.[dimName] ?? {};
    const keys = [...new Set([...Object.keys(bDim), ...Object.keys(hDim)])].sort();
    dimensionDeltas[dimName] = keys.map((key) => {
      const bs = bDim[key];
      const hs = hDim[key];
      const bRate = bs ? (bs.reachablePassRate ?? bs.passRate) : null;
      const hRate = hs ? (hs.reachablePassRate ?? hs.passRate) : null;
      return {
        key,
        basePassRate: bRate,
        headPassRate: hRate,
        delta: deltaOrNull(hRate, bRate),
        baseTotal: bs?.total ?? 0,
        headTotal: hs?.total ?? 0,
      };
    });
  }

  return {
    base: toIndexItem(baseRun),
    head: toIndexItem(headRun),
    metricDeltas: {
      passRate: deltaOrNull(headRun.summary.passRate, baseRun.summary.passRate),
      reachablePassRate: deltaOrNull(
        headRun.summary.reachablePassRate,
        baseRun.summary.reachablePassRate,
      ),
      passAt1Rate: deltaOrNull(headRun.summary.passAt1Rate, baseRun.summary.passAt1Rate),
      passAt1ReachableRate: deltaOrNull(
        headRun.summary.passAt1ReachableRate,
        baseRun.summary.passAt1ReachableRate,
      ),
      avgDurationSec: deltaOrNull(
        headRun.summary.avgDurationSec,
        baseRun.summary.avgDurationSec,
        round2,
      ),
      avgTurns: deltaOrNull(headRun.summary.avgTurns, baseRun.summary.avgTurns, round2),
      avgTokens: deltaOrNull(headRun.summary.avgTokens, baseRun.summary.avgTokens, Math.round),
      avgCacheHitRatio: deltaOrNull(
        headRun.summary.avgCacheHitRatio,
        baseRun.summary.avgCacheHitRatio,
      ),
      blocked: headRun.summary.blocked - baseRun.summary.blocked,
      retryFlippedCount: headRun.summary.retryFlippedCount - baseRun.summary.retryFlippedCount,
    },
    counts: {
      commonTasks: allTaskIds.length - addedOnly.length - removedOnly.length,
      regressed: regressed.length,
      fixed: fixed.length,
      retryFlipped: retryFlipped.length,
      newlyBlocked: newlyBlocked.length,
      unblocked: unblocked.length,
      stillFailing: stillFailing.length,
      stillPassing: stillPassing.length,
      addedOnly: addedOnly.length,
      removedOnly: removedOnly.length,
    },
    buckets: {
      regressed,
      fixed,
      retryFlipped,
      newlyBlocked,
      unblocked,
      stillFailing,
      stillPassing,
      addedOnly,
      removedOnly,
    },
    dimensionDeltas,
  };
}

export async function registerEvalRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;

  // Upload or idempotently upsert an evaluation run (Bearer Token or Console Session).
  api.post(
    `${apiMount}/evals/runs`,
    {
      bodyLimit: MAX_EVAL_RUN_BODY_BYTES,
      schema: {
        tags: ["Evals"],
        summary: "上传或更新一次基准评测运行记录",
        body: UploadEvalRunBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = context.getTenant(request);
      const body = request.body;
      const now = Date.now();
      const createdAt = parseTimestampMs(body.createdAt, now);

      const safeSuiteSlug = body.suite
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
      const runId =
        body.runId ||
        `${safeSuiteSlug || "eval"}-${new Date(createdAt)
          .toISOString()
          .replace(/[-:]/g, "")
          .replace(/\.\d{3}Z$/, "Z")}-${crypto.randomBytes(3).toString("hex")}`;

      const cases = (body.cases ?? []).map(normalizeCase);
      const summary = buildSummary(body.summary, cases);
      const dimensions =
        body.dimensions && Object.keys(body.dimensions).length > 0
          ? body.dimensions
          : deriveDimensionsFromCases(cases);
      const failureBuckets = deriveFailureBuckets(body.failureBuckets, cases);

      const existing = await loadEvalRun(tenant.paths.base, runId);
      const record: EvalRunRecord = {
        schemaVersion: 1,
        runId,
        suite: body.suite,
        subset: body.subset ?? null,
        label: body.label ?? null,
        extensionVersion: body.extensionVersion ?? null,
        gitSha: body.gitSha ?? null,
        model: body.model ?? null,
        judgeModel: body.judgeModel ?? null,
        verdict: body.verdict ?? existing?.verdict ?? "experiment",
        source: body.source ?? existing?.source ?? "upload",
        createdAt,
        uploadedAt: existing?.uploadedAt ?? now,
        updatedAt: now,
        notes: body.notes !== undefined ? body.notes : (existing?.notes ?? null),
        summary,
        dimensions,
        failureBuckets,
        externalBaselines: body.externalBaselines ?? existing?.externalBaselines ?? [],
        caseCount: cases.length,
        hasCases: cases.length > 0,
        cases,
        ...(body.metadata ? { metadata: body.metadata } : {}),
      };

      await writeJsonAtomic(evalsRunPath(tenant.paths.base, runId), record);

      const index = await loadEvalIndex(tenant.paths.base);
      const indexItem = toIndexItem(record);
      const nextIndex = [indexItem, ...index.filter((item) => item.runId !== runId)];
      await saveEvalIndex(tenant.paths.base, nextIndex);

      const created = !existing;
      return reply.code(created ? 201 : 200).send({
        ok: true,
        created,
        run: indexItem,
      });
    },
  );

  // List eval runs + suite trend series for Console Evals view.
  api.get(
    `${apiMount}/console/evals/runs`,
    {
      schema: {
        hide: true,
        querystring: ListEvalRunsQuerySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const allItems = await loadEvalIndex(tenant.paths.base);
      const { suite, model, extensionVersion, verdict, limit } = request.query;

      const filtered = allItems.filter((item) => {
        if (suite && item.suite !== suite) return false;
        if (model && item.model !== model) return false;
        if (extensionVersion && item.extensionVersion !== extensionVersion) return false;
        if (verdict && item.verdict !== verdict) return false;
        return true;
      });

      const suites = [...new Set(allItems.map((i) => i.suite))].sort();
      const models = [...new Set(allItems.map((i) => i.model).filter(Boolean) as string[])].sort();
      const versions = [
        ...new Set(allItems.map((i) => i.extensionVersion).filter(Boolean) as string[]),
      ].sort();

      return {
        ok: true,
        total: filtered.length,
        allTotal: allItems.length,
        suites: buildSuiteOverviews(filtered),
        runs: filtered.slice(0, limit ?? 100),
        filters: {
          suites,
          models,
          versions,
        },
      };
    },
  );

  // Fetch full eval run detail including per-case results.
  api.get(
    `${apiMount}/console/evals/runs/:runId`,
    {
      schema: {
        hide: true,
        params: RunIdParamsSchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const record = await loadEvalRun(tenant.paths.base, request.params.runId);
      if (!record) {
        throw new AppError(404, "EVAL_RUN_NOT_FOUND", "评测运行记录不存在");
      }
      return {
        ok: true,
        run: record,
      };
    },
  );

  // Server-computed A/B comparison between two eval runs.
  api.get(
    `${apiMount}/console/evals/compare`,
    {
      schema: {
        hide: true,
        querystring: CompareEvalRunsQuerySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const [baseRun, headRun] = await Promise.all([
        loadEvalRun(tenant.paths.base, request.query.base),
        loadEvalRun(tenant.paths.base, request.query.head),
      ]);
      if (!baseRun) {
        throw new AppError(404, "EVAL_BASE_NOT_FOUND", "基准运行记录不存在");
      }
      if (!headRun) {
        throw new AppError(404, "EVAL_HEAD_NOT_FOUND", "对比运行记录不存在");
      }
      return {
        ok: true,
        ...computeRunCompare(baseRun, headRun),
      };
    },
  );

  // Cross-version per-task heatmap matrix & failure bucket breakdown for a suite.
  api.get(
    `${apiMount}/console/evals/matrix`,
    {
      schema: {
        hide: true,
        querystring: MatrixQuerySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const { suite, model, verdict } = request.query;
      const limit = request.query.limit ?? 10;

      const allItems = await loadEvalIndex(tenant.paths.base);
      const matching = allItems
        .filter((item) => {
          if (item.suite !== suite) return false;
          if (model && item.model !== model) return false;
          if (verdict && item.verdict !== verdict) return false;
          return item.hasCases;
        })
        .slice(0, limit)
        .reverse(); // chronological left -> right

      const loadedRuns = (
        await Promise.all(matching.map((item) => loadEvalRun(tenant.paths.base, item.runId)))
      ).filter((r): r is EvalRunRecord => r !== null);

      const columns = loadedRuns.map((r) => ({
        runId: r.runId,
        label: r.label,
        extensionVersion: r.extensionVersion,
        gitSha: r.gitSha,
        model: r.model,
        verdict: r.verdict,
        createdAt: r.createdAt,
        passRate: r.summary.passRate,
        reachablePassRate: r.summary.reachablePassRate,
        passAt1Rate: r.summary.passAt1Rate,
      }));

      interface MatrixCell {
        status: EvalCaseStatus;
        passed: boolean;
        passAt1: boolean | null;
        retryPassed: boolean | null;
        blocked: boolean;
        durationSec: number | null;
        turns: number | null;
        stopReason: string | null;
        failureBucket: string | null;
        trajectoryId: string | null;
      }

      const rowMap = new Map<
        string,
        {
          taskId: string;
          site: string | null;
          taskType: string | null;
          level: string | null;
          phase: string | null;
          cells: Record<string, MatrixCell>;
          statusHistory: EvalCaseStatus[];
        }
      >();

      const windowFailureBuckets: Record<string, number> = {};
      for (const run of loadedRuns) {
        for (const c of run.cases) {
          let row = rowMap.get(c.taskId);
          if (!row) {
            row = {
              taskId: c.taskId,
              site: c.site,
              taskType: c.taskType,
              level: c.level,
              phase: c.phase,
              cells: {},
              statusHistory: [],
            };
            rowMap.set(c.taskId, row);
          } else {
            if (c.site) row.site = c.site;
            if (c.taskType) row.taskType = c.taskType;
            if (c.level) row.level = c.level;
            if (c.phase) row.phase = c.phase;
          }
          row.cells[run.runId] = {
            status: c.status,
            passed: c.passed,
            passAt1: c.passAt1,
            retryPassed: c.retryPassed,
            blocked: c.blocked,
            durationSec: c.durationSec,
            turns: c.turns,
            stopReason: c.stopReason,
            failureBucket: c.failureBucket,
            trajectoryId: c.trajectoryId,
          };
          row.statusHistory.push(c.status);
          if (!c.passed) {
            const bucket =
              c.failureBucket || (c.blocked ? "env_blocked" : c.stopReason || "unclassified");
            windowFailureBuckets[bucket] = (windowFailureBuckets[bucket] ?? 0) + 1;
          }
        }
      }

      const rows = [...rowMap.values()]
        .map((row) => {
          const hist = row.statusHistory;
          let flips = 0;
          for (let i = 1; i < hist.length; i += 1) {
            const prevPassed = hist[i - 1] === "passed" || hist[i - 1] === "retry_passed";
            const currPassed = hist[i] === "passed" || hist[i] === "retry_passed";
            if (prevPassed !== currPassed) flips += 1;
          }
          const passCount = hist.filter((s) => s === "passed" || s === "retry_passed").length;
          const latestStatus = hist[hist.length - 1] ?? "skipped";
          return {
            taskId: row.taskId,
            site: row.site,
            taskType: row.taskType,
            level: row.level,
            phase: row.phase,
            passCount,
            totalRuns: hist.length,
            flips,
            latestStatus,
            cells: row.cells,
          };
        })
        .sort((a, b) => {
          // Pin failed -> blocked -> retry_passed -> passed, then flips desc
          const rank = (s: EvalCaseStatus) =>
            s === "failed" ? 0 : s === "blocked" ? 1 : s === "retry_passed" ? 2 : 3;
          const rDiff = rank(a.latestStatus) - rank(b.latestStatus);
          if (rDiff !== 0) return rDiff;
          if (b.flips !== a.flips) return b.flips - a.flips;
          return a.taskId.localeCompare(b.taskId, undefined, { numeric: true });
        });

      const latestRun = loadedRuns[loadedRuns.length - 1] ?? null;

      return {
        ok: true,
        suite,
        columns,
        rows,
        latestFailureBuckets: latestRun?.failureBuckets ?? {},
        windowFailureBuckets,
      };
    },
  );

  // Update verdict / label / notes for an eval run.
  api.patch(
    `${apiMount}/console/evals/runs/:runId`,
    {
      schema: {
        hide: true,
        params: RunIdParamsSchema,
        body: PatchEvalRunBodySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const existing = await loadEvalRun(tenant.paths.base, request.params.runId);
      if (!existing) {
        throw new AppError(404, "EVAL_RUN_NOT_FOUND", "评测运行记录不存在");
      }
      const updated: EvalRunRecord = {
        ...existing,
        verdict: request.body.verdict ?? existing.verdict,
        label: request.body.label !== undefined ? request.body.label : existing.label,
        notes: request.body.notes !== undefined ? request.body.notes : existing.notes,
        updatedAt: Date.now(),
      };
      await writeJsonAtomic(evalsRunPath(tenant.paths.base, updated.runId), updated);
      const index = await loadEvalIndex(tenant.paths.base);
      const indexItem = toIndexItem(updated);
      const nextIndex = [indexItem, ...index.filter((item) => item.runId !== updated.runId)];
      await saveEvalIndex(tenant.paths.base, nextIndex);
      return {
        ok: true,
        run: indexItem,
      };
    },
  );

  // Delete an eval run.
  api.delete(
    `${apiMount}/console/evals/runs/:runId`,
    {
      schema: {
        hide: true,
        params: RunIdParamsSchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const { runId } = request.params;
      const runFile = evalsRunPath(tenant.paths.base, runId);
      let existed = false;
      try {
        await fs.promises.unlink(runFile);
        existed = true;
      } catch (err) {
        if (!isNodeError(err) || err.code !== "ENOENT") throw err;
      }
      const index = await loadEvalIndex(tenant.paths.base);
      const nextIndex = index.filter((item) => item.runId !== runId);
      if (nextIndex.length !== index.length) {
        existed = true;
        await saveEvalIndex(tenant.paths.base, nextIndex);
      }
      if (!existed) {
        throw new AppError(404, "EVAL_RUN_NOT_FOUND", "评测运行记录不存在");
      }
      return {
        ok: true,
        deleted: runId,
      };
    },
  );

  // ==================== Phase 2: Eval Runners & Live Jobs ====================

  // Runner long-poll: register/heartbeat & claim next queued eval job.
  api.post(
    `${apiMount}/evals/runners/pull`,
    {
      schema: {
        hide: true,
        body: RunnerPullBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = context.getTenant(request);
      const ac = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) ac.abort();
      };
      reply.raw.once("close", onClose);
      try {
        const result = await tenant.evalJobs.pull(
          {
            runnerId: request.body.runnerId,
            runnerName: request.body.runnerName,
            suites: request.body.suites,
            capabilities: request.body.capabilities,
            currentJobId: request.body.currentJobId,
          },
          request.body.waitMs ?? 15_000,
          ac.signal,
        );
        return { ok: true, ...result };
      } finally {
        reply.raw.removeListener("close", onClose);
      }
    },
  );

  // Runner progress & log streaming push.
  api.post(
    `${apiMount}/evals/jobs/:jobId/progress`,
    {
      schema: {
        hide: true,
        params: JobIdParamsSchema,
        body: EvalJobProgressBodySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const { claimToken, ...progressPayload } = request.body;
      const result = await tenant.evalJobs.reportProgress(
        request.params.jobId,
        claimToken,
        progressPayload,
      );
      return { ok: true, ...result };
    },
  );

  // Runner job completion / failure / cancellation report.
  api.post(
    `${apiMount}/evals/jobs/:jobId/complete`,
    {
      schema: {
        hide: true,
        params: JobIdParamsSchema,
        body: EvalJobCompleteBodySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const { claimToken, ...completePayload } = request.body;
      const job = await tenant.evalJobs.completeJob(
        request.params.jobId,
        claimToken,
        completePayload,
      );
      return { ok: true, job };
    },
  );

  // Console: list registered eval runners.
  api.get(
    `${apiMount}/console/evals/runners`,
    {
      schema: { hide: true },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const runners = await tenant.evalJobs.listRunners();
      return { ok: true, runners };
    },
  );

  // Console: list recent eval jobs & online runners.
  api.get(
    `${apiMount}/console/evals/jobs`,
    {
      schema: {
        hide: true,
        querystring: ListEvalJobsQuerySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const res = await tenant.evalJobs.listJobs({
        suite: request.query.suite,
        status: request.query.status,
        limit: request.query.limit,
        summaryOnly: request.query.summaryOnly,
      });
      return { ok: true, ...res };
    },
  );

  // Console: create & enqueue a new eval run job.
  api.post(
    `${apiMount}/console/evals/jobs`,
    {
      schema: {
        hide: true,
        body: CreateEvalJobBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = context.getTenant(request);
      const job = await tenant.evalJobs.createJob({
        suite: request.body.suite,
        runnerId: request.body.runnerId,
        options: request.body.options,
      });
      return reply.code(201).send({ ok: true, job });
    },
  );

  // Console: get single eval job state (with logs and live cases).
  api.get(
    `${apiMount}/console/evals/jobs/:jobId`,
    {
      schema: {
        hide: true,
        params: JobIdParamsSchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const job = await tenant.evalJobs.getJob(request.params.jobId);
      if (!job) {
        throw new AppError(404, "EVAL_JOB_NOT_FOUND", "评测运行任务不存在");
      }
      return { ok: true, job };
    },
  );

  // Console: cancel queued or running eval job.
  api.post(
    `${apiMount}/console/evals/jobs/:jobId/cancel`,
    {
      schema: {
        hide: true,
        params: JobIdParamsSchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const job = await tenant.evalJobs.cancelJob(request.params.jobId);
      return { ok: true, job };
    },
  );

  // Console: real-time SSE stream for a single eval job.
  api.get(
    `${apiMount}/console/evals/jobs/:jobId/stream`,
    {
      schema: {
        hide: true,
        params: JobIdParamsSchema,
      },
    },
    async (request, reply) => {
      const store = context.getTenant(request).evalJobs;
      const initial = await store.getJob(request.params.jobId);
      if (!initial) {
        return reply.code(404).send({
          ok: false,
          code: "EVAL_JOB_NOT_FOUND",
          error: "评测运行任务不存在",
        });
      }
      reply.hijack();
      const baseHeaders: Record<string, string | number | readonly string[]> = {};
      for (const [key, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) baseHeaders[key] = value;
      }
      reply.raw.writeHead(200, {
        ...baseHeaders,
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      const writeEvent = (eventName: string, data: unknown) => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return;
        reply.raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const isTerm = (status: string) =>
        status === "completed" || status === "failed" || status === "cancelled";

      writeEvent("job", initial);
      if (isTerm(initial.status) || reply.raw.destroyed || reply.raw.writableEnded) {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
        return;
      }

      await new Promise<void>((resolve) => {
        let closed = false;
        const finish = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          unsubscribe();
          reply.raw.removeListener("close", finish);
          if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
          resolve();
        };
        const unsubscribe = store.subscribe((event) => {
          if (event.type === "job") {
            if (event.job.jobId !== request.params.jobId) return;
            writeEvent("job", event.job);
            if (isTerm(event.job.status)) finish();
          } else if (event.type === "log") {
            if (event.jobId !== request.params.jobId) return;
            writeEvent("log", event.entry);
          } else if (event.type === "case") {
            if (event.jobId !== request.params.jobId) return;
            writeEvent("case", event.liveCase);
          }
        });
        const keepAlive = setInterval(() => {
          if (reply.raw.destroyed || reply.raw.writableEnded) {
            finish();
            return;
          }
          reply.raw.write(": keepalive\n\n");
        }, 20_000);
        keepAlive.unref();
        reply.raw.once("close", finish);
        if (reply.raw.destroyed || reply.raw.writableEnded) finish();
      });
      return;
    },
  );
}
