export interface RecordedWorldMatchResult {
  matched: boolean;
  unevaluable: boolean;
  matchType: "exact" | "exact-reread" | "readonly-approx" | "unrecorded";
  status: string;
  observation: string;
  errors: string[];
}

export interface RecordedWorldStats {
  totalRecorded: number;
  exactHits: number;
  approxHits: number;
  unrecordedHits: number;
  evidenceGrade: "recorded_world_exact" | "recorded_world_approx" | "unevaluable_divergence";
}

export function createRecordedWorldCache(
  toolEvents: ReadonlyArray<{
    callId?: string;
    name: string;
    arguments: unknown;
    result: unknown;
    status?: string;
    errors?: unknown[];
  }>,
): {
  match(name: string, args: unknown): RecordedWorldMatchResult;
  stats(): RecordedWorldStats;
};
