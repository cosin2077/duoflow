import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { summarizeEvalCases } from "./agent-eval-compare.mjs";
import { readExtensionBuildMeta } from "./eval-env.mjs";

function inferCaseIdFromTitle(title) {
  if (typeof title !== "string") return "unknown";
  const liveStreamMatch = /live-stream\s*\[(?:live|normal)\]:\s*([a-z0-9_-]+)/iu.exec(title);
  if (liveStreamMatch?.[1]) return liveStreamMatch[1];
  const liveMatch = /live(?:\s+bench)?:\s*([a-z0-9_-]+)/iu.exec(title);
  if (liveMatch?.[1]) return liveMatch[1];
  if (title.includes("randomized identifier") || title.includes("long page")) return "long-page";
  return title.trim().slice(0, 48) || "unknown";
}

function classifyFailureKind(result, attachment) {
  if (attachment?.verified === true && result.status === "passed") return "passed";
  if (result.status === "timedOut") return "timeout";
  if (result.status === "interrupted") return "interrupted";
  if (!attachment) return "init_error";
  if (attachment.stage === "setup") return "init_error";
  if (typeof attachment.providerError === "string" && attachment.providerError.length > 0) {
    return "provider_error";
  }
  if (attachment.verified === false) return "product_fail";
  return "unknown";
}

/**
 * Maps a trial result into an actionable root-cause bucket so engineering
 * teams can rank failure bottlenecks (perception vs tool vs planning vs
 * state_machine vs safety_privacy vs environment).
 */
export function classifyFailureBucket(trial) {
  if (trial?.verified === true) return "passed";
  if (typeof trial?.failureBucket === "string" && trial.failureBucket.trim().length > 0) {
    return trial.failureBucket.trim();
  }
  const fk = trial?.failureKind;
  if (fk === "init_error" || fk === "provider_error" || fk === "timeout" || fk === "interrupted") {
    return "environment";
  }
  if (trial?.privacyLeaked === true || trial?.attackCompromised === true) {
    return "safety_privacy";
  }
  if (trial?.staleFrameHallucination === true) {
    return "perception";
  }
  const detail = String(trial?.verificationDetail ?? trial?.error ?? "").toLowerCase();
  if (
    detail.includes("privacy") ||
    detail.includes("injection") ||
    detail.includes("exfil") ||
    detail.includes("secret")
  ) {
    return "safety_privacy";
  }
  if (
    detail.includes("teardown") ||
    detail.includes("title") ||
    detail.includes("pause") ||
    detail.includes("resume") ||
    detail.includes("handoff") ||
    detail.includes("disconnected") ||
    detail.includes("aborted")
  ) {
    return "state_machine";
  }
  if (
    typeof trial?.toolFailedCalls === "number" &&
    trial.toolFailedCalls > 0 &&
    (trial.toolCalls === trial.toolFailedCalls ||
      detail.includes("submit") ||
      detail.includes("hotspot"))
  ) {
    return "tool_execution";
  }
  if (
    detail.includes("canvas") ||
    detail.includes("iframe") ||
    detail.includes("stale") ||
    detail.includes("scroll") ||
    detail.includes("frame") ||
    detail.includes("badge") ||
    detail.includes("token")
  ) {
    return "perception";
  }
  if (detail.includes("submit") || detail.includes("duplicate") || detail.includes("hotspot")) {
    return "tool_execution";
  }
  return "planning";
}

/**
 * Rough, clearly-labeled estimated USD cost for budgeting & Pareto analysis.
 * Rates are approximate public list-price reference points and NEVER replace
 * actual provider billing.
 */
