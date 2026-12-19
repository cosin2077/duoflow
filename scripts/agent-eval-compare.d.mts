export interface EvalCaseInput {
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

export interface EvalReport {
  schemaVersion: 1;
  suite: string;
  generatedAt?: string;
  gitSha?: string;
  buildId?: string | null;
  extensionVersion?: string;
  model?: string | null;
  summary: Record<string, unknown>;
  cases: EvalCaseInput[];
}

export interface CompareOptions {
  allowRemoved?: string[];
  allowNewFail?: boolean;
  allowModelMismatch?: boolean;
  requireAllPass?: boolean;
  expectedCaseIds?: string[];
  expectFixed?: string[];
}

export function validateEvalReport(report: unknown, label?: string): void;
export function summarizeEvalCases(
  cases: readonly EvalCaseInput[],
  extraSummary?: Record<string, unknown>,
): Record<string, unknown>;
export function compareEvalReports(
  baseline: EvalReport,
  candidate: EvalReport,
  options?: CompareOptions,
): Record<string, unknown>;
export function evaluateDecisionVerdict(input: {
  gateFailures: Array<{ code: string; message: string; caseId?: string }>;
  metricDeltas: Record<
    string,
    { baseline: number; candidate: number; diff: number; pct: number | null }
  >;
  candidate: EvalReport;
}): { verdict: "SHIP" | "HOLD_REGRESSION" | "HOLD_BUDGET" | "INCONCLUSIVE"; reasons: string[] };
export function formatComparisonMarkdown(diff: Record<string, unknown>): string;
export function formatModeABMarkdown(normalReport: EvalReport, liveReport: EvalReport): string;
