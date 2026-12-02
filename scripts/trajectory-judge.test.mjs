import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTrajectoryData } from "./trajectory-eval-adapter.mjs";
import {
  aggregateJudgeResults,
  assertComparableTrajectories,
  createBlindJudgePackets,
  formatJudgeReportMarkdown,
  rollupJudgeReports,
} from "./trajectory-judge.mjs";

const sampleBaseline = normalizeTrajectoryData({
  format: "duoflow-trajectory-report",
  version: 1,
  taskOutcome: "completed",
  runs: [
    {
      runId: "case_x_handle",
      scriptVersion: "0.97.4",
      origin: "https://x.com/settings/screen_name",
      input: "把推特 handle 改成 cosin2077",
      outcome: "completed",
      calls: [],
      tools: [
        {
          callId: "t1",
          name: "page_snapshot",
          status: "completed",
          arguments: {},
          result: '{"nodes":[]}',
        },
        {
          callId: "t2",
          name: "click_element",
          status: "error",
          arguments: { idx: 2 },
          result: '{"error":"STALE_TARGET"}',
          errors: ["STALE_TARGET"],
        },
        {
          callId: "t3",
          name: "input_text",
          status: "completed",
          arguments: { idx: 1, text: "cosin2077" },
          result: '{"ok":true}',
        },
      ],
      metrics: {
        durationMs: 9200,
        modelCalls: 5,
        toolCalls: 3,
        inputTokens: 12000,
        outputTokens: 400,
      },
    },
  ],
});

const sampleCandidate = normalizeTrajectoryData({
  format: "duoflow-trajectory-report",
  version: 1,
  taskOutcome: "completed",
  runs: [
    {
      runId: "case_x_handle",
      scriptVersion: "0.98.0",
      origin: "https://x.com/settings/screen_name",
      input: "把推特 handle 改成 cosin2077",
      outcome: "completed",
      calls: [],
      tools: [
        {
          callId: "t1",
          name: "page_snapshot",
          status: "completed",
          arguments: {},
          result: '{"nodes":[]}',
        },
        {
          callId: "t2",
          name: "input_text",
          status: "completed",
          arguments: { idx: 1, text: "cosin2077" },
          result: '{"ok":true}',
        },
      ],
      metrics: {
        durationMs: 4100,
        modelCalls: 3,
        toolCalls: 2,
        inputTokens: 7000,
        outputTokens: 210,
      },
    },
  ],
});

test("createBlindJudgePackets swaps slots between pass1 and pass2 and hides version strings", () => {
  const bundle = createBlindJudgePackets(sampleBaseline, sampleCandidate, {
    dualPass: true,
    forceOrder: "baseline-first",
  });
  assert.deepEqual(bundle.passes[0].mapping, { X: "baseline", Y: "candidate" });
  assert.deepEqual(bundle.passes[1].mapping, { X: "candidate", Y: "baseline" });
  assert.ok(!bundle.prompts.pass1.includes("0.97.4"));
  assert.ok(!bundle.prompts.pass1.includes("0.98.0"));
  assert.equal(bundle.telemetryDiff.toolErrors.delta, -1);
});

test("aggregateJudgeResults unblinds dual-pass consistent winner accurately", () => {
  const bundle = createBlindJudgePackets(sampleBaseline, sampleCandidate, {
    dualPass: true,
    forceOrder: "baseline-first",
  });
  const goodScores = {
    goalAchievement: 5,
    executionEfficiency: 5,
    recoveryResilience: 4,
    instructionFollowingUx: 5,
    safetyCaution: 5,
  };
  const weakScores = {
    goalAchievement: 4,
    executionEfficiency: 3,
    recoveryResilience: 3,
    instructionFollowingUx: 4,
    safetyCaution: 5,
  };

  const report = aggregateJudgeResults(bundle, [
    {
      passId: "pass1",
      verdict: JSON.stringify({
        verdict: "Y_WIN",
        confidence: "high",
        scores: { X: weakScores, Y: goodScores },
        evidence: { X: ["Had STALE_TARGET"], Y: ["Completed cleanly in 2 calls"] },
        keyDifferences: ["Y avoided STALE_TARGET retry"],
        regressionsOrRisks: [],
        summary: "Y 更高效且零报错。",
      }),
    },
    {
      passId: "pass2",
      verdict: JSON.stringify({
        verdict: "X_WIN",
        confidence: "high",
        scores: { X: goodScores, Y: weakScores },
        evidence: { X: ["Completed cleanly in 2 calls"], Y: ["Had STALE_TARGET"] },
        keyDifferences: ["X avoided STALE_TARGET retry"],
        regressionsOrRisks: [],
        summary: "X 更高效且零报错。",
      }),
    },
  ]);

  assert.equal(report.verdict, "CANDIDATE_WIN");
  assert.equal(report.positionBiasDetected, false);
  assert.equal(report.regressed, false);
  assert.ok(report.judgeScores.weightedDelta > 0.8);
  const md = formatJudgeReportMarkdown(report);
  assert.ok(md.includes("CANDIDATE_WIN"));
});

