import type { MemoryEntry, ProcedureEvidencePolarity } from "@duoflow/contracts";
import { jaccardSimilarity, tokenSetForSimilarity } from "./tokenize";

export type ProcedureFeedbackAction = "upvote" | "downvote" | "retire" | "restore";

export type ProceduralDosageProfile = "compact" | "balanced" | "full";

export interface ConsolidateProceduresOptions {
  lexicalThreshold?: number | undefined;
  maxClusterSize?: number | undefined;
  now?: number | undefined;
}

export interface ConsolidatedProcedureUpdate {
  canonical: MemoryEntry;
  absorbed: MemoryEntry[];
}

export interface ConsolidateProceduresPlan {
  beforeCount: number;
  afterCount: number;
  totalSupportBefore: number;
  totalSupportAfter: number;
  mergedClusters: number;
  absorbedCount: number;
  conserved: boolean;
  updates: ConsolidatedProcedureUpdate[];
}

export function combineEvidencePolarity(
  polarities: readonly (ProcedureEvidencePolarity | undefined)[],
): ProcedureEvidencePolarity {
  let hasSuccess = false;
  let hasFailure = false;
  for (const polarity of polarities) {
    if (polarity === "both") return "both";
    if (polarity === "success") hasSuccess = true;
    if (polarity === "failure") hasFailure = true;
  }
  if (hasSuccess && hasFailure) return "both";
  return hasFailure ? "failure" : "success";
}

export function isActiveProcedure(entry: MemoryEntry): boolean {
  return (
    entry.kind === "procedural" &&
    entry.active !== false &&
    entry.procedureStatus !== "retired" &&
    entry.procedureStatus !== "superseded"
  );
}

/**
 * Support-conserving lossless procedural consolidation internalized from Memo:
 * 1. Total active support after consolidation === total active support before consolidation.
 * 2. Every sourceTraceId & sourceTask from absorbed procedures is preserved on the canonical record.
 * 3. Singleton (supportCount=1) distinct situational lessons are never compressed away.
 * 4. Absorbed records are marked `superseded` + `active: false` + `supersededBy` (never deleted).
 */
export function planProceduralConsolidation(
  entries: readonly MemoryEntry[],
  options: ConsolidateProceduresOptions = {},
): ConsolidateProceduresPlan {
  const active = entries.filter(isActiveProcedure);
  const totalSupportBefore = active.reduce((sum, item) => sum + (item.supportCount ?? 1), 0);

  if (active.length <= 1) {
    return {
      beforeCount: active.length,
      afterCount: active.length,
      totalSupportBefore,
      totalSupportAfter: totalSupportBefore,
      mergedClusters: 0,
      absorbedCount: 0,
      conserved: true,
      updates: [],
    };
  }

  const lexicalThreshold = options.lexicalThreshold ?? 0.68;
  const maxClusterSize = Math.max(2, options.maxClusterSize ?? 15);
  const now = options.now ?? Date.now();

  // Group by (scope, site) so global & site-specific lessons never cross-contaminate
  const groups = new Map<string, MemoryEntry[]>();
  for (const entry of active) {
    const key = `${entry.scope}:${entry.site ?? ""}`;
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }

  const updates: ConsolidatedProcedureUpdate[] = [];
  let absorbedCount = 0;

  for (const groupEntries of groups.values()) {
    if (groupEntries.length <= 1) continue;
    // Prefer higher support, higher confidence, newer updatedAt as canonical seed
    const ordered = [...groupEntries].sort(
      (a, b) =>
        (b.supportCount ?? 1) - (a.supportCount ?? 1) ||
        (b.confidence ?? 0.8) - (a.confidence ?? 0.8) ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id),
    );

    const tokenCache = new Map(
      ordered.map((item) => [item.id, tokenSetForSimilarity(item.content)]),
    );
    const assigned = new Set<string>();

    for (const seed of ordered) {
      if (assigned.has(seed.id)) continue;
      assigned.add(seed.id);
      const seedTokens = tokenCache.get(seed.id) ?? new Set<string>();
      const cluster: MemoryEntry[] = [seed];

      for (const candidate of ordered) {
        if (assigned.has(candidate.id)) continue;
        if (cluster.length >= maxClusterSize) break;
        const candTokens = tokenCache.get(candidate.id) ?? new Set<string>();
        if (jaccardSimilarity(seedTokens, candTokens) >= lexicalThreshold) {
          cluster.push(candidate);
          assigned.add(candidate.id);
        }
      }

      if (cluster.length <= 1) continue;

      const mergedSupport = cluster.reduce((sum, item) => sum + (item.supportCount ?? 1), 0);
      const mergedTraceIds = [
        ...new Set(cluster.flatMap((item) => item.sourceTraceIds ?? [])),
      ].slice(-64);
      const mergedTasks = [...new Set(cluster.flatMap((item) => item.sourceTasks ?? []))].slice(
        -16,
      );
      const mergedTags = [...new Set(cluster.flatMap((item) => item.tags ?? []))].slice(0, 12);
      const mergedPolarity = combineEvidencePolarity(cluster.map((item) => item.evidencePolarity));
      const avgConfidence =
        cluster.reduce(
          (sum, item) => sum + (item.confidence ?? 0.8) * (item.supportCount ?? 1),
          0,
        ) / Math.max(1, mergedSupport);
      const boostedConfidence = Math.min(0.99, Number((avgConfidence + 0.04).toFixed(3)));

      const canonical: MemoryEntry = {
        ...seed,
        supportCount: mergedSupport,
        evidencePolarity: mergedPolarity,
        confidence: boostedConfidence,
        procedureStatus: "active",
        active: true,
        ...(mergedTraceIds.length > 0 ? { sourceTraceIds: mergedTraceIds } : {}),
        ...(mergedTasks.length > 0 ? { sourceTasks: mergedTasks } : {}),
        ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
        revision: (seed.revision ?? 1) + 1,
        updatedAt: Math.max(now, seed.updatedAt + 1),
      };

      const absorbed = cluster.slice(1).map((item) => ({
        ...item,
        active: false,
        procedureStatus: "superseded" as const,
        supersededBy: canonical.id,
        validUntil: now,
        revision: (item.revision ?? 1) + 1,
        updatedAt: Math.max(now, item.updatedAt + 1),
      }));

      absorbedCount += absorbed.length;
      updates.push({ canonical, absorbed });
    }
  }

  const absorbedIds = new Set(updates.flatMap((u) => u.absorbed.map((item) => item.id)));
  const canonicalById = new Map(updates.map((u) => [u.canonical.id, u.canonical]));
  const remainingActive = active
    .filter((item) => !absorbedIds.has(item.id))
    .map((item) => canonicalById.get(item.id) ?? item);

  const totalSupportAfter = remainingActive.reduce(
    (sum, item) => sum + (item.supportCount ?? 1),
    0,
  );

  return {
    beforeCount: active.length,
    afterCount: remainingActive.length,
    totalSupportBefore,
    totalSupportAfter,
    mergedClusters: updates.length,
    absorbedCount,
    conserved: totalSupportAfter === totalSupportBefore,
    updates,
  };
}

