import type { MemoryEntry } from "@duoflow/contracts";
import { searchLexicalBm25 } from "./bm25";
import {
  isActiveProcedure,
  type ProceduralDosageProfile,
  selectProceduresByDosage,
} from "./procedural";
import {
  fuseRankedCandidates,
  isNearDuplicateText,
  type RankedCandidate,
  type RetrievalChannel,
} from "./rrf";
import { estimateTokens, normalizeForDedup, tokenSetForSimilarity } from "./tokenize";

export interface RawMessageForRecall {
  id: string;
  conversationId: string;
  conversationTitle?: string | undefined;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  site?: string | undefined;
}

export interface HydrateRawEvidence {
  conversationId: string;
  messageId: string;
  createdAt: number;
  excerpt: string;
}

export type EvidenceSufficiency = "sufficient" | "weak" | "none";

export interface MemoryEvidenceStatus {
  sufficiency: EvidenceSufficiency;
  shouldAbstain: boolean;
  topScore: number;
  groundedCount: number;
  threshold: number;
  mode: "annotate" | "suppress";
  suppressed: boolean;
  reason: string;
}

export interface HydrateMemoryRequest {
  query: string;
  site?: string | undefined;
  memories: readonly MemoryEntry[];
  rawMessages?: readonly RawMessageForRecall[] | undefined;
  excludeConversationId?: string | undefined;
  tokenBudget?: number | undefined;
  dosageProfile?: ProceduralDosageProfile | undefined;
  abstentionMode?: "annotate" | "suppress" | undefined;
  now?: number | undefined;
}

export interface HydratedMemoryContext {
  cards: Array<{ id: string; scope: "global" | "site"; title: string; content: string }>;
  facts: Array<{
    id: string;
    scope: "global" | "site";
    entityId?: string | undefined;
    content: string;
  }>;
  experiences: Array<{ id: string; scope: "global" | "site"; content: string }>;
  procedures: Array<{
    id: string;
    scope: "global" | "site";
    polarity: "success" | "failure" | "both";
    supportCount: number;
    content: string;
  }>;
  rawEvidence: HydrateRawEvidence[];
  status: MemoryEvidenceStatus;
  usedTokens: number;
}

const DEFAULT_TOKEN_BUDGET = 1_600;
const SUFFICIENT_RRF_THRESHOLD = 0.28;
const WEAK_RRF_THRESHOLD = 0.12;

function isRelevantActiveMemory(entry: MemoryEntry, site?: string): boolean {
  if (entry.active === false) return false;
  if (entry.validUntil !== undefined) return false;
  if (entry.procedureStatus === "retired" || entry.procedureStatus === "superseded") return false;
  if (entry.scope === "site") {
    return site !== undefined && entry.site === site;
  }
  return true;
}

function buildAdjacentExcerpt(
  conversationMessages: readonly RawMessageForRecall[],
  hitIndex: number,
  maxChars = 420,
): string {
  const start = Math.max(0, hitIndex - 1);
  const end = Math.min(conversationMessages.length - 1, hitIndex + 1);
  const lines: string[] = [];
  for (let i = start; i <= end; i += 1) {
    const msg = conversationMessages[i];
    if (!msg) continue;
    const roleLabel = msg.role === "user" ? "User" : "Assistant";
    const snippet = msg.content.replace(/\s+/gu, " ").trim().slice(0, 180);
    if (snippet) lines.push(`${roleLabel}: ${snippet}`);
  }
  return lines.join(" | ").slice(0, maxChars);
}

/**
 * Cognitive Auto-Hydrate pipeline internalized from Memo:
 * - Parallel multi-channel lexical retrieval across Cards, Semantic, Episodic, Procedural, and Raw MessageLog
 * - Balanced weighted RRF fusion (K=60) + gentle recency tie-breaker
 * - Adjacent Reply Expansion on raw verbatim message hits
 * - Cross-layer near-duplicate suppression (Jaccard >= 0.82) + strict token budget capping
 * - Metacognitive evidence sufficiency gate (`sufficient | weak | none` + `shouldAbstain`)
 */
