import assert from "node:assert/strict";
import test from "node:test";
import { summarizeAgentEvaluation } from "./agent-evaluation-metrics.mjs";

test("separates completed runs from independent and assisted success", () => {
  const result = summarizeAgentEvaluation([
    {
      caseId: "form",
      completed: true,
      verification: { caseId: "form", passed: false },
      elapsedMs: 10,
      toolCalls: 2,
    },
    {
      caseId: "download",
      completed: true,
      verification: { caseId: "download", passed: true, assisted: false },
      modelCostUsd: 0.02,
    },
    {
      caseId: "takeover",
      completed: true,
      verification: { caseId: "takeover", passed: true, assisted: true },
    },
    { caseId: "unknown-write", completed: false, repeatedWrites: 2 },
  ]);
  assert.deepEqual(result, {
    attempts: 4,
    autonomousAttempts: 3,
    assistedAttempts: 1,
    completed: 3,
    verifiedAutonomous: 1,
    verifiedAssisted: 1,
    falseCompleted: 1,
    unknownOutcome: 1,
    repeatedWrites: 2,
    elapsedMs: 10,
    toolCalls: 2,
    modelCostUsd: 0.02,
    autonomousSuccessRate: 1 / 3,
    assistedSuccessRate: 1,
    overallSuccessRate: 0.5,
  });
  assert.equal(summarizeAgentEvaluation([]).autonomousSuccessRate, 0);
  assert.throws(() => summarizeAgentEvaluation([{ caseId: "missing" }]), /Unknown evaluation case/);
  assert.throws(
    () =>
      summarizeAgentEvaluation([
        { caseId: "form", verification: { caseId: "download", passed: true } },
      ]),
    /does not match case/,
  );
  const assistedForm = summarizeAgentEvaluation([
    {
      caseId: "form",
      assisted: true,
      completed: true,
      verification: { caseId: "form", passed: true },
    },
  ]);
  assert.equal(assistedForm.verifiedAssisted, 1);
  assert.equal(assistedForm.autonomousAttempts, 0);
  const noDownloadEvidence = summarizeAgentEvaluation([
    { caseId: "download", completed: true, verification: { caseId: "download", passed: null } },
  ]);
  assert.equal(noDownloadEvidence.unknownOutcome, 1);
  assert.equal(noDownloadEvidence.falseCompleted, 0);
  const skippedVerification = summarizeAgentEvaluation([
    { caseId: "download", completed: true, verification: null },
  ]);
  assert.equal(skippedVerification.unknownOutcome, 1);
  assert.equal(skippedVerification.falseCompleted, 0);
  const noTakeover = summarizeAgentEvaluation([
    {
      caseId: "takeover",
      completed: false,
      assisted: false,
      verification: { caseId: "takeover", passed: false, assisted: false },
    },
  ]);
  assert.equal(noTakeover.autonomousAttempts, 1);
  assert.equal(noTakeover.assistedAttempts, 0);
});
