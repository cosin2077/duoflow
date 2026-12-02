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
export function formatComparisonMarkdown(diff: Record<string, unknown>): string;
