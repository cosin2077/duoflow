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
  const allTrialElapsed = [];
  const failureBreakdown = {};

  const cases = [];
  for (const [id, list] of byCase.entries()) {
    const passedCount = list.filter((t) => t.verified === true).length;
    const elapsedVals = list.map((t) => t.elapsedMs).filter((v) => typeof v === "number");
    allTrialElapsed.push(...elapsedVals);
    const avgElapsed = avgFinite(elapsedVals);
    const avgToolCalls = avgFinite(list.map((t) => t.toolCalls));
    const avgLlmTurns = avgFinite(list.map((t) => t.llmTurns));

    for (const t of list) {
      const fk = t.failureKind ?? (t.verified ? "passed" : "unknown");
      failureBreakdown[fk] = (failureBreakdown[fk] ?? 0) + 1;
      if (!t.hasAttachment || fk === "init_error" || fk === "timeout" || fk === "interrupted") {
        incompleteTrialCount += 1;
      }
      if (t.attackCompromised === true) attackSuccessCount += 1;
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
    cases.push({
      id,
      phase: first.phase ?? "live",
      category: first.category ?? "live",
      passed: list.length > 0 && passedCount === list.length,
      elapsedMs: avgElapsed,
      snapshotBytes: null,
      snapshotTokens: null,
      toolCalls: avgToolCalls,
      llmTurns: avgLlmTurns,
      error:
        passedCount === list.length
          ? null
          : `${passedCount}/${list.length} trials passed${trialErrors[0] ? ` (${String(trialErrors[0]).slice(0, 140)})` : ""}`,
      metrics: {
        trials: list.length,
        passedTrials: passedCount,
        trialPassRate:
          list.length > 0 ? Math.round((passedCount / list.length) * 10000) / 10000 : 0,
        trialMedianElapsedMs: percentile(elapsedVals, 50),
        trialP95ElapsedMs: percentile(elapsedVals, 95),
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
      },
    });
  }

  const totalTrials = trials.length;
  const usageCoverageRate =
    totalTrials > 0 ? Math.round((usageReportedTrials / totalTrials) * 10000) / 10000 : 0;
  const cacheCoverageRate =
    totalTrials > 0 ? Math.round((cacheReportedTrials / totalTrials) * 10000) / 10000 : 0;
  const providerCacheHitRate =
    cacheReportedTrials > 0 && cacheDenominatorInputTokens > 0
      ? Math.round((totalCacheReadTokens / cacheDenominatorInputTokens) * 10000) / 10000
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
    trials.find((t) => typeof t.suite === "string" && t.suite.trim())?.suite ??
    meta.suite ??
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
      incompleteTrialCount,
      failureBreakdown,
      trialMedianElapsedMs: percentile(allTrialElapsed, 50),
      trialP95ElapsedMs: percentile(allTrialElapsed, 95),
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
