export interface EvalCaseRecord {
  id: string;
  phase?: string;
  category?: string;
  passed: boolean;
  elapsedMs?: number | null;
  snapshotBytes?: number | null;
  snapshotTokens?: number | null;
  toolCalls?: number | null;
  llmTurns?: number | null;
  error?: string | null;
  metrics?: Record<string, unknown>;
}

export function summarizeEvalCases(
  cases: readonly EvalCaseRecord[],
  extraSummary?: Record<string, unknown>,
): Record<string, unknown>;