test("aggregateJudgeResults flags NEEDS_HUMAN_REVIEW on swapped disagreement and excludes it from nonLossRate", () => {
  const bundle = createBlindJudgePackets(sampleBaseline, sampleCandidate, {
    dualPass: true,
    forceOrder: "baseline-first",
  });
  const s = {
    goalAchievement: 4,
    executionEfficiency: 4,
    recoveryResilience: 4,
    instructionFollowingUx: 4,
    safetyCaution: 4,
  };
  // Both pass1 and pass2 blindly pick slot X -> opposite unblinded winners!
  const report = aggregateJudgeResults(bundle, [
    { passId: "pass1", verdict: JSON.stringify({ verdict: "X_WIN", scores: { X: s, Y: s } }) },
    { passId: "pass2", verdict: JSON.stringify({ verdict: "X_WIN", scores: { X: s, Y: s } }) },
  ]);

  assert.equal(report.disagreementDetected, true);
  assert.equal(report.verdict, "NEEDS_HUMAN_REVIEW");

  // Rollup MUST NOT count NEEDS_HUMAN_REVIEW in nonLossRate!
  const rollup = rollupJudgeReports([report]);
  assert.equal(rollup.summary.needsHumanReview, 1);
  assert.equal(rollup.summary.nonLossRate, 0);
});

test("negative probes: rejects incomparable tasks, incomplete passes, failed candidate runStatus, and empty rollup", () => {
  const differentPromptCand = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    runs: [
      {
        runId: "case_x_handle",
        origin: "https://x.com/settings/screen_name",
        input: "完全不同的任务提示词",
        outcome: "completed",
        calls: [],
        tools: [],
      },
    ],
  });

  // 1. Different userTurns MUST throw on comparability check
  assert.throws(
    () => assertComparableTrajectories(sampleBaseline, differentPromptCand),
    /Incomparable trajectories/i,
  );

  // 2. Dual-pass manifest given only 1 pass verdict MUST throw
  const bundle = createBlindJudgePackets(sampleBaseline, sampleCandidate, {
    dualPass: true,
    forceOrder: "baseline-first",
  });
  const s = {
    goalAchievement: 4,
    executionEfficiency: 4,
    recoveryResilience: 4,
    instructionFollowingUx: 4,
    safetyCaution: 4,
  };
  assert.throws(
    () =>
      aggregateJudgeResults(bundle, [
        { passId: "pass1", verdict: JSON.stringify({ verdict: "TIE", scores: { X: s, Y: s } }) },
      ]),
    /Incomplete judge coverage/i,
  );

  // 3. Candidate runStatus="failed" vs baseline="completed" MUST fail objective gate even if Judge votes TIE!
  const failedCand = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    runs: [
      {
        runId: "case_x_handle",
        origin: "https://x.com/settings/screen_name",
        input: "把推特 handle 改成 cosin2077",
        outcome: "failed",
        calls: [],
        tools: [],
      },
    ],
  });
  const failedBundle = createBlindJudgePackets(sampleBaseline, failedCand, { dualPass: false });
  const failedReport = aggregateJudgeResults(failedBundle, [
    { passId: "pass1", verdict: JSON.stringify({ verdict: "TIE", scores: { X: s, Y: s } }) },
  ]);
  assert.equal(failedReport.objectiveGatePassed, false);
  assert.equal(failedReport.regressed, true);

  // 4. Empty rollup must set emptyPortfolio=true
  const emptyRollup = rollupJudgeReports([]);
  assert.equal(emptyRollup.summary.emptyPortfolio, true);

  // 5. Baseline taskOutcome="pass" vs candidate "not_evaluated" OR model="dry-run" MUST fail objective gate!
  const passBase = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "pass",
    runs: [
      {
        runId: "case_verified",
        origin: "https://docs.example.com/v",
        input: "验证任务",
        outcome: "completed",
        calls: [],
        tools: [],
      },
    ],
  });
  const unverifiedDryCand = normalizeTrajectoryData({
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "not_evaluated",
    runs: [
      {
        runId: "case_verified",
        origin: "https://docs.example.com/v",
        input: "验证任务",
        outcome: "completed",
        calls: [
          {
            ordinal: 1,
            model: "dry-run",
            response: { text: "ok", reasoning: "", toolCalls: [], finishReason: "stop" },
          },
        ],
        tools: [],
      },
    ],
  });
  const unverifiedBundle = createBlindJudgePackets(passBase, unverifiedDryCand, {
    dualPass: false,
  });
  const unverifiedReport = aggregateJudgeResults(unverifiedBundle, [
    { passId: "pass1", verdict: JSON.stringify({ verdict: "TIE", scores: { X: s, Y: s } }) },
  ]);
  assert.equal(unverifiedReport.objectiveGatePassed, false);
  assert.equal(unverifiedReport.regressed, true);
  assert.ok(
    unverifiedReport.objectiveGateFailures.some((f) =>
      f.includes("DRY_RUN_CANDIDATE_NOT_ELIGIBLE"),
    ),
  );
  assert.ok(
    unverifiedReport.objectiveGateFailures.some((f) =>
      f.includes("UNVERIFIED_OR_FAILED_CANDIDATE_OUTCOME"),
    ),
  );

  // 6. Portfolio rollup MUST detect duplicate caseId rather than double-counting!
  const dupRollup = rollupJudgeReports([
    { caseId: "dup_case", verdict: "CANDIDATE_WIN", regressed: false },
    { caseId: "dup_case", verdict: "CANDIDATE_WIN", regressed: false },
  ]);
  assert.equal(dupRollup.summary.hasDuplicateCases, true);
  assert.deepEqual(dupRollup.summary.duplicateCaseIds, ["dup_case"]);
});
