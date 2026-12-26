#!/usr/bin/env node
/**
 * Upload DuoFlow evaluation runs or bulk-import repository historical baselines
 * to a DuoFlow Server instance (`POST /api/evals/runs`).
 *
 * Usage:
 *   # Dry-run import of all repo baselines (docs/evals/baselines/*.json)
 *   node scripts/upload-eval-run.mjs --import-repo-baselines --dry-run
 *
 *   # Push all repo baselines to DuoFlow Admin
 *   DUOFLOW_SERVER_URL=https://your-admin-host DUOFLOW_TOKEN=xxx \
 *     node scripts/upload-eval-run.mjs --import-repo-baselines
 *
 *   # Upload a single eval/baseline JSON file
 *   DUOFLOW_SERVER_URL=https://your-admin-host DUOFLOW_TOKEN=xxx \
 *     node scripts/upload-eval-run.mjs --file docs/evals/baselines/webarena-verified-hard30-0.101.11.json
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_BASELINES_DIR = path.join(REPO_ROOT, "docs", "evals", "baselines");

const WEBARENA_REFERENCE_BASELINES = [
  { name: "OpenAI CUA", passRate: 0.581, metric: "passRate", note: "WebArena full reference" },
  { name: "Claude 3.7 CUA", passRate: 0.629, metric: "passRate", note: "WebArena reference" },
];

function parseArgs(argv) {
  const opts = {
    importRepoBaselines: false,
    files: [],
    dryRun: false,
    server: process.env.DUOFLOW_SERVER_URL || "",
    token: process.env.DUOFLOW_TOKEN || "",
    verdict: "",
    label: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--import-repo-baselines") opts.importRepoBaselines = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--file" && argv[i + 1]) opts.files.push(argv[++i]);
    else if (arg === "--server" && argv[i + 1]) opts.server = argv[++i];
    else if (arg === "--token" && argv[i + 1]) opts.token = argv[++i];
    else if (arg === "--verdict" && argv[i + 1]) opts.verdict = argv[++i];
    else if (arg === "--label" && argv[i + 1]) opts.label = argv[++i];
    else if (arg === "-h" || arg === "--help") {
      console.log(`Usage:
  node scripts/upload-eval-run.mjs --import-repo-baselines [--dry-run] [--server URL] [--token TOKEN]
  node scripts/upload-eval-run.mjs --file <json-path> [--verdict baseline|ship|reject|experiment] [--label TEXT] [--dry-run]

Env vars:
  DUOFLOW_SERVER_URL   Server origin or API base (e.g. https://duoflow-admin.example.com)
  DUOFLOW_TOKEN        Bearer access token (never printed)`);
      process.exit(0);
    }
  }
  return opts;
}

function slug(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function compareSemver(a, b) {
  const pa = String(a || "0.0.0")
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0")
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return String(a || "").localeCompare(String(b || ""));
}

function normalizeDimMap(rawDim) {
  if (!rawDim || typeof rawDim !== "object") return null;
  const out = {};
  for (const [key, val] of Object.entries(rawDim)) {
    if (!val || typeof val !== "object") continue;
    const total = Number(val.total ?? 0);
    const passed = Number(val.passed ?? 0);
    const blocked = val.blocked !== undefined ? Number(val.blocked) : undefined;
    const passRate =
      val.passRate !== undefined ? Number(val.passRate) : total > 0 ? passed / total : 0;
    const reachablePassRate =
      val.reachablePassRate !== undefined ? Number(val.reachablePassRate) : undefined;
    out[key] = {
      total,
      passed,
      ...(blocked !== undefined && blocked > 0 ? { blocked } : {}),
      passRate,
      ...(reachablePassRate !== undefined ? { reachablePassRate } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}

function extractDimensions(summary) {
  if (!summary || typeof summary !== "object") return {};
  const dims = {};
  for (const key of ["bySite", "byType", "byLevel", "byPhase", "byTier"]) {
    const normalized = normalizeDimMap(summary[key]);
    if (normalized) dims[key] = normalized;
  }
  return dims;
}

function extractExternalBaselines(raw, suite) {
  const list = [];
  if (raw.sameTaskPublishedBaselines && typeof raw.sameTaskPublishedBaselines === "object") {
    for (const [name, entry] of Object.entries(raw.sameTaskPublishedBaselines)) {
      if (!entry || typeof entry !== "object") continue;
      const pct = Number(entry.pct);
      const passRate = Number.isFinite(pct)
        ? pct > 1
          ? pct / 100
          : pct
        : Number(entry.total) > 0
          ? Number(entry.passed) / Number(entry.total)
          : Number.NaN;
      if (Number.isFinite(passRate)) {
        list.push({ name, passRate: Math.round(passRate * 10000) / 10000 });
      }
    }
  }
  if (list.length === 0 && suite === "webarena-verified") {
    return WEBARENA_REFERENCE_BASELINES;
  }
  return list;
}

function normalizeCases(raw) {
  const list = Array.isArray(raw.tasks) ? raw.tasks : Array.isArray(raw.cases) ? raw.cases : [];
  return list.map((item) => {
    const taskId = item.taskId !== undefined ? String(item.taskId) : String(item.id ?? "unknown");
    const blocked = Boolean(item.blocked);
    const passed = Boolean(item.passed);
    const passAt1 =
      item.passAt1 !== undefined ? item.passAt1 : item.retryPassed === true ? false : undefined;
    const retryPassed = item.retryPassed !== undefined ? Boolean(item.retryPassed) : undefined;
    const sites = Array.isArray(item.sites)
      ? item.sites.map((s) => String(s))
      : item.site
        ? [String(item.site)]
        : undefined;
    return {
      taskId,
      passed,
      ...(passAt1 !== undefined ? { passAt1 } : {}),
      ...(retryPassed !== undefined ? { retryPassed } : {}),
      blocked,
      ...(item.evalScore !== undefined ? { evalScore: Number(item.evalScore) } : {}),
      ...(sites && sites.length > 0 ? { sites, site: sites[0] } : {}),
      ...(item.taskType ? { taskType: String(item.taskType) } : {}),
      ...(item.level ? { level: String(item.level) } : {}),
      ...(item.phase ? { phase: String(item.phase) } : {}),
      ...(item.category ? { category: String(item.category) } : {}),
      ...(item.durationSec !== undefined && item.durationSec !== null
        ? { durationSec: Number(item.durationSec) }
        : {}),
      ...(item.elapsedMs !== undefined && item.elapsedMs !== null
        ? { elapsedMs: Number(item.elapsedMs) }
        : {}),
      ...(item.retryDurationSec !== undefined && item.retryDurationSec !== null
        ? { retryDurationSec: Number(item.retryDurationSec) }
        : {}),
      ...(item.turns !== undefined && item.turns !== null ? { turns: Number(item.turns) } : {}),
      ...(item.llmTurns !== undefined && item.llmTurns !== null
        ? { llmTurns: Number(item.llmTurns) }
        : {}),
      ...(item.retryTurns !== undefined && item.retryTurns !== null
        ? { retryTurns: Number(item.retryTurns) }
        : {}),
      ...(item.toolCalls !== undefined && item.toolCalls !== null
        ? { toolCalls: Number(item.toolCalls) }
        : {}),
      ...(item.totalTokens !== undefined && item.totalTokens !== null
        ? { totalTokens: Number(item.totalTokens) }
        : {}),
      ...(item.stopReason ? { stopReason: String(item.stopReason) } : {}),
      ...(item.failureBucket ? { failureBucket: String(item.failureBucket) } : {}),
      ...(item.judgeVerdict ? { judgeVerdict: String(item.judgeVerdict) } : {}),
      ...(item.error ? { error: String(item.error) } : {}),
      ...(item.trajectoryId ? { trajectoryId: String(item.trajectoryId) } : {}),
    };
  });
}

function normalizeSummary(sum) {
  if (!sum || typeof sum !== "object") return undefined;
  const blocked = Number(sum.blockedCount ?? sum.blocked ?? 0);
  const total = Number(sum.total ?? 0);
  const passed = Number(sum.passed ?? 0);
  const reachable =
    sum.reachableTotal !== undefined ? Number(sum.reachableTotal) : Math.max(0, total - blocked);
  const out = {
    total,
    passed,
    failed: sum.failed !== undefined ? Number(sum.failed) : Math.max(0, total - passed - blocked),
    blocked,
    reachable,
    passRate: sum.passRate !== undefined ? Number(sum.passRate) : total > 0 ? passed / total : 0,
  };
  if (sum.reachablePassRate !== undefined && sum.reachablePassRate !== null) {
    out.reachablePassRate = Number(sum.reachablePassRate);
  }
  if (sum.passAt1Passed !== undefined && sum.passAt1Passed !== null) {
    out.passAt1Passed = Number(sum.passAt1Passed);
  }
  if (sum.passAt1Rate !== undefined && sum.passAt1Rate !== null) {
    out.passAt1Rate = Number(sum.passAt1Rate);
  }
  if (sum.passAt1ReachableRate !== undefined && sum.passAt1ReachableRate !== null) {
    out.passAt1ReachableRate = Number(sum.passAt1ReachableRate);
  }
  if (sum.retryFlipped !== undefined && sum.retryFlipped !== null) {
    out.retryFlippedCount = Number(sum.retryFlipped);
  }
  if (sum.avgDurationSec !== undefined && sum.avgDurationSec !== null) {
    out.avgDurationSec = Number(sum.avgDurationSec);
  }
  if (sum.medianElapsedMs !== undefined && sum.medianElapsedMs !== null) {
    out.medianDurationSec = Math.round((Number(sum.medianElapsedMs) / 1000) * 100) / 100;
  }
  if (sum.p95ElapsedMs !== undefined && sum.p95ElapsedMs !== null) {
    out.p95DurationSec = Math.round((Number(sum.p95ElapsedMs) / 1000) * 100) / 100;
  }
  if (sum.avgTurns !== undefined && sum.avgTurns !== null) {
    out.avgTurns = Number(sum.avgTurns);
  } else if (sum.avgLlmTurns !== undefined && sum.avgLlmTurns !== null) {
    out.avgTurns = Number(sum.avgLlmTurns);
  }
  if (sum.avgToolCalls !== undefined && sum.avgToolCalls !== null) {
    out.avgToolCalls = Number(sum.avgToolCalls);
  }
  if (sum.avgTokens !== undefined && sum.avgTokens !== null) {
    out.avgTokens = Number(sum.avgTokens);
  }
  if (sum.usage?.kvCacheHitRate !== undefined && sum.usage?.kvCacheHitRate !== null) {
    out.avgCacheHitRatio = Number(sum.usage.kvCacheHitRate);
  }
  return out;
}

export function normalizeBaselineFile(filePath, overrides = {}) {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const suite = String(raw.suite || raw.benchmark || path.basename(filePath, ".json"));
  const extVersion = raw.extensionVersion || raw.summary?.version || null;
  const gitSha = raw.gitSha || raw.summary?.gitSha || null;
  const model = raw.model || raw.summary?.model || null;
  const subset = raw.subset || null;
  const externalBaselines = extractExternalBaselines(raw, suite);
  const cases = normalizeCases(raw);

  const isRegressionFile = path.basename(filePath).includes("regression");
  const fileSlug = slug(
    `${suite}${isRegressionFile ? "-regression" : ""}${extVersion ? `-v${extVersion}` : ""}`,
  );
  const mainRun = {
    schemaVersion: 1,
    runId: fileSlug || slug(path.basename(filePath, ".json")),
    suite,
    subset: subset || (isRegressionFile ? "regression" : null),
    label:
      overrides.label ||
      (extVersion
        ? `v${extVersion}${subset ? ` (${subset})` : isRegressionFile ? " (regression)" : ""}`
        : path.basename(filePath, ".json")),
    extensionVersion: extVersion,
    gitSha,
    model,
    verdict: overrides.verdict || "baseline",
    source: "baseline-import",
    createdAt: raw.generatedAt || fs.statSync(filePath).mtime.toISOString(),
    notes: raw.evaluationMode ? `Mode: ${raw.evaluationMode}` : null,
    summary: normalizeSummary(raw.summary),
    dimensions: extractDimensions(raw.summary),
    ...(raw.summary?.failureBucketBreakdown
      ? {
          failureBuckets: Object.fromEntries(
            Object.entries(raw.summary.failureBucketBreakdown).filter(
              ([k, v]) => k !== "passed" && Number(v) > 0,
            ),
          ),
        }
      : {}),
    externalBaselines,
    cases,
  };

  // Also extract older summary-only history snapshots if present
  const historyRuns = [];
  if (Array.isArray(raw.history)) {
    const mainTs = Date.parse(mainRun.createdAt) || Date.now();
    const sortedHist = [...raw.history].sort((a, b) => compareSemver(a.version, b.version));
    sortedHist.forEach((h, idx) => {
      if (!h?.version) return;
      const runId = slug(`${suite}-v${h.version}`);
      // Place historical snapshots cleanly before the main run in chronological order
      const syntheticTs = new Date(
        mainTs - (sortedHist.length - idx + 2) * 24 * 60 * 60 * 1000,
      ).toISOString();
      historyRuns.push({
        schemaVersion: 1,
        runId,
        suite,
        subset,
        label: `v${h.version} (historical snapshot)`,
        extensionVersion: String(h.version),
        gitSha: h.gitSha || null,
        model: h.model || model,
        verdict: "baseline",
        source: "baseline-history",
        createdAt: syntheticTs,
        notes: "Imported from baseline history summary",
        summary: normalizeSummary(h),
        dimensions: extractDimensions(h),
        externalBaselines,
        cases: [],
      });
    });
  }

  return { mainRun, historyRuns };
}

function collectRuns(opts) {
  const byRunId = new Map();
  const files = [...opts.files];
  if (opts.importRepoBaselines) {
    if (!fs.existsSync(DEFAULT_BASELINES_DIR)) {
      throw new Error(`Baselines directory not found: ${DEFAULT_BASELINES_DIR}`);
    }
    const entries = fs
      .readdirSync(DEFAULT_BASELINES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    for (const f of entries) {
      files.push(path.join(DEFAULT_BASELINES_DIR, f));
    }
  }
  if (files.length === 0) {
    throw new Error("Specify --import-repo-baselines or --file <path>.");
  }

  const upsertCandidate = (run) => {
    const existing = byRunId.get(run.runId);
    if (!existing) {
      byRunId.set(run.runId, run);
      return;
    }
    // Prefer full runs (with cases) over summary-only history snapshots
    const existingHasCases = (existing.cases?.length || 0) > 0;
    const nextHasCases = (run.cases?.length || 0) > 0;
    if (!existingHasCases && nextHasCases) {
      byRunId.set(run.runId, run);
    } else if (existingHasCases === nextHasCases) {
      // Keep the newer generatedAt record
      if (Date.parse(run.createdAt) >= Date.parse(existing.createdAt)) {
        byRunId.set(run.runId, run);
      }
    }
  };

  for (const filePath of files) {
    const absPath = path.resolve(process.cwd(), filePath);
    const { mainRun, historyRuns } = normalizeBaselineFile(absPath, {
      verdict: opts.verdict || undefined,
      label: opts.label || undefined,
    });
    for (const h of historyRuns) upsertCandidate(h);
    upsertCandidate(mainRun);
  }

  // Sort chronologically so uploads preserve natural order
  return [...byRunId.values()].sort(
    (a, b) =>
      Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
      compareSemver(a.extensionVersion, b.extensionVersion),
  );
}

function resolveUploadEndpoint(serverUrl) {
  const trimmed = String(serverUrl || "")
    .trim()
    .replace(/\/+$/, "");
  if (!trimmed) throw new Error("Missing server URL (set DUOFLOW_SERVER_URL or --server)");
  if (trimmed.endsWith("/api")) return `${trimmed}/evals/runs`;
  if (trimmed.endsWith("/evals/runs")) return trimmed;
  return `${trimmed}/api/evals/runs`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const runs = collectRuns(opts);

  if (opts.dryRun) {
    const bySuite = new Map();
    for (const r of runs) {
      bySuite.set(r.suite, (bySuite.get(r.suite) || 0) + 1);
    }
    console.log(
      `[dry-run] Prepared ${runs.length} evaluation run(s) across ${bySuite.size} suite(s):`,
    );
    for (const [suite, count] of bySuite.entries()) {
      console.log(`  - ${suite}: ${count} run(s)`);
    }
    for (const r of runs) {
      const rate =
        r.summary?.reachablePassRate !== undefined && r.summary?.reachablePassRate !== null
          ? `${(r.summary.reachablePassRate * 100).toFixed(1)}% reachable`
          : `${((r.summary?.passRate ?? 0) * 100).toFixed(1)}%`;
      console.log(
        `    * ${r.runId} | ${r.suite} | v${r.extensionVersion || "?"} | ${rate} | cases=${r.cases.length} | ${r.createdAt}`,
      );
    }
    return;
  }

  const endpoint = resolveUploadEndpoint(opts.server);
  if (!opts.token) {
    throw new Error("Missing Bearer token (set DUOFLOW_TOKEN or --token)");
  }

  let created = 0;
  let updated = 0;
  for (const run of runs) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${opts.token}`,
      },
      body: JSON.stringify(run),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(
        `Upload failed for ${run.runId} (HTTP ${res.status}): ${errText.slice(0, 300)}`,
      );
    }
    const data = await res.json();
    if (data.created) created += 1;
    else updated += 1;
    console.log(
      `[${data.created ? "created" : "updated"}] ${run.runId} (${run.suite}, cases=${run.cases.length})`,
    );
  }
  console.log(`Done: ${created} created, ${updated} updated (${runs.length} total).`);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
