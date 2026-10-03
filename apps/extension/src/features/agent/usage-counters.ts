export interface UsageCounterInput {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export interface UsageCounters {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

/** Projects nullable provider usage into additive conversation/run counters. */
export function usageCounters(usage: UsageCounterInput): UsageCounters {
  const totalTokens =
    usage.totalTokens ??
    (usage.inputTokens !== null && usage.outputTokens !== null
      ? usage.inputTokens + usage.outputTokens
      : undefined);
  return {
    ...(usage.inputTokens === null ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === null ? {} : { outputTokens: usage.outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
}
