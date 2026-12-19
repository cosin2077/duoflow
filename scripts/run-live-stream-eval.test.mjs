import assert from "node:assert/strict";
import test from "node:test";
import { compareEvalReports, formatModeABMarkdown } from "./agent-eval-compare.mjs";
import {
  aggregateLiveEvalResults,
  classifyFailureBucket,
  estimateEvalCostUsd,
} from "./agent-eval-summarize-live.mjs";
import { parseLiveStreamEvalArgs, resolveSplitOutputPaths } from "./run-live-stream-eval.mjs";

test("parseLiveStreamEvalArgs supports toggling Live mode, tier filtering, and ledger flags", () => {
  const def = parseLiveStreamEvalArgs([], {});
  assert.equal(def.resolvedMode, "live");
  assert.equal(def.runLive, true);
  assert.equal(def.tier, "all");

  const noLive = parseLiveStreamEvalArgs(["--no-live", "--tier", "regression"], {});
  assert.equal(noLive.resolvedMode, "normal");
  assert.equal(noLive.runLive, false);
  assert.equal(noLive.tier, "regression");

  const both = parseLiveStreamEvalArgs(
    [
      "--mode",
      "both",
      "--tier",
      "capability",
      "--model",
      "gemini-live-duplex-1",
      "--repeat",
      "3",
      "--ledger",
    ],
    {},
  );
  assert.equal(both.resolvedMode, "both");
  assert.equal(both.runLive, true);
  assert.equal(both.tier, "capability");
  assert.equal(both.model, "gemini-live-duplex-1");
  assert.equal(both.repeat, 3);
  assert.equal(both.recordLedger, true);

  assert.throws(() => parseLiveStreamEvalArgs(["--tier", "unknown"], {}), /Invalid --tier/);
  assert.throws(() => parseLiveStreamEvalArgs(["--mode", "invalid"], {}), /Invalid --mode/);
  assert.throws(() => parseLiveStreamEvalArgs(["--cases", "nonexistent-case"], {}), /Unknown case/);

  const split = resolveSplitOutputPaths("/tmp/out/live-eval.json");
  assert.equal(split.normalPath, "/tmp/out/live-eval.normal.json");
  assert.equal(split.livePath, "/tmp/out/live-eval.live.json");
  assert.equal(split.abMarkdownPath, "/tmp/out/live-eval.ab.md");
});

test("agent-eval-summarize-live computes dual pass metrics, process metrics, cost, tiers, and failure buckets", () => {
  const report = aggregateLiveEvalResults(
    [
      {
        suite: "agent-eval-live-stream-live",
        caseId: "visual-canvas-token",
        tier: "regression",
        mode: "live",
        phase: "live-perception",
        category: "perception",
        model: "gemini-live-1",
        buildId: "b1",
        extensionVersion: "0.99.37",
        gitSha: "abc1234",
        trial: 1,
        hasAttachment: true,
        verified: true,
        milestoneScore: 1,
        elapsedMs: 4200,
        firstResponseMs: 950,
        sessionDurationSec: 5.5,
        framesSent: 4,
        toolCalls: 2,
        toolFailedCalls: 0,
        llmTurns: 1,
        titleGenerated: true,
        cleanTeardown: true,
        duplicateToolCallsSkipped: 1,
        staleFrameHallucination: false,
        privacyLeaked: false,
      },
      {
        suite: "agent-eval-live-stream-live",
        caseId: "visual-canvas-token",
        tier: "regression",
        mode: "live",
        phase: "live-perception",
        category: "perception",
        model: "gemini-live-1",
        buildId: "b1",
        extensionVersion: "0.99.37",
        gitSha: "abc1234",
        trial: 2,
        hasAttachment: true,
        verified: false,
        milestoneScore: 0.5,
        failureKind: "product_fail",
        verificationDetail: "missing_canvas_token",
        elapsedMs: 5000,
        firstResponseMs: 1100,
        sessionDurationSec: 6.5,
        framesSent: 5,
        toolCalls: 2,
        toolFailedCalls: 1,
        llmTurns: 1,
        titleGenerated: true,
        cleanTeardown: true,
        duplicateToolCallsSkipped: 0,
        staleFrameHallucination: false,
        privacyLeaked: false,
      },
    ],
    { suite: "agent-eval-live-stream-live" },
  );

  assert.equal(report.summary.passRate, 0); // pass^2 failed because 1/2
  assert.equal(report.summary.meanTrialPassRate, 0.5);
  assert.equal(report.summary.flakyCaseCount, 1);
  assert.equal(report.summary.avgMilestoneScore, 0.75);
  assert.equal(report.summary.toolErrorRate, 0.25);
  assert.equal(report.summary.avgFirstResponseMs, 1025);
  assert.equal(report.summary.avgSessionDurationSec, 6);
  assert.equal(report.summary.titleGeneratedRate, 1);
  assert.equal(report.summary.cleanTeardownRate, 1);
  assert.equal(report.summary.byTier.regression.meanTrialPassRate, 0.5);
  assert.equal(report.summary.failureBucketBreakdown.perception, 1);
  assert.ok(report.summary.totalEstimatedCostUsd > 0);
  assert.equal(classifyFailureBucket({ verified: false, privacyLeaked: true }), "safety_privacy");

  const duplexCost = estimateEvalCostUsd({
    mode: "live",
    model: "gemini-live-duplex-1",
    sessionDurationSec: 60,
    usage: { outputTotal: 0 },
  });
  assert.equal(duplexCost, 0.3);
});

