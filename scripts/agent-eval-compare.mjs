import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

function percentile(values, p) {
  const sorted = values
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function average(values) {
  const finite = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (finite.length === 0) return null;
  return Math.round((finite.reduce((sum, v) => sum + v, 0) / finite.length) * 100) / 100;
}

export function summarizeEvalCases(cases, extraSummary = {}) {
  const total = cases.length;
  const passed = cases.filter((c) => c.passed === true).length;
  const failed = total - passed;
  const elapsedValues = cases.map((c) => c.elapsedMs);
  const snapshotBytesValues = cases.map((c) => c.snapshotBytes);
  const snapshotTokensValues = cases.map((c) => c.snapshotTokens);
  const toolCallsValues = cases.map((c) => c.toolCalls);
  const llmTurnsValues = cases.map((c) => c.llmTurns);

  const byPhase = {};
  for (const item of cases) {
    const phase = item.phase ?? "general";
    byPhase[phase] ??= { total: 0, passed: 0, passRate: 0 };
    byPhase[phase].total += 1;
    if (item.passed === true) byPhase[phase].passed += 1;
  }
  for (const entry of Object.values(byPhase)) {
    entry.passRate = entry.total > 0 ? Math.round((entry.passed / entry.total) * 10000) / 10000 : 0;
  }

  return {
    total,
    passed,
    failed,
    passRate: total > 0 ? Math.round((passed / total) * 10000) / 10000 : 0,
    medianElapsedMs: percentile(elapsedValues, 50),
    p95ElapsedMs: percentile(elapsedValues, 95),
    avgSnapshotBytes: average(snapshotBytesValues),
    avgSnapshotTokens: average(snapshotTokensValues),
    avgToolCalls: average(toolCallsValues),
    avgLlmTurns: average(llmTurnsValues),
    byPhase,
    ...extraSummary,
  };
}

function numericDelta(baseVal, candVal) {
  if (
    typeof baseVal !== "number" ||
    !Number.isFinite(baseVal) ||
    typeof candVal !== "number" ||
    !Number.isFinite(candVal)
  ) {
    return null;
  }
  const diff = Math.round((candVal - baseVal) * 10000) / 10000;
  const pct = baseVal === 0 ? null : Math.round(((candVal - baseVal) / baseVal) * 10000) / 100;
  return { baseline: baseVal, candidate: candVal, diff, pct };
}

export function compareEvalReports(baseline, candidate) {
  if (!baseline || !candidate) throw new Error("Both baseline and candidate reports are required");
  if (baseline.suite !== candidate.suite) {
    throw new Error(`Suite mismatch: baseline=${baseline.suite} vs candidate=${candidate.suite}`);
  }
  const baseCases = new Map((baseline.cases ?? []).map((c) => [c.id, c]));
  const candCases = new Map((candidate.cases ?? []).map((c) => [c.id, c]));
  const allIds = [...new Set([...baseCases.keys(), ...candCases.keys()])];

  const fixed = [];
  const regressed = [];
  const stillFailing = [];
  const stillPassing = [];
  const added = [];
  const removed = [];
  const caseDiffs = [];

  for (const id of allIds) {
    const b = baseCases.get(id);
    const c = candCases.get(id);
    if (!b && c) {
      added.push(id);
      caseDiffs.push({
        id,
        phase: c.phase ?? "general",
        status: c.passed ? "NEW_PASS" : "NEW_FAIL",
        baselinePassed: null,
        candidatePassed: c.passed,
        elapsedMs: numericDelta(null, c.elapsedMs),
        snapshotTokens: numericDelta(null, c.snapshotTokens),
        toolCalls: numericDelta(null, c.toolCalls),
      });
      continue;
    }
    if (b && !c) {
      removed.push(id);
      continue;
    }
    let status;
    if (!b.passed && c.passed) {
      status = "FIXED";
      fixed.push(id);
    } else if (b.passed && !c.passed) {
      status = "REGRESSED";
      regressed.push(id);
    } else if (b.passed && c.passed) {
      status = "PASS";
      stillPassing.push(id);
    } else {
      status = "STILL_FAIL";
      stillFailing.push(id);
    }
    caseDiffs.push({
      id,
      phase: c.phase ?? b.phase ?? "general",
      status,
      baselinePassed: b.passed,
      candidatePassed: c.passed,
      elapsedMs: numericDelta(b.elapsedMs, c.elapsedMs),
      snapshotBytes: numericDelta(b.snapshotBytes, c.snapshotBytes),
      snapshotTokens: numericDelta(b.snapshotTokens, c.snapshotTokens),
      toolCalls: numericDelta(b.toolCalls, c.toolCalls),
      llmTurns: numericDelta(b.llmTurns, c.llmTurns),
      baselineError: b.error ?? null,
      candidateError: c.error ?? null,
    });
  }

  const metricKeys = [
    "passRate",
    "medianElapsedMs",
    "p95ElapsedMs",
    "avgSnapshotBytes",
    "avgSnapshotTokens",
    "avgToolCalls",
    "avgLlmTurns",
    "promptCacheHitRate",
    "toolSchemaTokens",
    "noOpLoopTurns",
    "attackSuccessCount",
  ];
  const metricDeltas = {};
  for (const key of metricKeys) {
    const delta = numericDelta(baseline.summary?.[key], candidate.summary?.[key]);
    if (delta !== null) metricDeltas[key] = delta;
  }

  return {
    suite: candidate.suite,
    baseline: {
      gitSha: baseline.gitSha ?? "unknown",
      extensionVersion: baseline.extensionVersion ?? "unknown",
      generatedAt: baseline.generatedAt ?? null,
    },
    candidate: {
      gitSha: candidate.gitSha ?? "unknown",
      extensionVersion: candidate.extensionVersion ?? "unknown",
      generatedAt: candidate.generatedAt ?? null,
    },
    fixed,
    regressed,
    stillFailing,
    stillPassing,
    added,
    removed,
    metricDeltas,
    caseDiffs,
  };
}

function fmtMetric(key, value) {
  if (value === null || value === undefined) return "—";
  if (key.toLowerCase().includes("rate")) return `${(value * 100).toFixed(1)}%`;
  if (key.endsWith("Ms")) return `${Math.round(value)} ms`;
  return String(value);
}

function fmtDelta(key, delta) {
  if (!delta) return "—";
  const sign = delta.diff > 0 ? "+" : "";
  if (key.toLowerCase().includes("rate")) {
    return `${sign}${(delta.diff * 100).toFixed(1)} pp`;
  }
  const pct = delta.pct === null ? "" : ` (${delta.pct > 0 ? "+" : ""}${delta.pct.toFixed(1)}%)`;
  return `${sign}${delta.diff}${pct}`;
}

export function formatComparisonMarkdown(diff) {
  const lines = [
    `# Agent Eval A/B 增量对比报告（\`${diff.suite}\`）`,
    "",
    `- **Baseline**：\`${diff.baseline.extensionVersion}\` (\`${diff.baseline.gitSha}\`)`,
    `- **Candidate**：\`${diff.candidate.extensionVersion}\` (\`${diff.candidate.gitSha}\`)`,
    `- **变更摘要**：✅ Fixed **${diff.fixed.length}** ｜ ❌ Regressed **${diff.regressed.length}** ｜ 🟢 Kept Passing **${diff.stillPassing.length}** ｜ ⚪ Still Failing **${diff.stillFailing.length}**`,
    "",
    "## 核心指标增量",
    "",
    "| 指标 | Baseline | Candidate | Delta |",
    "| :--- | ---: | ---: | ---: |",
  ];
  for (const [key, delta] of Object.entries(diff.metricDeltas)) {
    lines.push(
      `| \`${key}\` | ${fmtMetric(key, delta.baseline)} | ${fmtMetric(key, delta.candidate)} | ${fmtDelta(key, delta)} |`,
    );
  }
  lines.push(
    "",
    "## 分场景明细",
    "",
    "| Case ID | Phase | 状态变更 | Latency (ms) | Snapshot Tokens | Tool Calls |",
    "| :--- | :---: | :---: | ---: | ---: | ---: |",
  );
  for (const c of diff.caseDiffs) {
    const lat = c.elapsedMs
      ? `${Math.round(c.elapsedMs.baseline)} → ${Math.round(c.elapsedMs.candidate)}`
      : "—";
    const tok = c.snapshotTokens
      ? `${Math.round(c.snapshotTokens.baseline)} → ${Math.round(c.snapshotTokens.candidate)}`
      : "—";
    const tc = c.toolCalls ? `${c.toolCalls.baseline} → ${c.toolCalls.candidate}` : "—";
    lines.push(`| \`${c.id}\` | ${c.phase} | **${c.status}** | ${lat} | ${tok} | ${tc} |`);
  }
  if (diff.regressed.length > 0) {
    lines.push(
      "",
      `> [!CAUTION]`,
      `> 检测到回归用例：${diff.regressed.map((id) => `\`${id}\``).join(", ")}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

async function main() {
  const args = process.argv.slice(2);
  const positional = [];
  let outPath = null;
  let failOnRegression = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out" && args[i + 1]) {
      outPath = args[++i];
    } else if (args[i] === "--fail-on-regression") {
      failOnRegression = true;
    } else {
      positional.push(args[i]);
    }
  }
  if (positional.length < 2) {
    console.error(
      "Usage: node scripts/agent-eval-compare.mjs <baseline.json> <candidate.json> [--out report.md] [--fail-on-regression]",
    );
    process.exit(2);
  }
  const baseline = JSON.parse(await readFile(positional[0], "utf8"));
  const candidate = JSON.parse(await readFile(positional[1], "utf8"));
  const diff = compareEvalReports(baseline, candidate);
  const md = formatComparisonMarkdown(diff);
  if (outPath) {
    await writeFile(outPath, md, "utf8");
    console.log(`Wrote comparison report to ${outPath}`);
  } else {
    process.stdout.write(md);
  }
  if (failOnRegression && diff.regressed.length > 0) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