export function hydrateMemoryContext(request: HydrateMemoryRequest): HydratedMemoryContext {
  const now = request.now ?? Date.now();
  const query = request.query.trim();
  const abstentionMode = request.abstentionMode ?? "annotate";
  const tokenBudget = Math.max(200, request.tokenBudget ?? DEFAULT_TOKEN_BUDGET);
  const effectiveBudget = Math.floor(tokenBudget * 0.92);

  const relevantMemories = request.memories.filter((entry) =>
    isRelevantActiveMemory(entry, request.site),
  );

  const cardsPool = relevantMemories.filter((entry) => entry.kind === "card");
  const semanticPool = relevantMemories.filter(
    (entry) => entry.kind === undefined || entry.kind === "semantic",
  );
  const episodicPool = relevantMemories.filter((entry) => entry.kind === "episodic");
  const proceduralPool = relevantMemories.filter(isActiveProcedure);

  const rawPool = (request.rawMessages ?? []).filter(
    (msg) =>
      msg.conversationId !== request.excludeConversationId &&
      msg.content.trim().length >= 4 &&
      (msg.role === "user" || msg.role === "assistant"),
  );

  const byChannel = new Map<RetrievalChannel, RankedCandidate[]>();
  const memoryById = new Map<string, MemoryEntry>(
    relevantMemories.map((entry) => [entry.id, entry]),
  );

  if (query) {
    const semanticHits = searchLexicalBm25(
      semanticPool.map((entry) => ({
        id: entry.id,
        text: `${entry.title ?? ""} ${entry.entityId ?? ""} ${entry.content} ${(entry.tags ?? []).join(" ")}`,
        timestamp: entry.updatedAt,
      })),
      query,
      { limit: 12, recencyWeight: 0.12, now },
    );
    if (semanticHits.length > 0) {
      byChannel.set(
        "semantic",
        semanticHits.flatMap((hit) => {
          const entry = memoryById.get(hit.id);
          return entry
            ? [
                {
                  id: entry.id,
                  channel: "semantic" as const,
                  content: entry.content,
                  title: entry.title,
                  score: hit.score,
                  confidence: entry.confidence ?? 0.9,
                  timestamp: entry.updatedAt,
                },
              ]
            : [];
        }),
      );
    }

    const episodicHits = searchLexicalBm25(
      episodicPool.map((entry) => ({
        id: entry.id,
        text: `${entry.title ?? ""} ${entry.content} ${(entry.tags ?? []).join(" ")}`,
        timestamp: entry.updatedAt,
      })),
      query,
      { limit: 8, recencyWeight: 0.12, now },
    );
    if (episodicHits.length > 0) {
      byChannel.set(
        "episodic",
        episodicHits.flatMap((hit) => {
          const entry = memoryById.get(hit.id);
          return entry
            ? [
                {
                  id: entry.id,
                  channel: "episodic" as const,
                  content: entry.content,
                  title: entry.title,
                  score: hit.score,
                  confidence: entry.confidence ?? 0.85,
                  timestamp: entry.updatedAt,
                },
              ]
            : [];
        }),
      );
    }

    const proceduralHits = searchLexicalBm25(
      proceduralPool.map((entry) => ({
        id: entry.id,
        text: `${entry.title ?? ""} ${entry.content} ${(entry.sourceTasks ?? []).join(" ")}`,
        timestamp: entry.updatedAt,
      })),
      query,
      { limit: 10, recencyWeight: 0.08, now },
    );
    if (proceduralHits.length > 0) {
      byChannel.set(
        "procedural",
        proceduralHits.flatMap((hit) => {
          const entry = memoryById.get(hit.id);
          if (!entry) return [];
          const supportBoost = Math.min(1, 0.78 + Math.log1p(entry.supportCount ?? 1) * 0.12);
          return [
            {
              id: entry.id,
              channel: "procedural" as const,
              content: entry.content,
              title: entry.title,
              score: hit.score * supportBoost,
              confidence: (entry.confidence ?? 0.8) * supportBoost,
              timestamp: entry.updatedAt,
            },
          ];
        }),
      );
    }

    const rawHits = searchLexicalBm25(
      rawPool.map((msg) => ({
        id: msg.id,
        text: `${msg.conversationTitle ?? ""} ${msg.content}`,
        timestamp: msg.createdAt,
      })),
      query,
      { limit: 8, recencyWeight: 0.06, now },
    );
    if (rawHits.length > 0) {
      const byConv = new Map<string, RawMessageForRecall[]>();
      for (const msg of rawPool) {
        const list = byConv.get(msg.conversationId) ?? [];
        list.push(msg);
        byConv.set(msg.conversationId, list);
      }
      for (const list of byConv.values()) {
        list.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
      }
      const rawById = new Map(rawPool.map((msg) => [msg.id, msg]));
      byChannel.set(
        "message_lexical",
        rawHits.flatMap((hit) => {
          const msg = rawById.get(hit.id);
          if (!msg) return [];
          const convMessages = byConv.get(msg.conversationId) ?? [msg];
          const hitIndex = convMessages.findIndex((item) => item.id === msg.id);
          const excerpt = buildAdjacentExcerpt(convMessages, Math.max(0, hitIndex));
          return [
            {
              id: `raw:${msg.id}`,
              channel: "message_lexical" as const,
              content: excerpt,
              score: hit.score,
              confidence: hit.allTermsMatched ? 0.95 : 0.72,
              timestamp: msg.createdAt,
              metadata: {
                conversationId: msg.conversationId,
                messageId: msg.id,
                createdAt: msg.createdAt,
              },
            },
          ];
        }),
      );
    }
  }

  const fused = fuseRankedCandidates(byChannel, { deduplicate: true, nearDuplicateJaccard: 0.82 });
  const topScore = fused[0]?.rrfScore ?? 0;

  let usedTokens = 0;
  const seenNormalized: Array<{ norm: string; tokens: Set<string> }> = [];
  const tryConsume = (text: string): boolean => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    if (isNearDuplicateText(trimmed, seenNormalized, 0.82)) return false;
    const cost = estimateTokens(trimmed);
    if (usedTokens > 0 && usedTokens + cost > effectiveBudget) return false;
    usedTokens += cost;
    const norm = normalizeForDedup(trimmed);
    seenNormalized.push({ norm, tokens: tokenSetForSimilarity(norm) });
    return true;
  };

  // 1. Always surface concise active Memory Cards (global + current site) first
  const cards: HydratedMemoryContext["cards"] = [];
  const sortedCards = [...cardsPool].sort((a, b) =>
    a.scope === b.scope ? b.updatedAt - a.updatedAt : a.scope === "site" ? -1 : 1,
  );
  for (const card of sortedCards.slice(0, 2)) {
    const snippet = card.content.trim().slice(0, 600);
    if (!tryConsume(snippet)) continue;
    cards.push({
      id: card.id,
      scope: card.scope,
      title: card.title?.trim() || (card.scope === "site" ? `${card.site} 画像` : "用户画像卡"),
      content: snippet,
    });
  }

  // 2. Categorize fused semantic, episodic, and raw evidence items
  const facts: HydratedMemoryContext["facts"] = [];
  const experiences: HydratedMemoryContext["experiences"] = [];
  const rawEvidence: HydrateRawEvidence[] = [];
  const rankedProcedures: MemoryEntry[] = [];

  for (const item of fused) {
    if (item.channel === "procedural") {
      const entry = memoryById.get(item.id);
      if (entry) rankedProcedures.push(entry);
      continue;
    }
    if (item.channel === "semantic") {
      const entry = memoryById.get(item.id);
      if (!entry) continue;
      if (facts.length >= 6) continue;
      const snippet = entry.content.trim().slice(0, 360);
      if (!tryConsume(snippet)) continue;
      facts.push({
        id: entry.id,
        scope: entry.scope,
        ...(entry.entityId ? { entityId: entry.entityId } : {}),
        content: snippet,
      });
      continue;
    }
    if (item.channel === "episodic") {
      const entry = memoryById.get(item.id);
      if (!entry) continue;
      if (experiences.length >= 4) continue;
      const snippet = entry.content.trim().slice(0, 320);
      if (!tryConsume(snippet)) continue;
      experiences.push({
        id: entry.id,
        scope: entry.scope,
        content: snippet,
      });
      continue;
    }
    if (item.channel === "message_lexical") {
      if (rawEvidence.length >= 3) continue;
      if (!tryConsume(item.content)) continue;
      rawEvidence.push({
        conversationId: String(item.metadata?.conversationId ?? ""),
        messageId: String(item.metadata?.messageId ?? ""),
        createdAt: Number(item.metadata?.createdAt ?? item.timestamp ?? 0),
        excerpt: item.content,
      });
    }
  }

  // 3. Dosage-aware Procedural Memory delivery (core high-support + query-matched)
  const selectedProcedures = selectProceduresByDosage(
    rankedProcedures,
    proceduralPool,
    request.dosageProfile ?? "balanced",
  );
  const procedures: HydratedMemoryContext["procedures"] = [];
  for (const proc of selectedProcedures) {
    const snippet = proc.content.trim().slice(0, 360);
    if (!tryConsume(snippet)) continue;
    procedures.push({
      id: proc.id,
      scope: proc.scope,
      polarity: proc.evidencePolarity ?? "failure",
      supportCount: proc.supportCount ?? 1,
      content: snippet,
    });
  }

  // 4. Metacognitive Evidence Sufficiency Gate
  const groundedCount = facts.length + experiences.length + rawEvidence.length;
  let sufficiency: EvidenceSufficiency;
  let shouldAbstain = false;
  let reason: string;

  if (!query) {
    sufficiency = cards.length + procedures.length > 0 ? "sufficient" : "none";
    shouldAbstain = false;
    reason = "No query supplied; returning baseline profile cards and core procedures.";
  } else if (groundedCount === 0 && cards.length === 0) {
    sufficiency = "none";
    shouldAbstain = true;
    reason = "No matching memories or historical message evidence found for the current query.";
  } else if (topScore >= SUFFICIENT_RRF_THRESHOLD && groundedCount > 0) {
    sufficiency = "sufficient";
    shouldAbstain = false;
    reason = `Found ${groundedCount} grounded memory/evidence item(s) above confidence threshold.`;
  } else if (topScore >= WEAK_RRF_THRESHOLD || cards.length > 0 || procedures.length > 0) {
    sufficiency = "weak";
    shouldAbstain = groundedCount === 0 || topScore < SUFFICIENT_RRF_THRESHOLD;
    reason =
      "Only weak or indirect memory matches were found; verify with lookup_messages before asserting past details.";
  } else {
    sufficiency = "none";
    shouldAbstain = true;
    reason = "Retrieved candidates fell below minimum evidence threshold.";
  }

  const suppressed = abstentionMode === "suppress" && shouldAbstain;
  if (suppressed) {
    facts.length = 0;
    experiences.length = 0;
    rawEvidence.length = 0;
  }

  return {
    cards,
    facts,
    experiences,
    procedures,
    rawEvidence,
    status: {
      sufficiency,
      shouldAbstain,
      topScore: Number(topScore.toFixed(4)),
      groundedCount: suppressed ? 0 : groundedCount,
      threshold: SUFFICIENT_RRF_THRESHOLD,
      mode: abstentionMode,
      suppressed,
      reason,
    },
    usedTokens,
  };
}
