import { jaccardSimilarity, normalizeForDedup, tokenSetForSimilarity } from "./tokenize";

export type RetrievalChannel =
  | "card"
  | "semantic"
  | "episodic"
  | "procedural"
  | "message_lexical"
  | "message_vector";

export interface RankedCandidate {
  id: string;
  channel: RetrievalChannel;
  content: string;
  title?: string | undefined;
  score: number;
  confidence?: number | undefined;
  timestamp?: number | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface FusedCandidate extends RankedCandidate {
  rrfScore: number;
  channels: RetrievalChannel[];
}

export const DEFAULT_RRF_K = 60;

/**
 * Balanced RRF weights internalized from Memo:
 * message_vector stays close to message_lexical (1.1x) so long-tail vectors
 * never drown out exact lexical hits, while structured semantic/card/episodic
 * memories maintain higher authority when present.
 */
export const DEFAULT_CHANNEL_WEIGHTS: Record<RetrievalChannel, number> = {
  semantic: 1.0,
  card: 0.9,
  episodic: 0.8,
  procedural: 0.7,
  message_vector: 0.33,
  message_lexical: 0.3,
};

export interface RrfFusionOptions {
  k?: number | undefined;
  weights?: Partial<Record<RetrievalChannel, number>> | undefined;
  deduplicate?: boolean | undefined;
  nearDuplicateJaccard?: number | undefined;
}

export function isNearDuplicateText(
  candidateText: string,
  seen: ReadonlyArray<{ norm: string; tokens: ReadonlySet<string> }>,
  jaccardThreshold = 0.82,
): boolean {
  const norm = normalizeForDedup(candidateText);
  if (!norm) return true;
  const tokens = tokenSetForSimilarity(norm);
  for (const prev of seen) {
    if (prev.norm === norm) return true;
    const shorter = norm.length <= prev.norm.length ? norm : prev.norm;
    const longer = norm.length > prev.norm.length ? norm : prev.norm;
    if (shorter.length >= 24 && longer.includes(shorter) && norm === shorter) {
      return true;
    }
    if (tokens.size >= 4 && prev.tokens.size >= 4) {
      if (jaccardSimilarity(tokens, prev.tokens) >= jaccardThreshold) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Weighted Reciprocal Rank Fusion:
 * RRF(d) = Σ [ w_i / (K + rank_i(d)) × confidence_i × K ]
 */
export function fuseRankedCandidates(
  byChannel: ReadonlyMap<RetrievalChannel, readonly RankedCandidate[]>,
  options: RrfFusionOptions = {},
): FusedCandidate[] {
  const k = options.k ?? DEFAULT_RRF_K;
  const weights = { ...DEFAULT_CHANNEL_WEIGHTS, ...options.weights };
  const fused = new Map<string, FusedCandidate>();

  for (const [channel, candidates] of byChannel.entries()) {
    const weight = weights[channel] ?? 0.5;
    candidates.forEach((candidate, index) => {
      const rank = index + 1;
      const confidence = Math.max(0.1, Math.min(1, candidate.confidence ?? 1));
      const contribution = (weight / (k + rank)) * confidence * k;
      const existing = fused.get(candidate.id);
      if (existing) {
        existing.rrfScore += contribution;
        if (!existing.channels.includes(channel)) existing.channels.push(channel);
        if (candidate.score > existing.score) existing.score = candidate.score;
      } else {
        fused.set(candidate.id, {
          ...candidate,
          rrfScore: contribution,
          channels: [channel],
        });
      }
    });
  }

  const sorted = [...fused.values()].sort(
    (left, right) =>
      right.rrfScore - left.rrfScore ||
      (right.timestamp ?? 0) - (left.timestamp ?? 0) ||
      left.id.localeCompare(right.id),
  );

  if (options.deduplicate === false) return sorted;

  const threshold = options.nearDuplicateJaccard ?? 0.82;
  const seen: Array<{ norm: string; tokens: Set<string> }> = [];
  const deduped: FusedCandidate[] = [];
  for (const item of sorted) {
    if (isNearDuplicateText(item.content, seen, threshold)) continue;
    const norm = normalizeForDedup(item.content);
    seen.push({ norm, tokens: tokenSetForSimilarity(norm) });
    deduped.push(item);
  }
  return deduped;
}
