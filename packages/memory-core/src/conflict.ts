import { jaccardSimilarity, normalizeForDedup, tokenSetForSimilarity } from "./tokenize";

const EN_NEGATION_CHANGE_REGEX =
  /\b(no longer|not|never|stopped|quit|switched|changed|moved|left|replaced|instead|deprecated|removed|cancelled|canceled|former|previously|used to|disabled|enabled)\b/gi;

const ZH_NEGATION_CHANGE_REGEX =
  /(不再|已经不是|不是|改为|改到|换成|换到|改用|弃用|放弃|取消|停止|关闭|开启|禁用|启用|以前|之前|原来|曾经|改成)/gu;

const VALUE_TOKEN_REGEX = /\b\d+(?:[:.,/-]\d+)*%?\b/gu;

export function extractValueTokens(text: string): string[] {
  const matches = text.toLowerCase().match(VALUE_TOKEN_REGEX);
  return matches ? [...new Set(matches)].sort() : [];
}

export function extractNegationOrChangeMarkers(text: string): string[] {
  const en = text.toLowerCase().match(EN_NEGATION_CHANGE_REGEX) ?? [];
  const zh = text.match(ZH_NEGATION_CHANGE_REGEX) ?? [];
  return [...new Set([...en, ...zh])].sort();
}

/**
 * Bi-temporal conflict guard internalized from Memo:
 * Prevents collapsing updated facts into silent duplicates when numeric values,
 * dates/times, versions, or negation/change polarity differ between old & new text.
 */
export function hasConflictingValueOrNegation(oldText: string, newText: string): boolean {
  const oldNums = extractValueTokens(oldText);
  const newNums = extractValueTokens(newText);
  if ((oldNums.length > 0 || newNums.length > 0) && oldNums.join("|") !== newNums.join("|")) {
    return true;
  }

  const oldMarkers = extractNegationOrChangeMarkers(oldText);
  const newMarkers = extractNegationOrChangeMarkers(newText);
  if (oldMarkers.join("|") !== newMarkers.join("|")) {
    return true;
  }

  return false;
}

export type SemanticUpsertDecision =
  | { action: "insert" }
  | { action: "reinforce"; matchedId: string }
  | {
      action: "supersede";
      matchedId: string;
      reason: "entity_update" | "value_or_negation_conflict" | "explicit_conflict";
    };

export interface ExistingSemanticFact {
  id: string;
  entityId?: string | undefined;
  content: string;
}

/**
 * Decides whether a newly extracted semantic fact should insert cleanly,
 * reinforce an unchanged existing fact, or supersede (bi-temporally invalidate)
 * an existing fact to prevent state drift.
 */
export function decideSemanticUpsert(
  existingActive: readonly ExistingSemanticFact[],
  incoming: {
    entityId?: string | undefined;
    content: string;
    isConflictOrUpdate?: boolean | undefined;
  },
  similarityThreshold = 0.72,
): SemanticUpsertDecision {
  const incomingNorm = normalizeForDedup(incoming.content);
  const incomingTokens = tokenSetForSimilarity(incomingNorm);

  // 1. Exact entityId alignment takes top precedence (bi-temporal entity overwrite)
  if (incoming.entityId) {
    const normalizedEntity = incoming.entityId.trim().toLowerCase();
    const sameEntity = existingActive.find(
      (item) => item.entityId?.trim().toLowerCase() === normalizedEntity,
    );
    if (sameEntity) {
      const existingNorm = normalizeForDedup(sameEntity.content);
      if (existingNorm === incomingNorm && !incoming.isConflictOrUpdate) {
        return { action: "reinforce", matchedId: sameEntity.id };
      }
      if (
        !incoming.isConflictOrUpdate &&
        !hasConflictingValueOrNegation(sameEntity.content, incoming.content) &&
        jaccardSimilarity(tokenSetForSimilarity(existingNorm), incomingTokens) >= 0.9
      ) {
        return { action: "reinforce", matchedId: sameEntity.id };
      }
      return {
        action: "supersede",
        matchedId: sameEntity.id,
        reason: incoming.isConflictOrUpdate ? "explicit_conflict" : "entity_update",
      };
    }
  }

  // 2. Lexical similarity alignment with value/negation conflict guard
  let bestMatch: { item: ExistingSemanticFact; similarity: number; norm: string } | undefined;
  for (const item of existingActive) {
    const norm = normalizeForDedup(item.content);
    if (!norm) continue;
    if (norm === incomingNorm) {
      return { action: "reinforce", matchedId: item.id };
    }
    const sim = jaccardSimilarity(tokenSetForSimilarity(norm), incomingTokens);
    if (sim >= similarityThreshold && (!bestMatch || sim > bestMatch.similarity)) {
      bestMatch = { item, similarity: sim, norm };
    }
  }

  if (bestMatch) {
    if (
      incoming.isConflictOrUpdate ||
      hasConflictingValueOrNegation(bestMatch.item.content, incoming.content)
    ) {
      return {
        action: "supersede",
        matchedId: bestMatch.item.id,
        reason: incoming.isConflictOrUpdate ? "explicit_conflict" : "value_or_negation_conflict",
      };
    }
    return { action: "reinforce", matchedId: bestMatch.item.id };
  }

  return { action: "insert" };
}