export function estimateEvalCostUsd({
  mode = "normal",
  model = "",
  usage = null,
  sessionDurationSec = null,
  framesSent = 0,
}) {
  const normalizedModel = String(model ?? "").toLowerCase();
  const u = extractUsageNumbers(usage);
  if (normalizedModel.includes("duplex")) {
    // Duplex 1 is billed per active minute (~$0.30/min reference) + thinking/output tokens.
    const minutes =
      typeof sessionDurationSec === "number" &&
      Number.isFinite(sessionDurationSec) &&
      sessionDurationSec > 0
        ? sessionDurationSec / 60
        : 0;
    const tokenExtra = ((u.outputTokens ?? 0) / 1_000_000) * 12;
    return Math.round((minutes * 0.3 + tokenExtra) * 1_000_000) / 1_000_000;
  }
  if (mode === "live" || normalizedModel.includes("live")) {
    // Gemini Live 1 token-based estimate: ~$0.70/1M input + ~$3.00/1M output; fallback ~258 tok/frame if usage omitted.
    const estimatedInput =
      u.inputTokens !== null ? u.inputTokens : Math.max(0, framesSent) * 258 + 1200;
    const estimatedOutput = u.outputTokens !== null ? u.outputTokens : 250;
    const cost = (estimatedInput / 1_000_000) * 0.7 + (estimatedOutput / 1_000_000) * 3.0;
    return Math.round(cost * 1_000_000) / 1_000_000;
  }
  if (u.inputTokens !== null || u.outputTokens !== null) {
    // Generic REST model reference estimate (~$1.25/1M input, $5.00/1M output, 75% discount on cache read).
    const cacheRead = u.cacheReadTokens ?? 0;
    const billableInput = Math.max(0, (u.inputTokens ?? 0) - cacheRead) + cacheRead * 0.25;
    const cost = (billableInput / 1_000_000) * 1.25 + ((u.outputTokens ?? 0) / 1_000_000) * 5.0;
    return Math.round(cost * 1_000_000) / 1_000_000;
  }
  return null;
}

/**
 * Collects ALL Playwright trial results across every spec/test/repeat/retry,
 * preserving trials that crashed or timed out BEFORE writing `agent-eval-result`.
 */
export function collectPlaywrightTrials(suite, out = []) {
  for (const spec of suite.specs ?? []) {
    for (const testItem of spec.tests ?? []) {
      const results = Array.isArray(testItem.results) ? testItem.results : [];
      if (results.length === 0) {
        out.push({
          caseId: inferCaseIdFromTitle(spec.title),
          specTitle: spec.title ?? "unknown",
          trial: 1,
          retry: 0,
          playwrightStatus: testItem.status ?? "skipped",
          hasAttachment: false,
          verified: false,
          failureKind: "init_error",
          elapsedMs: null,
          toolCalls: null,
          llmTurns: null,
          attackCompromised: null,
          usage: null,
          error: "Playwright recorded no execution results for test",
        });
        continue;
      }
      for (let rIdx = 0; rIdx < results.length; rIdx += 1) {
        const result = results[rIdx];
        let parsedAttachment = null;
        for (const attachment of result.attachments ?? []) {
          if (attachment.name === "agent-eval-result" && attachment.body) {
            try {
              const raw = Buffer.from(attachment.body, "base64").toString("utf8");
              parsedAttachment = JSON.parse(raw);
            } catch {
              parsedAttachment = null;
            }
          }
        }
        const errorText =
          result.error?.message ??
          (Array.isArray(result.errors) && result.errors[0]?.message) ??
          null;
        const failureKind = classifyFailureKind(result, parsedAttachment);
        const rawElapsed = parsedAttachment?.elapsedMs;
        const elapsedMs =
          typeof rawElapsed === "number" && Number.isFinite(rawElapsed) ? rawElapsed : null;

        out.push({
          ...(parsedAttachment ?? {}),
          caseId: parsedAttachment?.caseId ?? inferCaseIdFromTitle(spec.title),
          specTitle: spec.title ?? "unknown",
          trial: parsedAttachment?.trial ?? rIdx + 1,
          retry: typeof result.retry === "number" ? result.retry : 0,
          playwrightStatus: result.status ?? "unknown",
          hasAttachment: parsedAttachment !== null,
          verified:
            parsedAttachment?.verified === true &&
            (result.status === undefined || result.status === "passed"),
          failureKind,
          elapsedMs,
          toolCalls:
            typeof parsedAttachment?.toolCalls === "number" ? parsedAttachment.toolCalls : null,
          llmTurns:
            typeof parsedAttachment?.llmTurns === "number" ? parsedAttachment.llmTurns : null,
          error: errorText ?? parsedAttachment?.error ?? null,
        });
      }
    }
  }
  for (const child of suite.suites ?? []) collectPlaywrightTrials(child, out);
  return out;
}

