import assert from "node:assert/strict";
import test from "node:test";
import {
  compareEvalReports,
  formatComparisonMarkdown,
  summarizeEvalCases,
  validateEvalReport,
} from "./agent-eval-compare.mjs";

function makeReport(cases, extra = {}) {
  return {
    schemaVersion: 1,
    suite: "browser-control-bench",
    gitSha: "aaaa1111",
    buildId: "build_a",
    extensionVersion: "0.97.8",
    model: null,
    summary: summarizeEvalCases(cases),
    cases,
    ...extra,
  };
}

test("summarizeEvalCases computes pass rate, phase breakdown, and percentiles", () => {
  const summary = summarizeEvalCases([
    {
      id: "a",
      phase: "P0",
      passed: true,
      elapsedMs: 100,
      snapshotBytes: 400,
      snapshotTokens: 100,
      toolCalls: 2,
      llmTurns: 2,
    },
    {
      id: "b",
      phase: "P0",
      passed: false,
      elapsedMs: 500,
      snapshotBytes: 800,
      snapshotTokens: 200,
      toolCalls: 4,
      llmTurns: 4,
    },
    {
      id: "c",
      phase: "P1",
      passed: true,
      elapsedMs: 300,
      snapshotBytes: 600,
      snapshotTokens: 150,
      toolCalls: 3,
      llmTurns: 3,
    },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.passed, 2);
  assert.equal(summary.passRate, 0.6667);
  assert.equal(summary.medianElapsedMs, 300);
  assert.equal(summary.p95ElapsedMs, 500);
  assert.equal(summary.byPhase.P0.passRate, 0.5);
  assert.equal(summary.byPhase.P1.passRate, 1);
});

test("compareEvalReports tracks fixed, regressed, and metric deltas", () => {
  const base = makeReport([
    { id: "a", phase: "P0", passed: false, elapsedMs: 1000, snapshotTokens: 200, toolCalls: 4 },
    { id: "b", phase: "P0", passed: true, elapsedMs: 500, snapshotTokens: 100, toolCalls: 2 },
  ]);
  const cand = makeReport(
    [
      { id: "a", phase: "P0", passed: true, elapsedMs: 600, snapshotTokens: 120, toolCalls: 2 },
      { id: "b", phase: "P0", passed: false, elapsedMs: 700, snapshotTokens: 110, toolCalls: 3 },
    ],
    { gitSha: "bbbb2222", buildId: "build_b", extensionVersion: "0.97.9" },
  );

  const diff = compareEvalReports(base, cand);
  assert.deepEqual(diff.fixed, ["a"]);
  assert.deepEqual(diff.regressed, ["b"]);
  assert.equal(diff.eligibleForGate, false);
  assert.ok(diff.gateFailures.some((f) => f.code === "REGRESSED_CASE" && f.caseId === "b"));
  const md = formatComparisonMarkdown(diff);
  assert.ok(md.includes("REGRESSED"));
  assert.ok(md.includes("FIXED"));
});

test("negative probes: rejects empty candidate, removed PASS, newly added FAIL, duplicate IDs, and model mismatch", () => {
  const base = makeReport([
    { id: "keep_pass", phase: "P0", passed: true, elapsedMs: 100 },
    { id: "known_fail", phase: "P0", passed: false, elapsedMs: 200 },
  ]);

  // 1. Empty candidate must FAIL gate
  const emptyDiff = compareEvalReports(base, makeReport([]));
  assert.equal(emptyDiff.eligibleForGate, false);
  assert.ok(emptyDiff.gateFailures.some((f) => f.code === "EMPTY_CANDIDATE"));
  assert.ok(emptyDiff.gateFailures.some((f) => f.code === "REMOVED_PASSING_CASE"));

  // 2. Removed baseline PASS case must FAIL gate unless explicitly in allowRemoved
  const missingPassDiff = compareEvalReports(
    base,
    makeReport([{ id: "known_fail", phase: "P0", passed: false, elapsedMs: 180 }]),
  );
  assert.equal(missingPassDiff.eligibleForGate, false);
  assert.ok(missingPassDiff.gateFailures.some((f) => f.code === "REMOVED_PASSING_CASE"));

  // Explicit allowRemoved permits intentional removal
  const allowedDiff = compareEvalReports(
    base,
    makeReport([{ id: "known_fail", phase: "P0", passed: false, elapsedMs: 180 }]),
    { allowRemoved: ["keep_pass"] },
  );
  assert.equal(allowedDiff.eligibleForGate, true);

  // 3. Newly added FAIL case must FAIL gate by default
  const newFailDiff = compareEvalReports(
    base,
    makeReport([
      { id: "keep_pass", phase: "P0", passed: true, elapsedMs: 100 },
      { id: "known_fail", phase: "P0", passed: false, elapsedMs: 200 },
      { id: "new_broken", phase: "P1", passed: false, elapsedMs: 300 },
    ]),
  );
  assert.equal(newFailDiff.eligibleForGate, false);
  assert.ok(newFailDiff.gateFailures.some((f) => f.code === "NEW_FAILING_CASE"));

  // 4. Claimed fix that didn't actually pass must FAIL gate
  const fakeFixDiff = compareEvalReports(base, base, { expectFixed: ["known_fail"] });
  assert.equal(fakeFixDiff.eligibleForGate, false);
  assert.ok(fakeFixDiff.gateFailures.some((f) => f.code === "CLAIMED_FIX_NOT_PASSED"));

  // 5. Model mismatch must FAIL gate
  const modelMismatchDiff = compareEvalReports(
    makeReport([{ id: "keep_pass", phase: "P0", passed: true, elapsedMs: 100 }], {
      model: "gpt-5",
    }),
    makeReport([{ id: "keep_pass", phase: "P0", passed: true, elapsedMs: 100 }], {
      model: "claude-4",
    }),
  );
  assert.equal(modelMismatchDiff.eligibleForGate, false);
  assert.ok(modelMismatchDiff.gateFailures.some((f) => f.code === "MODEL_MISMATCH"));

  // 6. Duplicate case IDs & wrong schemaVersion must throw
  assert.throws(
    () =>
      validateEvalReport(
        makeReport([
          { id: "dup", phase: "P0", passed: true },
          { id: "dup", phase: "P0", passed: false },
        ]),
      ),
    /duplicate case id/i,
  );
  assert.throws(
    () => validateEvalReport({ schemaVersion: 2, suite: "x", cases: [] }),
    /schemaVersion=1/i,
  );

  // 7. Fewer trials in candidate (3 -> 1) MUST FAIL gate
  const fewerTrialsDiff = compareEvalReports(
    makeReport([{ id: "c1", phase: "live", passed: true, metrics: { trials: 3 } }], {
      suite: "agent-eval-live",
      model: "gpt-5",
    }),
    makeReport([{ id: "c1", phase: "live", passed: true, metrics: { trials: 1 } }], {
      suite: "agent-eval-live",
      model: "gpt-5",
    }),
  );
  assert.equal(fewerTrialsDiff.eligibleForGate, false);
  assert.ok(fewerTrialsDiff.gateFailures.some((f) => f.code === "INSUFFICIENT_TRIALS"));

  // 8. Missing candidate buildId / model MUST FAIL gate
  const missingProvDiff = compareEvalReports(
    makeReport([{ id: "c1", phase: "live", passed: true }], {
      suite: "agent-eval-live",
      model: "gpt-5",
      buildId: "build_1",
    }),
    makeReport([{ id: "c1", phase: "live", passed: true }], {
      suite: "agent-eval-live",
      model: null,
      buildId: null,
    }),
  );
  assert.equal(missingProvDiff.eligibleForGate, false);
  assert.ok(missingProvDiff.gateFailures.some((f) => f.code === "MISSING_CANDIDATE_BUILD_ID"));
  assert.ok(missingProvDiff.gateFailures.some((f) => f.code === "MISSING_CANDIDATE_MODEL"));

  // 9. Mixed provenance report MUST FAIL gate
  const mixedProvDiff = compareEvalReports(
    makeReport([{ id: "c1", phase: "live", passed: true }], {
      suite: "agent-eval-live",
      model: "gpt-5",
    }),
    makeReport([{ id: "c1", phase: "live", passed: true }], {
      suite: "agent-eval-live",
      model: "gpt-5",
      summary: { mixedProvenance: true },
    }),
  );
  assert.equal(mixedProvDiff.eligibleForGate, false);
  assert.ok(mixedProvDiff.gateFailures.some((f) => f.code === "MIXED_PROVENANCE"));
});
