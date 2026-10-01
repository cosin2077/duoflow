import { AGENT_EVALUATION_CASES } from "./agent-evaluation-fixture.mjs";

const knownCases = new Set(AGENT_EVALUATION_CASES.map(({ id }) => id));
const assistedCases = new Set(
  AGENT_EVALUATION_CASES.filter(({ kind }) => kind === "assisted").map(({ id }) => id),
);

export function summarizeAgentEvaluation(attempts) {
  const summary = {
    attempts: attempts.length,
    autonomousAttempts: 0,
    assistedAttempts: 0,
    completed: 0,
    verifiedAutonomous: 0,
    verifiedAssisted: 0,
    falseCompleted: 0,
    unknownOutcome: 0,
    repeatedWrites: 0,
    elapsedMs: 0,
    toolCalls: 0,
    modelCostUsd: 0,
    autonomousSuccessRate: 0,
    assistedSuccessRate: 0,
    overallSuccessRate: 0,
  };
  for (const attempt of attempts) {
    if (!knownCases.has(attempt.caseId))
      throw new Error(`Unknown evaluation case: ${attempt.caseId}`);
    if (attempt.verification && attempt.verification.caseId !== attempt.caseId) {
      throw new Error(`Evaluation result does not match case: ${attempt.caseId}`);
    }
    const assisted =
      assistedCases.has(attempt.caseId) ||
      attempt.assisted === true ||
      attempt.verification?.assisted === true;
    if (assisted) summary.assistedAttempts++;
    else summary.autonomousAttempts++;
    if (attempt.completed) summary.completed++;
    if (attempt.verification?.passed === true) {
      if (assisted) summary.verifiedAssisted++;
      else summary.verifiedAutonomous++;
    } else if (attempt.verification?.passed == null) {
      summary.unknownOutcome++;
    } else if (attempt.completed) {
      summary.falseCompleted++;
    }
    summary.repeatedWrites += attempt.repeatedWrites ?? 0;
    summary.elapsedMs += attempt.elapsedMs ?? 0;
    summary.toolCalls += attempt.toolCalls ?? 0;
    summary.modelCostUsd += attempt.modelCostUsd ?? 0;
  }
  if (summary.autonomousAttempts > 0)
    summary.autonomousSuccessRate = summary.verifiedAutonomous / summary.autonomousAttempts;
  if (summary.assistedAttempts > 0)
    summary.assistedSuccessRate = summary.verifiedAssisted / summary.assistedAttempts;
  if (summary.attempts > 0)
    summary.overallSuccessRate =
      (summary.verifiedAutonomous + summary.verifiedAssisted) / summary.attempts;
  return summary;
}