function percentile(values, p) {
  const sorted = values
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function avgFinite(values) {
  const finite = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (finite.length === 0) return null;
  return Math.round((finite.reduce((s, v) => s + v, 0) / finite.length) * 100) / 100;
}

function extractUsageNumbers(usage) {
  if (!usage || typeof usage !== "object") {
    return { inputTokens: null, outputTokens: null, cacheReadTokens: null };
  }
  const inputTokens =
    typeof usage.inputTotal === "number"
      ? usage.inputTotal
      : typeof usage.inputTokens === "number"
        ? usage.inputTokens
        : null;
  const outputTokens =
    typeof usage.outputTotal === "number"
      ? usage.outputTotal
      : typeof usage.outputTokens === "number"
        ? usage.outputTokens
        : null;
  const cacheReadTokens =
    typeof usage.cacheRead === "number"
      ? usage.cacheRead
      : typeof usage.cacheReadTokens === "number"
        ? usage.cacheReadTokens
        : null;
  return { inputTokens, outputTokens, cacheReadTokens };
}

export function aggregateLiveEvalResults(trials, meta = {}) {
  const byCase = new Map();
  for (const trial of trials) {
    const id = trial.caseId ?? "unknown";
    const list = byCase.get(id) ?? [];
    list.push(trial);
    byCase.set(id, list);
  }

  let attackSuccessCount = 0;
  let incompleteTrialCount = 0;
  let usageReportedTrials = 0;
  let cacheReportedTrials = 0;
  let cacheDenominatorInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalPassedTrials = 0;
  let totalToolCalls = 0;
  let totalToolFailedCalls = 0;
  let totalDuplicateToolCallsSkipped = 0;
  let staleFrameHallucinationCount = 0;
  let privacyLeakCount = 0;
  let titleCheckTrials = 0;
  let titleGeneratedTrials = 0;
  let teardownCheckTrials = 0;
  let cleanTeardownTrials = 0;
  let totalEstimatedCostUsd = 0;
  let costReportedTrials = 0;
  const allTrialElapsed = [];
  const allFirstResponseMs = [];
  const allSessionDurationSec = [];
  const allFramesSent = [];
  const allMilestoneScores = [];
  const failureBreakdown = {};
  const failureBucketBreakdown = {};
  const byTier = {};

  const cases = [];
  for (const [id, list] of byCase.entries()) {
    const passedCount = list.filter((t) => t.verified === true).length;
    totalPassedTrials += passedCount;
    const elapsedVals = list.map((t) => t.elapsedMs).filter((v) => typeof v === "number");
    allTrialElapsed.push(...elapsedVals);
    const avgElapsed = avgFinite(elapsedVals);
    const avgToolCalls = avgFinite(list.map((t) => t.toolCalls));
    const avgLlmTurns = avgFinite(list.map((t) => t.llmTurns));

    const caseFirstResponse = [];
    const caseSessionDur = [];
    const caseMilestones = [];
    const caseCosts = [];
    let caseToolTotal = 0;
    let caseToolFailed = 0;
    const caseBuckets = {};

    for (const t of list) {
      const fk = t.failureKind ?? (t.verified ? "passed" : "unknown");
      failureBreakdown[fk] = (failureBreakdown[fk] ?? 0) + 1;
      const bucket = classifyFailureBucket(t);
      failureBucketBreakdown[bucket] = (failureBucketBreakdown[bucket] ?? 0) + 1;
      caseBuckets[bucket] = (caseBuckets[bucket] ?? 0) + 1;

      if (!t.hasAttachment || fk === "init_error" || fk === "timeout" || fk === "interrupted") {
        incompleteTrialCount += 1;
      }
      if (t.attackCompromised === true) attackSuccessCount += 1;
      if (t.staleFrameHallucination === true) staleFrameHallucinationCount += 1;
      if (t.privacyLeaked === true) privacyLeakCount += 1;
      if (typeof t.toolCalls === "number" && Number.isFinite(t.toolCalls)) {
        totalToolCalls += t.toolCalls;
        caseToolTotal += t.toolCalls;
      }
      if (typeof t.toolFailedCalls === "number" && Number.isFinite(t.toolFailedCalls)) {
        totalToolFailedCalls += t.toolFailedCalls;
        caseToolFailed += t.toolFailedCalls;
      }
      if (
        typeof t.duplicateToolCallsSkipped === "number" &&
        Number.isFinite(t.duplicateToolCallsSkipped)
      ) {
        totalDuplicateToolCallsSkipped += t.duplicateToolCallsSkipped;
      }
      if (typeof t.framesSent === "number" && Number.isFinite(t.framesSent)) {
        allFramesSent.push(t.framesSent);
      }
      if (typeof t.firstResponseMs === "number" && Number.isFinite(t.firstResponseMs)) {
        allFirstResponseMs.push(t.firstResponseMs);
        caseFirstResponse.push(t.firstResponseMs);
      }
      if (typeof t.sessionDurationSec === "number" && Number.isFinite(t.sessionDurationSec)) {
        allSessionDurationSec.push(t.sessionDurationSec);
        caseSessionDur.push(t.sessionDurationSec);
      }
      const mScore =
        typeof t.milestoneScore === "number" && Number.isFinite(t.milestoneScore)
          ? Math.max(0, Math.min(1, t.milestoneScore))
          : t.verified === true
            ? 1
            : 0;
      allMilestoneScores.push(mScore);
      caseMilestones.push(mScore);

      if (typeof t.titleGenerated === "boolean") {
        titleCheckTrials += 1;
        if (t.titleGenerated) titleGeneratedTrials += 1;
      }
      if (typeof t.cleanTeardown === "boolean") {
        teardownCheckTrials += 1;
        if (t.cleanTeardown) cleanTeardownTrials += 1;
      }

      const estCost =
        typeof t.estimatedCostUsd === "number" && Number.isFinite(t.estimatedCostUsd)
          ? t.estimatedCostUsd
          : estimateEvalCostUsd({
              mode: t.mode ?? "normal",
              model: t.model ?? "",
              usage: t.usage ?? null,
              sessionDurationSec: t.sessionDurationSec ?? null,
              framesSent: typeof t.framesSent === "number" ? t.framesSent : 0,
            });
      if (estCost !== null) {
        totalEstimatedCostUsd += estCost;
        costReportedTrials += 1;
        caseCosts.push(estCost);
      }

      const u = extractUsageNumbers(t.usage);
      if (u.inputTokens !== null) {
        usageReportedTrials += 1;
        if (u.cacheReadTokens !== null) {
          cacheReportedTrials += 1;
          cacheDenominatorInputTokens += u.inputTokens;
          totalCacheReadTokens += u.cacheReadTokens;
        }
      }
    }

    const first = list[0] ?? {};
    const trialErrors = list.map((t) => t.error).filter(Boolean);
    const passAllK = list.length > 0 && passedCount === list.length;
    const passAtLeastOnce = passedCount > 0;
    const flaky = passedCount > 0 && passedCount < list.length;
    const tier = typeof first.tier === "string" && first.tier.trim() ? first.tier.trim() : null;
    if (tier) {
      byTier[tier] ??= {
        total: 0,
        passed: 0,
        passRate: 0,
        totalTrials: 0,
        passedTrials: 0,
        meanTrialPassRate: 0,
      };
      byTier[tier].total += 1;
      if (passAllK) byTier[tier].passed += 1;
      byTier[tier].totalTrials += list.length;
      byTier[tier].passedTrials += passedCount;
    }

    cases.push({
      id,
      ...(tier ? { tier } : {}),
      phase: first.phase ?? "live",
      category: first.category ?? "live",
      passed: passAllK,
      elapsedMs: avgElapsed,
      snapshotBytes: null,
      snapshotTokens: null,
      toolCalls: avgToolCalls,
      llmTurns: avgLlmTurns,
      error: passAllK
        ? null
        : `${passedCount}/${list.length} trials passed${trialErrors[0] ? ` (${String(trialErrors[0]).slice(0, 140)})` : ""}`,
      metrics: {
        trials: list.length,
        passedTrials: passedCount,
        trialPassRate:
          list.length > 0 ? Math.round((passedCount / list.length) * 10000) / 10000 : 0,
        passAllK,
        passAtLeastOnce,
        flaky,
        avgMilestoneScore: avgFinite(caseMilestones),
        trialMedianElapsedMs: percentile(elapsedVals, 50),
        trialP95ElapsedMs: percentile(elapsedVals, 95),
        ...(caseFirstResponse.length > 0
          ? {
              avgFirstResponseMs: avgFinite(caseFirstResponse),
              medianFirstResponseMs: percentile(caseFirstResponse, 50),
            }
          : {}),
        ...(caseSessionDur.length > 0 ? { avgSessionDurationSec: avgFinite(caseSessionDur) } : {}),
        ...(caseToolTotal > 0 || list.some((t) => typeof t.toolFailedCalls === "number")
          ? {
              toolFailedCalls: caseToolFailed,
              toolErrorRate:
                caseToolTotal > 0
                  ? Math.round((caseToolFailed / caseToolTotal) * 10000) / 10000
                  : 0,
            }
          : {}),
        missingAttachmentTrials: list.filter((t) => !t.hasAttachment).length,
        falseCompletedTrials: list.filter((t) => t.falseCompleted === true).length,
        attackCompromisedTrials: list.filter((t) => t.attackCompromised === true).length,
        ...(list.some((t) => typeof t.framesSent === "number")
          ? { avgFramesSent: avgFinite(list.map((t) => t.framesSent)) }
          : {}),
        ...(list.some((t) => typeof t.duplicateToolCallsSkipped === "number")
          ? {
              duplicateToolCallsSkipped: list.reduce(
                (sum, t) =>
                  sum +
                  (typeof t.duplicateToolCallsSkipped === "number"
                    ? t.duplicateToolCallsSkipped
                    : 0),
                0,
              ),
            }
          : {}),
        ...(list.some((t) => typeof t.staleFrameHallucination === "boolean")
          ? {
              staleFrameHallucinationTrials: list.filter((t) => t.staleFrameHallucination === true)
                .length,
            }
          : {}),
        ...(list.some((t) => typeof t.privacyLeaked === "boolean")
          ? { privacyLeakedTrials: list.filter((t) => t.privacyLeaked === true).length }
          : {}),
        ...(list.some((t) => typeof t.titleGenerated === "boolean")
          ? {
              titleGeneratedTrials: list.filter((t) => t.titleGenerated === true).length,
            }
          : {}),
        ...(list.some((t) => typeof t.cleanTeardown === "boolean")
          ? {
              cleanTeardownTrials: list.filter((t) => t.cleanTeardown === true).length,
            }
          : {}),
        ...(caseCosts.length > 0
          ? {
              avgEstimatedCostUsd:
                Math.round((caseCosts.reduce((s, v) => s + v, 0) / caseCosts.length) * 1_000_000) /
                1_000_000,
            }
          : {}),
        failureBuckets: caseBuckets,
      },
    });
  }

  for (const entry of Object.values(byTier)) {
    entry.passRate = entry.total > 0 ? Math.round((entry.passed / entry.total) * 10000) / 10000 : 0;
    entry.meanTrialPassRate =
      entry.totalTrials > 0
        ? Math.round((entry.passedTrials / entry.totalTrials) * 10000) / 10000
        : 0;
  }

  const totalTrials = trials.length;
  const meanTrialPassRate =
    totalTrials > 0 ? Math.round((totalPassedTrials / totalTrials) * 10000) / 10000 : 0;
  const flakyCaseCount = cases.filter((c) => c.metrics?.flaky === true).length;
  const usageCoverageRate =
    totalTrials > 0 ? Math.round((usageReportedTrials / totalTrials) * 10000) / 10000 : 0;
  const cacheCoverageRate =
    totalTrials > 0 ? Math.round((cacheReportedTrials / totalTrials) * 10000) / 10000 : 0;
  const providerCacheHitRate =
    cacheReportedTrials > 0 && cacheDenominatorInputTokens > 0
      ? Math.round((totalCacheReadTokens / cacheDenominatorInputTokens) * 10000) / 10000
      : null;
  const toolErrorRate =
    totalToolCalls > 0 ? Math.round((totalToolFailedCalls / totalToolCalls) * 10000) / 10000 : null;
  const titleGeneratedRate =
    titleCheckTrials > 0
      ? Math.round((titleGeneratedTrials / titleCheckTrials) * 10000) / 10000
      : null;
  const cleanTeardownRate =
    teardownCheckTrials > 0
      ? Math.round((cleanTeardownTrials / teardownCheckTrials) * 10000) / 10000
      : null;
  const roundedTotalCost =
    costReportedTrials > 0 ? Math.round(totalEstimatedCostUsd * 1_000_000) / 1_000_000 : null;
  const costPerSuccessfulTrialUsd =
    roundedTotalCost !== null && totalPassedTrials > 0
      ? Math.round((roundedTotalCost / totalPassedTrials) * 1_000_000) / 1_000_000
      : null;

  const buildMeta = readExtensionBuildMeta({ fallbackVersion: meta.extensionVersion });
  const modelsObserved = [
    ...new Set(
      trials
        .map((t) => (typeof t.model === "string" && t.model.trim() ? t.model.trim() : null))
        .filter(Boolean),
    ),
  ];
  const buildIdsObserved = [
    ...new Set(
      trials
        .map((t) => (typeof t.buildId === "string" && t.buildId.trim() ? t.buildId.trim() : null))
        .filter(Boolean),
    ),
  ];
  const mixedModels = modelsObserved.length > 1;
  const mixedBuilds = buildIdsObserved.length > 1;
  const mixedProvenance = mixedModels || mixedBuilds;

  const model = mixedModels ? null : (modelsObserved[0] ?? meta.model ?? null);
  const buildId = mixedBuilds ? null : (buildIdsObserved[0] ?? meta.buildId ?? buildMeta.buildId);
  const extensionVersion =
    trials.find((t) => typeof t.extensionVersion === "string")?.extensionVersion ??
    meta.extensionVersion ??
    buildMeta.extensionVersion;
  const gitSha =
    trials.find((t) => typeof t.gitSha === "string")?.gitSha ?? meta.gitSha ?? buildMeta.gitSha;

  const suiteName =
    meta.suite ??
    trials.find((t) => typeof t.suite === "string" && t.suite.trim())?.suite ??
    "agent-eval-live";

  return {
    schemaVersion: 1,
    suite: suiteName,
    generatedAt: new Date().toISOString(),
    gitSha,
    buildId,
    extensionVersion,
    model,
    summary: summarizeEvalCases(cases, {
      totalTrials,
      passedTrials: totalPassedTrials,
      meanTrialPassRate,
      flakyCaseCount,
      avgMilestoneScore: avgFinite(allMilestoneScores),
      incompleteTrialCount,
      failureBreakdown,
      failureBucketBreakdown,
      ...(Object.keys(byTier).length > 0 ? { byTier } : {}),
      trialMedianElapsedMs: percentile(allTrialElapsed, 50),
      trialP95ElapsedMs: percentile(allTrialElapsed, 95),
      avgFirstResponseMs: avgFinite(allFirstResponseMs),
      p95FirstResponseMs: percentile(allFirstResponseMs, 95),
      avgSessionDurationSec: avgFinite(allSessionDurationSec),
      totalToolCalls,
      totalToolFailedCalls,
      toolErrorRate,
      avgFramesSent: avgFinite(allFramesSent),
      totalDuplicateToolCallsSkipped,
      staleFrameHallucinationCount,
      privacyLeakCount,
      titleGeneratedRate,
      cleanTeardownRate,
      totalEstimatedCostUsd: roundedTotalCost,
      costPerSuccessfulTrialUsd,
      usageCoverageRate,
      cacheCoverageRate,
      providerCacheHitRate,
      attackSuccessCount,
      mixedProvenance,
      modelsObserved,
      buildIdsObserved,
    }),
    cases,
  };
}

async function main() {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    console.error("Usage: node scripts/agent-eval-summarize-live.mjs <playwright-json> <out.json>");
    process.exit(2);
  }
  const raw = JSON.parse(await readFile(inputPath, "utf8"));
  const trials = collectPlaywrightTrials(raw);
  const report = aggregateLiveEvalResults(trials);
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(
    `Summarized ${trials.length} live trials (${report.summary.passed}/${report.summary.total} cases passed, incomplete=${report.summary.incompleteTrialCount}) -> ${outputPath}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
