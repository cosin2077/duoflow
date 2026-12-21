import { tokenizeText } from "./tokenize";

export interface LexicalDocument {
  id: string;
  text: string;
  timestamp?: number | undefined;
}

export interface LexicalHit {
  id: string;
  score: number;
  bm25: number;
  matchedTerms: number;
  allTermsMatched: boolean;
}

export interface Bm25SearchOptions {
  limit?: number | undefined;
  k1?: number | undefined;
  b?: number | undefined;
  /** Recency tie-breaker strength: 0.06 for raw logs, 0.12 for semantic/episodic. */
  recencyWeight?: number | undefined;
  /** Half-life in milliseconds for gentle recency tie-breaker (default 14 days). */
  recencyHalfLifeMs?: number | undefined;
  now?: number | undefined;
}

const DEFAULT_K1 = 1.5;
const DEFAULT_B = 0.75;
const DEFAULT_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;

export function recencyFactor(
  timestamp: number | undefined,
  now: number,
  halfLifeMs = DEFAULT_HALF_LIFE_MS,
): number {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) return 0.5;
  const ageMs = Math.max(0, now - timestamp);
  return Math.exp((-Math.LN2 * ageMs) / Math.max(1, halfLifeMs));
}

/**
 * Deterministic BM25 lexical search with AND-preferred / OR-fallback ranking
 * and gentle recency tie-breaking (matching Memo's FTS5 retrieval semantics).
 */
export function searchLexicalBm25(
  documents: readonly LexicalDocument[],
  query: string,
  options: Bm25SearchOptions = {},
): LexicalHit[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery || documents.length === 0) return [];

  const queryTerms = [...new Set(tokenizeText(normalizedQuery))];
  if (queryTerms.length === 0) return [];

  const limit = Math.max(1, options.limit ?? 20);
  const k1 = options.k1 ?? DEFAULT_K1;
  const b = options.b ?? DEFAULT_B;
  const recencyWeight = Math.max(0, Math.min(0.4, options.recencyWeight ?? 0.06));
  const halfLifeMs = options.recencyHalfLifeMs ?? DEFAULT_HALF_LIFE_MS;
  const now = options.now ?? Date.now();

  const tokenizedDocs = documents.map((doc) => {
    const tokens = tokenizeText(doc.text);
    const freq = new Map<string, number>();
    for (const token of tokens) {
      freq.set(token, (freq.get(token) ?? 0) + 1);
    }
    return { doc, length: Math.max(1, tokens.length), freq };
  });

  const avgDocLength =
    tokenizedDocs.reduce((sum, item) => sum + item.length, 0) / Math.max(1, tokenizedDocs.length);
  const docCount = tokenizedDocs.length;

  const df = new Map<string, number>();
  for (const term of queryTerms) {
    let count = 0;
    for (const item of tokenizedDocs) {
      if (item.freq.has(term)) count += 1;
    }
    df.set(term, count);
  }

  const hits: LexicalHit[] = [];
  for (const item of tokenizedDocs) {
    let bm25 = 0;
    let matchedTerms = 0;
    for (const term of queryTerms) {
      const tf = item.freq.get(term) ?? 0;
      if (tf <= 0) continue;
      matchedTerms += 1;
      const termDf = df.get(term) ?? 0;
      const idf = Math.log(1 + (docCount - termDf + 0.5) / (termDf + 0.5));
      const denom = tf + k1 * (1 - b + (b * item.length) / Math.max(1, avgDocLength));
      bm25 += idf * ((tf * (k1 + 1)) / denom);
    }
    if (matchedTerms === 0) {
      // Short exact-substring fallback for rare symbols/IDs not split into standard tokens
      if (normalizedQuery.length >= 2 && item.doc.text.toLowerCase().includes(normalizedQuery)) {
        bm25 = 0.5;
        matchedTerms = 1;
      } else {
        continue;
      }
    }

    const allTermsMatched = matchedTerms === queryTerms.length;
    const exactPhraseBonus =
      normalizedQuery.length >= 3 && item.doc.text.toLowerCase().includes(normalizedQuery)
        ? 1.25
        : 1.0;
    // AND-preferred boost: documents matching all query terms outrank partial OR matches
    const coverageMultiplier = allTermsMatched
      ? 1.35
      : 0.75 + 0.25 * (matchedTerms / queryTerms.length);
    const recency = recencyFactor(item.doc.timestamp, now, halfLifeMs);
    const recencyMultiplier = 1 - recencyWeight + recencyWeight * recency;
    const score = bm25 * exactPhraseBonus * coverageMultiplier * recencyMultiplier;

    hits.push({
      id: item.doc.id,
      score,
      bm25,
      matchedTerms,
      allTermsMatched,
    });
  }

  hits.sort((left, right) => {
    if (left.allTermsMatched !== right.allTermsMatched && queryTerms.length >= 2) {
      return left.allTermsMatched ? -1 : 1;
    }
    return right.score - left.score || left.id.localeCompare(right.id);
  });

  return hits.slice(0, limit);
}