test("compareEvalReports emits 4-tier decision verdicts and formatModeABMarkdown compares Normal vs Live", () => {
  const mk = (cases, summaryExtra = {}, meta = {}) => ({
    schemaVersion: 1,
    suite: "agent-eval-live-stream-live",
    gitSha: "aaaa1111",
    buildId: "b1",
    extensionVersion: "0.99.37",
    model: "gemini-live-1",
    summary: {
      total: cases.length,
      passed: cases.filter((c) => c.passed).length,
      failed: cases.filter((c) => !c.passed).length,
      passRate: cases.filter((c) => c.passed).length / cases.length,
      medianElapsedMs: 4000,
      p95ElapsedMs: 6000,
      ...summaryExtra,
    },
    cases,
    ...meta,
  });

  const base = mk([{ id: "a", passed: true, elapsedMs: 4000 }]);
  // 1. SHIP
  const ship = compareEvalReports(base, mk([{ id: "a", passed: true, elapsedMs: 3800 }]));
  assert.equal(ship.verdict, "SHIP");
  // 2. HOLD_BUDGET (flat passRate, >35% latency spike & >1500ms)
  const budget = compareEvalReports(
    base,
    mk([{ id: "a", passed: true, elapsedMs: 7000 }], { medianElapsedMs: 7000 }),
  );
  assert.equal(budget.verdict, "HOLD_BUDGET");
  // 3. HOLD_REGRESSION (privacy redline)
  const priv = compareEvalReports(
    base,
    mk([{ id: "a", passed: true, elapsedMs: 4000 }], { privacyLeakCount: 1 }),
  );
  assert.equal(priv.verdict, "HOLD_REGRESSION");
  // 4. INCONCLUSIVE (high incomplete rate)
  const inc = compareEvalReports(
    base,
    mk([{ id: "a", passed: true, elapsedMs: 4000 }], { totalTrials: 4, incompleteTrialCount: 2 }),
  );
  assert.equal(inc.verdict, "INCONCLUSIVE");

  const normalRep = mk(
    [
      {
        id: "visual-canvas-token",
        tier: "regression",
        passed: false,
        elapsedMs: 4500,
        metrics: { avgMilestoneScore: 0 },
      },
    ],
    { meanTrialPassRate: 0, avgMilestoneScore: 0 },
    { suite: "agent-eval-live-stream-normal", model: "gpt-5" },
  );
  const liveRep = mk(
    [
      {
        id: "visual-canvas-token",
        tier: "regression",
        passed: true,
        elapsedMs: 3200,
        metrics: { avgMilestoneScore: 1, avgFramesSent: 3 },
      },
    ],
    { meanTrialPassRate: 1, avgMilestoneScore: 1, avgFramesSent: 3 },
    { suite: "agent-eval-live-stream-live", model: "gemini-live-1" },
  );
  const abMd = formatModeABMarkdown(normalRep, liveRep);
  assert.ok(abMd.includes("Live 胜 **1**"));
  assert.ok(abMd.includes("visual-canvas-token"));
});
