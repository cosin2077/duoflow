import {
  createId,
  domainError,
  type MemoryEntry,
  MemoryEntrySchema,
  type NewMemoryInput,
} from "@duoflow/contracts";
import {
  applyProcedureFeedback,
  type ConsolidateProceduresPlan,
  decideSemanticUpsert,
  type ProcedureFeedbackAction,
  planProceduralConsolidation,
  type RawMessageForRecall,
  searchLexicalBm25,
} from "@duoflow/memory-core";

import Dexie from "dexie";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import { hydrateStoredMessages, type StoredMessageRecord } from "../../platform/storage/text-blobs";

export const MEMORY_SCOPE_MAX_CHARS = 32_000;
export const MEMORY_SUMMARY_INPUT_MAX_CHARS = 16_000;
export const MEMORY_SUMMARY_MAX_CHARS = 2_000;
export const MEMORY_SUMMARY_MAX_OUTPUT_TOKENS = 2_000;
export const MEMORY_SUMMARY_RESPONSE_START_TIMEOUT_MS = 30_000;
export const MEMORY_SUMMARY_STREAM_IDLE_TIMEOUT_MS = 15_000;

const MEMORY_SUMMARY_PREFIX = "[旧记忆总结] ";
const MEMORY_KEEP_BUDGET =
  MEMORY_SCOPE_MAX_CHARS - MEMORY_SUMMARY_PREFIX.length - MEMORY_SUMMARY_MAX_CHARS - 1;
const MEMORY_COMPACTION_PROVENANCE = "automatic-memory-compaction";

export interface MemorySummaryInput {
  scope: MemoryEntry["scope"];
  site?: string;
  pageUrl?: string;
  sessionId?: string;
  content: string;
}

export type MemorySummarizer = (
  input: MemorySummaryInput,
  signal: AbortSignal,
) => Promise<string | null>;

export function compareMemoryOrder(left: MemoryEntry, right: MemoryEntry): number {
  if (left.scope !== right.scope) return left.scope === "global" ? -1 : 1;
  const leftCompacted = left.provenance === MEMORY_COMPACTION_PROVENANCE;
  const rightCompacted = right.provenance === MEMORY_COMPACTION_PROVENANCE;
  if (leftCompacted !== rightCompacted) return leftCompacted ? -1 : 1;
  return (
    left.updatedAt - right.updatedAt ||
    left.createdAt - right.createdAt ||
    left.id.localeCompare(right.id)
  );
}

function dedupeProvenance(entries: readonly MemoryEntry[]): string[] {
  return [
    ...new Set(
      entries.flatMap((entry) => [...(entry.compactedProvenance ?? []), entry.provenance]),
    ),
  ].slice(-4_096);
}

function fallbackSummary(entries: readonly MemoryEntry[]): string {
  const candidates = entries.flatMap((entry) =>
    entry.content
      .split("\n")
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return "";
        const sentenceEnd = trimmed.search(/[。！？.!?]/u);
        return (sentenceEnd < 0 ? trimmed : trimmed.slice(0, sentenceEnd + 1)).slice(0, 100);
      })
      .filter(Boolean),
  );
  return candidates.join(" · ").slice(0, MEMORY_SUMMARY_MAX_CHARS);
}

function scopedEntries(
  entries: readonly MemoryEntry[],
  scope: MemoryEntry["scope"],
  site?: string,
): MemoryEntry[] {
  return entries
    .filter((entry) =>
      scope === "global" ? entry.scope === "global" : entry.scope === "site" && entry.site === site,
    )
    .sort(compareMemoryOrder);
}

function contentSize(entries: readonly MemoryEntry[]): number {
  return entries.reduce(
    (total, entry) => total + entry.content.length,
    Math.max(0, entries.length - 1),
  );
}

function withAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted)
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", abort);
    const abort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function keepNewest(entries: readonly MemoryEntry[]): {
  kept: MemoryEntry[];
  overflow: MemoryEntry[];
} {
  let remaining = MEMORY_KEEP_BUDGET;
  const kept: MemoryEntry[] = [];
  const overflow: MemoryEntry[] = [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry) continue;
    const separator = kept.length > 0 ? 1 : 0;
    if (entry.content.length + separator <= remaining) {
      kept.push(entry);
      remaining -= entry.content.length + separator;
      continue;
    }
    if (remaining > separator + 1) {
      const take = remaining - separator;
      const splitAt = Math.max(0, entry.content.length - take);
      overflow.unshift(
        MemoryEntrySchema.parse({
          ...entry,
          id: createId("memory"),
          content: entry.content.slice(0, splitAt),
        }),
      );
      kept.push(MemoryEntrySchema.parse({ ...entry, content: entry.content.slice(splitAt) }));
      remaining = 0;
    } else {
      overflow.unshift(entry);
    }
    overflow.unshift(...entries.slice(0, index));
    break;
  }
  return { kept: kept.reverse(), overflow };
}

export class MemoryService {
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
    private readonly summarize?: MemorySummarizer,
  ) {}

  async remember(
    input: NewMemoryInput,
    options: {
      pageUrl?: string;
      sessionId?: string;
      signal?: AbortSignal;
      beforeWrite?: () => Promise<void>;
      title?: string;
      active?: boolean;
    } = {},
  ): Promise<MemoryEntry> {
    return this.enqueue(() => this.rememberQueued(input, options));
  }

  private async rememberQueued(
    input: NewMemoryInput,
    options: {
      pageUrl?: string;
      sessionId?: string;
      signal?: AbortSignal;
      beforeWrite?: () => Promise<void>;
      title?: string;
      active?: boolean;
    },
  ): Promise<MemoryEntry> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const existing = await this.readScope(
        input.scope,
        input.scope === "site" ? input.site : undefined,
      );
      const timestamp = Math.max(
        this.now(),
        existing.reduce((latest, entry) => Math.max(latest, entry.updatedAt + 1), 0),
      );
      const memory = MemoryEntrySchema.parse({
        id: createId("memory"),
        ...input,
        title: options.title ?? input.content.split("\n", 1)[0]?.trim().slice(0, 100) ?? "",
        active: options.active ?? true,
        revision: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      const duplicate = existing.find(
        (candidate) =>
          candidate.active !== false &&
          candidate.validUntil === undefined &&
          candidate.content.trim() === memory.content.trim(),
      );
      if (duplicate) return duplicate;
      const next = [...existing, memory].sort(compareMemoryOrder);
      const persisted = await this.compactIfNeeded(
        next,
        memory.scope,
        memory.site,
        options.signal,
        options.pageUrl,
        options.sessionId ?? createId("session"),
      );
      options.signal?.throwIfAborted();
      await options.beforeWrite?.();
      options.signal?.throwIfAborted();
      if (
        await this.persistScope(memory.scope, memory.site, existing, persisted, options.beforeWrite)
      ) {
        return persisted.find(({ id }) => id === memory.id) ?? memory;
      }
    }
    throw domainError(
      "REVISION_CONFLICT",
      "Memory changed repeatedly during append; retry the write",
    );
  }

  async relevantTo(pageUrl: string): Promise<MemoryEntry[]> {
    const site = new URL(pageUrl).hostname;
    const [global, local] = await Promise.all([
      this.database.memories.where("scope").equals("global").toArray(),
      this.database.memories.where("site").equals(site).toArray(),
    ]);
    return [...global, ...local]
      .map((memory) => MemoryEntrySchema.parse(memory))
      .filter(
        (memory) =>
          memory.active !== false &&
          memory.validUntil === undefined &&
          memory.procedureStatus !== "retired" &&
          memory.procedureStatus !== "superseded",
      )
      .sort(compareMemoryOrder);
  }

  async listRecords(pageUrl: string): Promise<MemoryEntry[]> {
    const site = new URL(pageUrl).hostname;
    const rows = await this.database.memories.toArray();
    return rows
      .map((row) => MemoryEntrySchema.parse(row))
      .filter((row) => row.scope === "global" || row.site === site)
      .sort(compareMemoryOrder);
  }

  async manageRecord(
    id: MemoryEntry["id"],
    pageUrl: string,
    input: {
      action: "update" | "delete" | "enable" | "disable";
      expectedRevision: number;
      scope?: "global" | "site" | "all" | "both";
      content?: string;
      title?: string;
      active?: boolean;
    },
    beforeWrite: () => Promise<void>,
  ): Promise<{ ok: true; record?: MemoryEntry; deleted?: true }> {
    return this.enqueue(() =>
      this.database.transaction("rw", this.database.memories, async () => {
        await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
        const row = await this.database.memories.get(id);
        if (!row) throw domainError("NOT_FOUND", "记忆不存在");
        const current = MemoryEntrySchema.parse(row);
        const site = new URL(pageUrl).hostname;
        if (
          (current.scope === "site" && current.site !== site) ||
          (input.scope &&
            input.scope !== "all" &&
            input.scope !== "both" &&
            input.scope !== current.scope)
        )
          throw domainError("PERMISSION_DENIED", "记忆scope不属于当前页面");
        if ((current.revision ?? 1) !== input.expectedRevision)
          throw domainError("STALE_TARGET", "记忆revision已变化，请重新get");
        await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
        if (input.action === "delete") {
          await this.database.memories.delete(id);
          await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
          return { ok: true as const, deleted: true as const };
        }
        const content = input.content ?? current.content;
        const next = MemoryEntrySchema.parse({
          ...current,
          content,
          title:
            input.title === undefined
              ? (current.title ?? content.split("\n", 1)[0]?.slice(0, 100) ?? "")
              : input.title,
          active:
            input.action === "enable"
              ? true
              : input.action === "disable"
                ? false
                : (input.active ?? current.active ?? true),
          revision: (current.revision ?? 1) + 1,
          updatedAt: Math.max(this.now(), current.updatedAt + 1),
        });
        const others = await this.readScope(current.scope, current.site);
        if (
          contentSize([
            ...others.filter((entry) => entry.id !== id && entry.active !== false),
            ...(next.active === false ? [] : [next]),
          ]) > MEMORY_SCOPE_MAX_CHARS
        )
          throw domainError("QUOTA_EXCEEDED", "记忆超出当前scope预算，请先压缩或删除其他记录");
        await this.database.memories.put(next);
        await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
        return { ok: true as const, record: next };
      }),
    );
  }

  async search(
    pageUrl: string,
    query: string,
    limit = 8,
    includeInactive = false,
  ): Promise<
    Array<
      Pick<
        MemoryEntry,
        | "id"
        | "scope"
        | "site"
        | "title"
        | "verifiedAt"
        | "sourceConversationId"
        | "active"
        | "revision"
      > & { preview: string }
    >
  > {
    const normalized = query.trim().slice(0, 160);
    if (!normalized) return [];
    const pool = await (includeInactive ? this.listRecords(pageUrl) : this.relevantTo(pageUrl));
    const maxItems = Math.min(20, Math.max(1, Math.floor(limit) || 8));
    const hits = searchLexicalBm25(
      pool.map((record) => ({
        id: record.id,
        text: `${record.title ?? ""} ${record.entityId ?? ""} ${record.content} ${(record.tags ?? []).join(" ")}`,
        timestamp: record.updatedAt,
      })),
      normalized,
      { limit: maxItems, recencyWeight: 0.1, now: this.now() },
    );
    const byId = new Map<string, MemoryEntry>(pool.map((record) => [record.id, record]));
    return hits.flatMap((hit) => {
      const record = byId.get(hit.id);
      if (!record) return [];
      return [
        {
          id: record.id,
          scope: record.scope,
          ...(record.site === undefined ? {} : { site: record.site }),
          title: record.title ?? record.content.split("\n", 1)[0]?.slice(0, 100) ?? "",
          preview: record.content.slice(0, 180),
          active: record.active !== false,
          revision: record.revision ?? 1,
          ...(record.verifiedAt === undefined ? {} : { verifiedAt: record.verifiedAt }),
          ...(record.sourceConversationId === undefined
            ? {}
            : { sourceConversationId: record.sourceConversationId }),
        },
      ];
    });
  }

  async get(
    id: MemoryEntry["id"],
    pageUrl: string,
    includeInactive = false,
  ): Promise<MemoryEntry | undefined> {
    const entry = await this.database.memories.get(id);
    if (entry === undefined) return undefined;
    const parsed = MemoryEntrySchema.parse(entry);
    const site = new URL(pageUrl).hostname;
    if (
      (!includeInactive && parsed.active === false) ||
      (parsed.scope === "site" && parsed.site !== site)
    )
      return undefined;
    return parsed;
  }

  async updateMetadata(
    id: MemoryEntry["id"],
    pageUrl: string,
    patch: {
      title?: string;
      active?: boolean;
      expectedRevision?: number;
      scope?: "global" | "site" | "all" | "both";
    },
    beforeWrite?: () => Promise<void>,
  ): Promise<
    | { ok: true; record: MemoryEntry }
    | { ok: false; code: "memory_not_found" | "memory_conflict"; revision?: number }
  > {
    return this.enqueue(() =>
      this.database.transaction("rw", this.database.memories, async () => {
        if (beforeWrite) await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
        const currentRow = await this.database.memories.get(id);
        if (currentRow === undefined) return { ok: false, code: "memory_not_found" };
        const current = MemoryEntrySchema.parse(currentRow);
        const site = new URL(pageUrl).hostname;
        if (current.scope === "site" && current.site !== site) {
          return { ok: false, code: "memory_not_found" };
        }
        if (
          patch.scope !== undefined &&
          patch.scope !== "all" &&
          patch.scope !== "both" &&
          patch.scope !== current.scope
        ) {
          return { ok: false, code: "memory_not_found" };
        }
        const revision = current.revision ?? 1;
        if (patch.expectedRevision !== undefined && patch.expectedRevision !== revision) {
          return { ok: false, code: "memory_conflict", revision };
        }
        const timestamp = Math.max(this.now(), current.updatedAt + 1);
        const next = MemoryEntrySchema.parse({
          ...current,
          ...(patch.title === undefined ? {} : { title: patch.title.trim().slice(0, 100) }),
          ...(patch.active === undefined ? {} : { active: patch.active }),
          revision: revision + 1,
          updatedAt: timestamp,
        });
        const scoped = await this.readScope(current.scope, current.site);
        if (
          contentSize([
            ...scoped.filter((entry) => entry.id !== id && entry.active !== false),
            ...(next.active === false ? [] : [next]),
          ]) > MEMORY_SCOPE_MAX_CHARS
        )
          throw domainError("QUOTA_EXCEEDED", "记忆超过scope预算，重新启用前请先清理其他记录");
        await this.database.memories.put(next);
        if (beforeWrite) await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
        return { ok: true, record: next };
      }),
    );
  }

  async update(
    id: MemoryEntry["id"],
    content: string,
    options: { sessionId?: string; signal?: AbortSignal } = {},
  ): Promise<MemoryEntry> {
    return this.enqueue(async () => {
      const current = await this.database.memories.get(id);
      if (!current) throw new Error("Memory not found");
      const existing = await this.readScope(current.scope, current.site);
      const timestamp = Math.max(
        this.now(),
        existing.reduce((latest, entry) => Math.max(latest, entry.updatedAt + 1), 0),
      );
      const parsed = MemoryEntrySchema.parse({
        ...current,
        content,
        revision: (current.revision ?? 1) + 1,
        updatedAt: timestamp,
      });
      const next = existing.map((entry) => (entry.id === id ? parsed : entry));
      const persisted = await this.compactIfNeeded(
        next,
        parsed.scope,
        parsed.site,
        options.signal,
        undefined,
        options.sessionId ?? createId("session"),
      );
      if (!(await this.persistScope(parsed.scope, parsed.site, existing, persisted))) {
        throw domainError("REVISION_CONFLICT", "Memory changed while updating; retry the write");
      }
      return persisted.find(({ id: entryId }) => entryId === id) ?? parsed;
    });
  }

  async removeMatching(
    pageUrl: string,
    scopes: readonly MemoryEntry["scope"][],
    contains: string,
    beforeWrite?: () => Promise<void>,
  ): Promise<Array<{ scope: MemoryEntry["scope"]; removed: number }>> {
    return this.enqueue(async () => {
      const selectedScopes = new Set(scopes);
      return this.database.transaction("rw", this.database.memories, async () => {
        if (beforeWrite) await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
        const site = new URL(pageUrl).hostname;
        const [global, local] = await Promise.all([
          this.database.memories.where("scope").equals("global").toArray(),
          this.database.memories.where("site").equals(site).toArray(),
        ]);
        const matches = [...global, ...local]
          .map((memory) => MemoryEntrySchema.parse(memory))
          .filter(
            (memory) => selectedScopes.has(memory.scope) && memory.content.includes(contains),
          );
        await this.database.memories.bulkDelete(matches.map(({ id }) => id));
        if (beforeWrite) await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
        return scopes.flatMap((scope) => {
          const removed = matches.filter((memory) => memory.scope === scope).length;
          return removed === 0 ? [] : [{ scope, removed }];
        });
      });
    });
  }

  async remove(id: MemoryEntry["id"]): Promise<void> {
    return this.enqueue(() => this.database.memories.delete(id));
  }

  /**
   * Bi-temporal semantic fact upsert:
   * - Reinforces identical/near-identical unchanged facts without creating duplicates.
   * - Supersedes conflicting or updated facts by setting `validUntil`, `active: false`,
   *   and `supersededBy` on the stale record while inserting the new valid record.
   */
  async upsertSemanticFact(input: {
    scope: "global" | "site";
    site?: string | undefined;
    entityId?: string | undefined;
    title?: string | undefined;
    content: string;
    confidence?: number | undefined;
    isConflictOrUpdate?: boolean | undefined;
    tags?: string[] | undefined;
    provenance: string;
    sourceConversationId?: MemoryEntry["sourceConversationId"];
  }): Promise<{
    action: "inserted" | "reinforced" | "superseded";
    record: MemoryEntry;
    supersededId?: string;
  }> {
    return this.enqueue(async () => {
      const scope = input.scope === "site" && input.site ? "site" : "global";
      const site = scope === "site" ? input.site : undefined;
      const existing = await this.readScope(scope, site);
      const activeSemantics = existing.filter(
        (entry) =>
          entry.active !== false &&
          entry.validUntil === undefined &&
          (entry.kind === undefined || entry.kind === "semantic"),
      );
      const decision = decideSemanticUpsert(
        activeSemantics.map((entry) => ({
          id: entry.id,
          entityId: entry.entityId,
          content: entry.content,
        })),
        {
          entityId: input.entityId,
          content: input.content,
          isConflictOrUpdate: input.isConflictOrUpdate,
        },
      );
      const now = Math.max(
        this.now(),
        existing.reduce((latest, entry) => Math.max(latest, entry.updatedAt + 1), 0),
      );

      if (decision.action === "reinforce") {
        const matched = existing.find((entry) => entry.id === decision.matchedId);
        if (matched) {
          const reinforced = MemoryEntrySchema.parse({
            ...matched,
            kind: "semantic",
            ...(input.entityId && !matched.entityId ? { entityId: input.entityId } : {}),
            confidence: Math.min(0.99, Number(((matched.confidence ?? 0.85) + 0.03).toFixed(3))),
            revision: (matched.revision ?? 1) + 1,
            updatedAt: now,
          });
          await this.database.memories.put(reinforced);
          return { action: "reinforced", record: reinforced };
        }
      }

      const newRecord = MemoryEntrySchema.parse({
        id: createId("memory"),
        scope,
        ...(site ? { site } : {}),
        kind: "semantic",
        ...(input.entityId ? { entityId: input.entityId.slice(0, 160) } : {}),
        title: (input.title ?? input.content.split("\n", 1)[0] ?? "").trim().slice(0, 100),
        content: input.content.trim().slice(0, 4_000),
        active: true,
        revision: 1,
        confidence: input.confidence ?? 0.85,
        validFrom: now,
        ...(input.tags && input.tags.length > 0 ? { tags: input.tags.slice(0, 12) } : {}),
        ...(input.sourceConversationId ? { sourceConversationId: input.sourceConversationId } : {}),
        provenance: input.provenance.slice(0, 500),
        createdAt: now,
        updatedAt: now,
      });

      let supersededId: string | undefined;
      const next = [...existing];
      if (decision.action === "supersede") {
        const staleIndex = next.findIndex((entry) => entry.id === decision.matchedId);
        if (staleIndex >= 0) {
          const stale = next[staleIndex]!;
          supersededId = stale.id;
          next[staleIndex] = MemoryEntrySchema.parse({
            ...stale,
            active: false,
            validUntil: now,
            supersededBy: newRecord.id,
            revision: (stale.revision ?? 1) + 1,
            updatedAt: now,
          });
        }
      }

      next.push(newRecord);
      const compacted = await this.compactIfNeeded(next.sort(compareMemoryOrder), scope, site);
      await this.database.transaction("rw", this.database.memories, async () => {
        const nextIds = new Set(compacted.map((entry) => entry.id));
        const removed = existing.filter((entry) => !nextIds.has(entry.id)).map((entry) => entry.id);
        if (removed.length > 0) await this.database.memories.bulkDelete(removed);
        await this.database.memories.bulkPut(compacted);
      });

      return {
        action: supersededId ? "superseded" : "inserted",
        record: newRecord,
        ...(supersededId ? { supersededId } : {}),
      };
    });
  }

  /**
   * Upserts the single active profile Memory Card for a given `(scope, site)`.
   */
  async upsertMemoryCard(input: {
    scope: "global" | "site";
    site?: string | undefined;
    title?: string | undefined;
    content: string;
    provenance: string;
  }): Promise<MemoryEntry> {
    return this.enqueue(async () => {
      const scope = input.scope === "site" && input.site ? "site" : "global";
      const site = scope === "site" ? input.site : undefined;
      const existing = await this.readScope(scope, site);
      const existingCard = existing.find(
        (entry) =>
          entry.kind === "card" && entry.active !== false && entry.validUntil === undefined,
      );
      const now = Math.max(
        this.now(),
        existing.reduce((latest, entry) => Math.max(latest, entry.updatedAt + 1), 0),
      );
      const nextCard = MemoryEntrySchema.parse(
        existingCard
          ? {
              ...existingCard,
              title: (
                input.title ??
                existingCard.title ??
                (site ? `${site} 站点画像` : "核心用户画像卡")
              )
                .trim()
                .slice(0, 100),
              content: input.content.trim().slice(0, 2_000),
              provenance: input.provenance.slice(0, 500),
              revision: (existingCard.revision ?? 1) + 1,
              updatedAt: now,
            }
          : {
              id: createId("memory"),
              scope,
              ...(site ? { site } : {}),
              kind: "card",
              entityId: site ? `card.site.${site}` : "card.global.user",
              title: (input.title ?? (site ? `${site} 站点画像` : "核心用户画像卡"))
                .trim()
                .slice(0, 100),
              content: input.content.trim().slice(0, 2_000),
              active: true,
              revision: 1,
              confidence: 0.92,
              validFrom: now,
              provenance: input.provenance.slice(0, 500),
              createdAt: now,
              updatedAt: now,
            },
      );
      await this.database.memories.put(nextCard);
      return nextCard;
    });
  }

  /**
   * Applies upvote / downvote / retire / restore governance on a procedural memory.
   */
  async applyProceduralFeedback(
    id: MemoryEntry["id"],
    action: ProcedureFeedbackAction,
  ): Promise<MemoryEntry> {
    return this.enqueue(async () => {
      const row = await this.database.memories.get(id);
      if (!row) throw domainError("NOT_FOUND", "记忆记录不存在");
      const current = MemoryEntrySchema.parse(row);
      const updated = MemoryEntrySchema.parse(applyProcedureFeedback(current, action, this.now()));
      await this.database.memories.put(updated);
      return updated;
    });
  }

  /**
   * Runs support-conserving lossless procedural consolidation across active procedural memories.
   */
  async consolidateProcedures(options?: {
    scope?: "global" | "site";
    site?: string;
  }): Promise<ConsolidateProceduresPlan> {
    return this.enqueue(async () => {
      const rows = await this.database.memories.toArray();
      const parsed = rows.flatMap((row) => {
        const result = MemoryEntrySchema.safeParse(row);
        return result.success ? [result.data] : [];
      });
      const filtered = parsed.filter((entry) => {
        if (options?.scope && entry.scope !== options.scope) return false;
        if (options?.site && entry.site !== options.site) return false;
        return true;
      });
      const plan = planProceduralConsolidation(filtered, { now: this.now() });
      if (plan.updates.length > 0) {
        const toPut = plan.updates.flatMap((cluster) => [
          MemoryEntrySchema.parse(cluster.canonical),
          ...cluster.absorbed.map((item) => MemoryEntrySchema.parse(item)),
        ]);
        await this.database.memories.bulkPut(toPut);
      }
      return plan;
    });
  }

  /**
   * Loads recent completed user/assistant verbatim messages across conversations
   * for fast-path cognitive Auto-Hydrate recall (zero LLM calls on write).
   */
  async loadRecentRawMessages(options?: {
    maxMessages?: number;
    excludeConversationId?: string;
  }): Promise<RawMessageForRecall[]> {
    const maxMessages = Math.max(20, Math.min(800, options?.maxMessages ?? 300));
    const [conversations, messages] = await Promise.all([
      this.database.conversations.toArray(),
      this.database.messages.orderBy("createdAt").reverse().limit(maxMessages).toArray(),
    ]);
    const convById = new Map(conversations.map((conv) => [conv.id, conv]));
    const candidateRows = (messages as StoredMessageRecord[]).filter((msg) => {
      if (msg.role !== "user" && msg.role !== "assistant") return false;
      if (msg.kind === "notice" || msg.contextSummary !== undefined) return false;
      if (msg.status !== undefined && msg.status !== "complete") return false;
      if (options?.excludeConversationId && msg.conversationId === options.excludeConversationId) {
        return false;
      }
      const conv = convById.get(msg.conversationId);
      return conv?.ephemeralTask !== true;
    });
    const hydrated = await hydrateStoredMessages(this.database, candidateRows);
    const result: RawMessageForRecall[] = [];
    for (const msg of hydrated) {
      const conv = convById.get(msg.conversationId);
      const content = msg.content.trim();
      if (!content) continue;
      result.push({
        id: msg.id,
        conversationId: msg.conversationId,
        conversationTitle: conv?.title,
        role: msg.role as "user" | "assistant",
        content: content.slice(0, 1_200),
        createdAt: msg.createdAt,
        site: conv?.siteOrigin,
      });
    }
    return result;
  }

  /**
   * Verbatim MessageLog lookup for exact evidence verification (`lookup_messages`).
   */
  async lookupMessages(input: {
    conversationId?: string | undefined;
    messageId?: string | undefined;
    query?: string | undefined;
    window?: number | undefined;
    limit?: number | undefined;
    excludeConversationId?: string | undefined;
  }): Promise<
    Array<{
      conversationId: string;
      conversationTitle?: string | undefined;
      messageId: string;
      role: "user" | "assistant";
      content: string;
      createdAt: number;
    }>
  > {
    const windowSize = Math.max(0, Math.min(5, Math.floor(input.window ?? 1)));
    const limit = Math.max(1, Math.min(20, Math.floor(input.limit ?? 6)));

    if (input.conversationId) {
      const [conv, rows] = await Promise.all([
        this.database.conversations.get(input.conversationId as never),
        this.database.messages
          .where("conversationId")
          .equals(input.conversationId)
          .sortBy("createdAt"),
      ]);
      const clean = rows.filter(
        (m) =>
          (m.role === "user" || m.role === "assistant") &&
          m.kind !== "notice" &&
          m.contextSummary === undefined &&
          m.content.trim().length > 0,
      );
      if (input.messageId) {
        const idx = clean.findIndex((m) => m.id === input.messageId);
        if (idx < 0) return [];
        const slice = clean.slice(Math.max(0, idx - windowSize), idx + windowSize + 1);
        return slice.map((m) => ({
          conversationId: m.conversationId,
          ...(conv?.title ? { conversationTitle: conv.title } : {}),
          messageId: m.id,
          role: m.role as "user" | "assistant",
          content: m.content.slice(0, 1_500),
          createdAt: m.createdAt,
        }));
      }
      return clean.slice(-limit).map((m) => ({
        conversationId: m.conversationId,
        ...(conv?.title ? { conversationTitle: conv.title } : {}),
        messageId: m.id,
        role: m.role as "user" | "assistant",
        content: m.content.slice(0, 1_500),
        createdAt: m.createdAt,
      }));
    }

    if (!input.query?.trim()) return [];
    const raw = await this.loadRecentRawMessages({
      maxMessages: 500,
      ...(input.excludeConversationId
        ? { excludeConversationId: input.excludeConversationId }
        : {}),
    });
    const hits = searchLexicalBm25(
      raw.map((m) => ({
        id: m.id,
        text: `${m.conversationTitle ?? ""} ${m.content}`,
        timestamp: m.createdAt,
      })),
      input.query,
      { limit, recencyWeight: 0.06, now: this.now() },
    );
    const byId = new Map(raw.map((m) => [m.id, m]));
    return hits.flatMap((hit) => {
      const m = byId.get(hit.id);
      if (!m) return [];
      return [
        {
          conversationId: m.conversationId,
          ...(m.conversationTitle ? { conversationTitle: m.conversationTitle } : {}),
          messageId: m.id,
          role: m.role,
          content: m.content.slice(0, 1_500),
          createdAt: m.createdAt,
        },
      ];
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.catch(() => undefined).then(operation);
    this.writeQueue = result.catch(() => undefined);
    return result;
  }

  private async readScope(scope: MemoryEntry["scope"], site?: string): Promise<MemoryEntry[]> {
    const rows =
      scope === "global"
        ? await this.database.memories.where("scope").equals("global").toArray()
        : await this.database.memories
            .where("site")
            .equals(site ?? "")
            .toArray();
    return scopedEntries(
      rows.map((entry) => MemoryEntrySchema.parse(entry)),
      scope,
      site,
    );
  }

  private async compactIfNeeded(
    entries: MemoryEntry[],
    scope: MemoryEntry["scope"],
    site: string | undefined,
    parentSignal?: AbortSignal,
    pageUrl?: string,
    sessionId?: string,
  ): Promise<MemoryEntry[]> {
    const inactive = entries.filter((entry) => entry.active === false);
    const active = entries.filter((entry) => entry.active !== false);
    if (contentSize(active) <= MEMORY_SCOPE_MAX_CHARS) return entries;
    const { kept, overflow } = keepNewest(active);
    const summarizedInput = overflow
      .map((entry) => entry.content)
      .join("\n")
      .slice(-MEMORY_SUMMARY_INPUT_MAX_CHARS);
    const timeoutSignal = AbortSignal.timeout(
      MEMORY_SUMMARY_RESPONSE_START_TIMEOUT_MS + MEMORY_SUMMARY_STREAM_IDLE_TIMEOUT_MS,
    );
    const signal = parentSignal ? AbortSignal.any([parentSignal, timeoutSignal]) : timeoutSignal;
    let summary: string | null = null;
    try {
      parentSignal?.throwIfAborted();
      summary = this.summarize
        ? await withAbort(
            this.summarize(
              {
                scope,
                ...(site === undefined ? {} : { site }),
                ...(pageUrl === undefined ? {} : { pageUrl }),
                ...(sessionId === undefined ? {} : { sessionId }),
                content: summarizedInput,
              },
              signal,
            ),
            signal,
          )
        : null;
      parentSignal?.throwIfAborted();
    } catch (error) {
      if (parentSignal?.aborted) throw error;
      summary = null;
    }
    const compacted = (summary?.trim() || fallbackSummary(overflow)).slice(
      0,
      MEMORY_SUMMARY_MAX_CHARS,
    );
    const compactedEntry = MemoryEntrySchema.parse({
      id: createId("memory"),
      scope,
      ...(site === undefined ? {} : { site }),
      content: `${MEMORY_SUMMARY_PREFIX}${compacted}`,
      provenance: MEMORY_COMPACTION_PROVENANCE,
      compactedProvenance: dedupeProvenance(overflow),
      createdAt: Math.max(0, (kept[0]?.createdAt ?? this.now()) - 1),
      updatedAt: this.now(),
    });
    return [...inactive, ...kept, compactedEntry].sort(compareMemoryOrder);
  }

  private async persistScope(
    scope: MemoryEntry["scope"],
    site: string | undefined,
    previous: readonly MemoryEntry[],
    next: readonly MemoryEntry[],
    beforeWrite?: () => Promise<void>,
  ): Promise<boolean> {
    let committed = false;
    await this.database.transaction("rw", this.database.memories, async () => {
      const current = await this.readScope(scope, site);
      if (
        current.length !== previous.length ||
        current.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(previous[index]))
      ) {
        return;
      }
      const nextIds = new Set(next.map(({ id }) => id));
      const removed = previous.filter(({ id }) => !nextIds.has(id)).map(({ id }) => id);
      if (removed.length > 0) await this.database.memories.bulkDelete(removed);
      await this.database.memories.bulkPut(next.map((entry) => MemoryEntrySchema.parse(entry)));
      if (beforeWrite) await Dexie.waitFor(Dexie.ignoreTransaction(beforeWrite));
      committed = true;
    });
    if (!committed) return false;
    const total = contentSize(
      (await this.readScope(scope, site)).filter((entry) => entry.active !== false),
    );
    if (total > MEMORY_SCOPE_MAX_CHARS) throw new Error("Memory scope exceeded its storage budget");
    return true;
  }
}
