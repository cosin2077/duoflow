import assert from "node:assert/strict";
import test from "node:test";
import {
  compareEvalReports,
  formatComparisonMarkdown,
  summarizeEvalCases,
} from "./agent-eval-compare.mjs";

test("summarizeEvalCases computes pass rate, phase breakdown, and percentiles", () => {
  const summary = summarizeEvalCases([
    {
      id: "a",
      phase: "P0",
      passed: true,
      elapsedMs: 100,
      snapshotBytes: 2000,
      snapshotTokens: 500,
      toolCalls: 2,
    },
    {
      id: "b",
      phase: "P0",
      passed: false,
      elapsedMs: 300,
      snapshotBytes: 6000,
      snapshotTokens: 1500,
      toolCalls: 4,
    },
    {
      id: "c",
      phase: "P1",
      passed: true,
      elapsedMs: 200,
      snapshotBytes: 4000,
      snapshotTokens: 1000,
      toolCalls: 2,
    },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.passed, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.medianElapsedMs, 200);
  assert.equal(summary.avgSnapshotTokens, 1000);
  assert.equal(summary.byPhase.P0.passed, 1);
  assert.equal(summary.byPhase.P0.total, 2);
  assert.equal(summary.byPhase.P1.passRate, 1);
});

test("compareEvalReports tracks fixed, regressed, and metric deltas", () => {
  const baseline = {
    schemaVersion: 1,
    suite: "browser-control-bench",
    gitSha: "aaa",
    extensionVersion: "0.97.4",
    summary: summarizeEvalCases([
      { id: "c1", phase: "P0", passed: false, elapsedMs: 500, snapshotTokens: 2000, toolCalls: 4 },
      { id: "c2", phase: "P0", passed: true, elapsedMs: 200, snapshotTokens: 1000, toolCalls: 2 },
    ]),
    cases: [
      { id: "c1", phase: "P0", passed: false, elapsedMs: 500, snapshotTokens: 2000, toolCalls: 4 },
      { id: "c2", phase: "P0", passed: true, elapsedMs: 200, snapshotTokens: 1000, toolCalls: 2 },
    ],
  };
  const candidate = {
    schemaVersion: 1,
    suite: "browser-control-bench",
    gitSha: "bbb",
    extensionVersion: "0.98.0",
    summary: summarizeEvalCases([
      { id: "c1", phase: "P0", passed: true, elapsedMs: 180, snapshotTokens: 700, toolCalls: 2 },
      { id: "c2", phase: "P0", passed: false, elapsedMs: 210, snapshotTokens: 900, toolCalls: 2 },
    ]),
    cases: [
      { id: "c1", phase: "P0", passed: true, elapsedMs: 180, snapshotTokens: 700, toolCalls: 2 },
      { id: "c2", phase: "P0", passed: false, elapsedMs: 210, snapshotTokens: 900, toolCalls: 2 },
    ],
  };
  const diff = compareEvalReports(baseline, candidate);
  assert.deepEqual(diff.fixed, ["c1"]);
  assert.deepEqual(diff.regressed, ["c2"]);
  assert.equal(diff.metricDeltas.avgSnapshotTokens.diff, -700);
  const md = formatComparisonMarkdown(diff);
  assert.match(md, /FIXED/);
  assert.match(md, /REGRESSED/);
  assert.match(md, /检测到回归用例/);
});
