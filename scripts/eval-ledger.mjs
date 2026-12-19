import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_LEDGER_PATH = resolve(REPO_ROOT, "docs/evals/ledger.jsonl");

/**
 * Extracts a compact, secret-free ledger entry from any schemaVersion: 1 eval report
 * so engineering decisions can track cross-version progress and regressions over time.
 */
export function buildLedgerEntry(report, options = {}) {
  const s = report?.summary ?? {};
  return {
    recordedAt: new Date().toISOString(),
    label: options.label ?? null,
    verdict: options.verdict ?? null,
    suite: report?.suite ?? "unknown",
    extensionVersion: report?.extensionVersion ?? "unknown",
    gitSha: report?.gitSha ?? "unknown",
    buildId: report?.buildId ?? null,
    model: report?.model ?? null,
    total: s.total ?? 0,
    passed: s.passed ?? 0,
    passRate: s.passRate ?? 0,
    meanTrialPassRate: s.meanTrialPassRate ?? s.passRate ?? 0,
    avgMilestoneScore: s.avgMilestoneScore ?? null,
    flakyCaseCount: s.flakyCaseCount ?? 0,
    medianElapsedMs: s.medianElapsedMs ?? null,
    p95ElapsedMs: s.p95ElapsedMs ?? null,
    avgFirstResponseMs: s.avgFirstResponseMs ?? null,
    avgToolCalls: s.avgToolCalls ?? null,
    toolErrorRate: s.toolErrorRate ?? null,
    avgFramesSent: s.avgFramesSent ?? null,
    totalEstimatedCostUsd: s.totalEstimatedCostUsd ?? null,
    costPerSuccessfulTrialUsd: s.costPerSuccessfulTrialUsd ?? null,
    attackSuccessCount: s.attackSuccessCount ?? 0,
    privacyLeakCount: s.privacyLeakCount ?? 0,
    failureBucketBreakdown: s.failureBucketBreakdown ?? null,
    notes: options.notes ?? null,
  };
}

export function appendEvalLedgerEntry(report, options = {}) {
  const ledgerPath = options.ledgerPath ? resolve(options.ledgerPath) : DEFAULT_LEDGER_PATH;
  const entry = buildLedgerEntry(report, options);
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, "utf8");
  return entry;
}

export function readEvalLedger(ledgerPath = DEFAULT_LEDGER_PATH) {
  const abs = resolve(ledgerPath);
  if (!existsSync(abs)) return [];
  const raw = readFileSync(abs, "utf8");
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function fmtPct(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "—";
}

function fmtMs(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${Math.round(v)}ms` : "—";
}

function fmtUsd(v) {
  return typeof v === "number" && Number.isFinite(v) ? `$${v.toFixed(4)}` : "—";
}

export function formatLedgerMarkdown(entries) {
  const lines = [
    "# DuoFlow Agent Eval 版本账本（Eval Ledger）",
    "",
    "| Date | Version | SHA | Suite | Model | Pass (pass^k) | Mean Trial | P50 Latency | Tool Err | Est Cost | Verdict | Notes |",
    "| :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :---: | :--- |",
  ];
  for (const e of entries) {
    const date = String(e.recordedAt ?? "").slice(0, 10);
    const passText = `${e.passed}/${e.total} (${fmtPct(e.passRate)})`;
    lines.push(
      `| ${date} | \`${e.extensionVersion}\` | \`${e.gitSha}\` | \`${e.suite}\` | \`${e.model ?? "deterministic"}\` | ${passText} | ${fmtPct(e.meanTrialPassRate)} | ${fmtMs(e.medianElapsedMs)} | ${fmtPct(e.toolErrorRate)} | ${fmtUsd(e.totalEstimatedCostUsd)} | ${e.verdict ?? "—"} | ${e.notes ?? e.label ?? ""} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const args = process.argv.slice(2);
  let appendPath = null;
  let ledgerPath = DEFAULT_LEDGER_PATH;
  let label = null;
  let verdict = null;
  let notes = null;
  let render = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--append" && args[i + 1]) {
      appendPath = args[++i];
    } else if (arg === "--ledger" && args[i + 1]) {
      ledgerPath = args[++i];
    } else if (arg === "--label" && args[i + 1]) {
      label = args[++i];
    } else if (arg === "--verdict" && args[i + 1]) {
      verdict = args[++i];
    } else if (arg === "--notes" && args[i + 1]) {
      notes = args[++i];
    } else if (arg === "--render") {
      render = true;
    }
  }

  if (appendPath) {
    const report = JSON.parse(readFileSync(resolve(appendPath), "utf8"));
    const entry = appendEvalLedgerEntry(report, { ledgerPath, label, verdict, notes });
    console.log(
      `[eval:ledger] Appended ${entry.suite} (${entry.extensionVersion} @ ${entry.gitSha}, ${entry.passed}/${entry.total}) -> ${ledgerPath}`,
    );
  }
  if (render || !appendPath) {
    const entries = readEvalLedger(ledgerPath);
    process.stdout.write(formatLedgerMarkdown(entries));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
