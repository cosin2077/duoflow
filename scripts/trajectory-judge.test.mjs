import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTrajectoryData } from "./trajectory-eval-adapter.mjs";
import {
  aggregateJudgeResults,
  createBlindJudgePackets,
  formatJudgeReportMarkdown,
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

test("aggregateJudgeResults detects position bias when swapped passes pick opposite winners", () => {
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

  assert.equal(report.positionBiasDetected, true);
  assert.equal(report.verdict, "TIE_POSITION_BIASED");
});