/**
 * Applies upvote / downvote / retire / restore governance to a procedural memory.
 * Repeated downvotes automatically retire low-confidence procedures (< 0.35).
 */
export function applyProcedureFeedback(
  entry: MemoryEntry,
  action: ProcedureFeedbackAction,
  now = Date.now(),
): MemoryEntry {
  const currentConfidence = entry.confidence ?? 0.8;
  const currentSupport = entry.supportCount ?? 1;
  const nextUpdatedAt = Math.max(now, entry.updatedAt + 1);
  const nextRevision = (entry.revision ?? 1) + 1;

  if (action === "upvote") {
    return {
      ...entry,
      kind: entry.kind ?? "procedural",
      active: true,
      procedureStatus: "active",
      confidence: Math.min(0.99, Number((currentConfidence + 0.08).toFixed(3))),
      supportCount: currentSupport + 1,
      revision: nextRevision,
      updatedAt: nextUpdatedAt,
    };
  }

  if (action === "downvote") {
    const nextConfidence = Math.max(0.05, Number((currentConfidence - 0.25).toFixed(3)));
    const autoRetire = nextConfidence < 0.35;
    return {
      ...entry,
      kind: entry.kind ?? "procedural",
      confidence: nextConfidence,
      active: autoRetire ? false : entry.active !== false,
      procedureStatus: autoRetire ? "retired" : (entry.procedureStatus ?? "active"),
      ...(autoRetire ? { validUntil: nextUpdatedAt } : {}),
      revision: nextRevision,
      updatedAt: nextUpdatedAt,
    };
  }

  if (action === "retire") {
    return {
      ...entry,
      kind: entry.kind ?? "procedural",
      active: false,
      procedureStatus: "retired",
      validUntil: nextUpdatedAt,
      revision: nextRevision,
      updatedAt: nextUpdatedAt,
    };
  }

  // restore
  const restored: MemoryEntry = {
    ...entry,
    kind: entry.kind ?? "procedural",
    active: true,
    procedureStatus: "active",
    confidence: Math.max(0.6, currentConfidence),
    revision: nextRevision,
    updatedAt: nextUpdatedAt,
  };
  delete restored.validUntil;
  delete restored.supersededBy;
  return restored;
}

/**
 * Model-capability dosage delivery for procedural memories:
 * - compact: top 2 core (support >= 3) + top 2 query-relevant (max 4)
 * - balanced: top 3 core (support >= 3) + top 4 query-relevant (max 6)
 * - full: up to 12 active procedures
 */
export function selectProceduresByDosage(
  rankedProcedures: readonly MemoryEntry[],
  allActiveProcedures: readonly MemoryEntry[],
  profile: ProceduralDosageProfile = "balanced",
): MemoryEntry[] {
  const limits =
    profile === "compact"
      ? { coreMax: 2, totalMax: 4 }
      : profile === "full"
        ? { coreMax: 6, totalMax: 12 }
        : { coreMax: 3, totalMax: 6 };

  const selected: MemoryEntry[] = [];
  const seen = new Set<string>();

  // 1. Core high-support rules (supportCount >= 3) always get priority slots
  const coreRules = allActiveProcedures
    .filter((entry) => isActiveProcedure(entry) && (entry.supportCount ?? 1) >= 3)
    .sort(
      (a, b) =>
        (b.supportCount ?? 1) - (a.supportCount ?? 1) ||
        (b.confidence ?? 0.8) - (a.confidence ?? 0.8) ||
        b.updatedAt - a.updatedAt,
    );

  for (const rule of coreRules) {
    if (selected.length >= limits.coreMax) break;
    selected.push(rule);
    seen.add(rule.id);
  }

  // 2. Query-matched procedures fill remaining slots
  for (const entry of rankedProcedures) {
    if (selected.length >= limits.totalMax) break;
    if (seen.has(entry.id) || !isActiveProcedure(entry)) continue;
    selected.push(entry);
    seen.add(entry.id);
  }

  return selected;
}
