import {
  createId,
  domainError,
  type MemoryEntry,
  MemoryEntrySchema,
  type NewMemoryInput,
} from "@web-assist/contracts";

import Dexie from "dexie";
import type { WebAssistDatabase } from "../../platform/storage/database";

export const MEMORY_SCOPE_MAX_CHARS = 4_000;
export const MEMORY_SUMMARY_INPUT_MAX_CHARS = 4_000;
export const MEMORY_SUMMARY_MAX_CHARS = 500;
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
    private readonly database: WebAssistDatabase,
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
        (candidate) => candidate.content.trim() === memory.content.trim(),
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
      .filter((memory) => memory.active !== false)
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
    const normalized = query.trim().toLocaleLowerCase().slice(0, 160);
    if (!normalized) return [];
    const characters = Array.from(normalized.slice(0, 128));
    const grams =
      characters.length <= 2
        ? [normalized]
        : characters.slice(0, -1).map((character, index) => character + characters[index + 1]);
    return (await (includeInactive ? this.listRecords(pageUrl) : this.relevantTo(pageUrl)))
      .map((record) => {
        const haystack = `${record.title ?? ""} ${record.content}`.toLocaleLowerCase();
        const score = haystack.includes(normalized)
          ? 20
          : grams.reduce((total, gram) => total + Number(haystack.includes(gram)), 0);
        return { record, score };
      })
      .filter(({ score }) => score > 0)
      .sort(
        (left, right) => right.score - left.score || compareMemoryOrder(left.record, right.record),
      )
      .slice(0, Math.min(20, Math.max(1, Math.floor(limit) || 8)))
      .map(({ record }) => ({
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
      }));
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
