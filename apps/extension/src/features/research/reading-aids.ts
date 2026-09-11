import {
  createId,
  domainError,
  isReadingAidRecord,
  type ReadingAidCandidate,
  ReadingAidCandidateSchema,
  type ReadingAidPatch,
  ReadingAidPatchSchema,
  type ReadingAidRecord,
  type ResearchAnchorRecord,
  ResearchAnchorRecordSchema,
  readingAidTranslation,
  type TextQuoteAnchor,
  TextQuoteAnchorSchema,
} from "@web-assist/contracts";
import Dexie from "dexie";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { normalizePageKey } from "./text-quote";

export const MAX_READING_AIDS = 200;
export const MAX_READING_AIDS_BYTES = 512 * 1024;

export type ReadingAidLocation =
  | { status: "found"; anchor: TextQuoteAnchor }
  | { status: "missing"; error?: string }
  | { status: "ambiguous"; matches?: number; error?: string };

export type ReadingAidLocator = (
  candidate: ReadingAidCandidate,
  pageKey: string,
) => ReadingAidLocation | Promise<ReadingAidLocation>;

export interface ReadingAidPageIdentity {
  pageKey: string;
  documentId?: string;
}

export interface ReadingAidPreviewInput {
  pageUrl: string;
  items: readonly unknown[];
  locate?: ReadingAidLocator;
}

export type ReadingAidPreviewStatus =
  | "ready"
  | "existing"
  | "ambiguous"
  | "not_found"
  | "conflict"
  | "invalid";

export interface ReadingAidPreviewItem {
  index: number;
  status: ReadingAidPreviewStatus;
  candidate?: ReadingAidCandidate;
  anchor?: TextQuoteAnchor;
  operation?: "add" | "update";
  existingId?: ReadingAidRecord["id"];
  error?: string;
}

export interface ReadingAidPreviewSummary {
  total: number;
  ready: number;
  existing: number;
  ambiguous: number;
  not_found: number;
  conflict: number;
  invalid: number;
}

export type ReadingAidPreviewResult =
  | {
      ok: true;
      pageKey: string;
      items: ReadingAidPreviewItem[];
      summary: ReadingAidPreviewSummary;
    }
  | {
      ok: false;
      code:
        | "reading_aid_invalid"
        | "reading_aid_batch_limit"
        | "reading_aid_count_limit"
        | "reading_aid_size_limit";
      error: string;
      pageKey?: string;
      items?: ReadingAidPreviewItem[];
      summary?: ReadingAidPreviewSummary;
    };

export interface ReadingAidApplyInput extends ReadingAidPreviewInput {
  documentId?: string;
  isCurrent?: (identity: ReadingAidPageIdentity) => boolean | Promise<boolean>;
  render?: (record: ReadingAidRecord, anchor: TextQuoteAnchor) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface ReadingAidApplyItem {
  record: ReadingAidRecord;
  anchor: TextQuoteAnchor;
  operation: "add" | "update";
}

export type ReadingAidApplyResult =
  | {
      ok: true;
      pageKey: string;
      saved: number;
      added: number;
      updated: number;
      rendered: number;
      renderFailed: number;
      renderFailures: Array<{ id: ReadingAidRecord["id"]; error: string }>;
      items: ReadingAidApplyItem[];
      summary: ReadingAidPreviewSummary;
      cancelled?: boolean;
    }
  | Extract<ReadingAidPreviewResult, { ok: false }>;

export interface ReadingAidUpdateInput {
  pageUrl: string;
  patch: unknown;
}

function httpPageKey(pageUrl: string): string {
  let pageKey: string;
  try {
    pageKey = normalizePageKey(pageUrl);
  } catch {
    throw domainError("INVALID_MESSAGE", "Reading aid page URL is invalid");
  }
  const protocol = new URL(pageKey).protocol;
  if (protocol !== "http:" && protocol !== "https:") {
    throw domainError("UNSUPPORTED_PAGE", "Reading aids require an HTTP(S) page");
  }
  return pageKey;
}

function candidateContext(candidate: ReadingAidCandidate):
  | {
      before?: string;
      after?: string;
      paragraph?: string;
      title?: string;
      url?: string;
    }
  | undefined {
  const context = candidate.context;
  if (!context) return undefined;
  return {
    ...(context.before === undefined ? {} : { before: context.before }),
    ...(context.after === undefined ? {} : { after: context.after }),
    ...(context.paragraph === undefined ? {} : { paragraph: context.paragraph }),
    ...(context.title === undefined ? {} : { title: context.title }),
    ...(context.url === undefined ? {} : { url: context.url }),
  };
}

function candidateBefore(candidate: ReadingAidCandidate): string {
  return candidate.before ?? candidate.context?.before ?? "";
}

function candidateAfter(candidate: ReadingAidCandidate): string {
  return candidate.after ?? candidate.context?.after ?? "";
}

function recordBefore(record: ReadingAidRecord): string {
  return record.context?.before ?? record.anchor.prefix;
}

function recordAfter(record: ReadingAidRecord): string {
  return record.context?.after ?? record.anchor.suffix;
}

function candidateKey(pageKey: string, candidate: ReadingAidCandidate): string {
  return [pageKey, candidate.text, candidateBefore(candidate), candidateAfter(candidate)].join(
    "\u001f",
  );
}

function recordKey(record: ReadingAidRecord): string {
  return [record.pageKey, record.anchor.exact, recordBefore(record), recordAfter(record)].join(
    "\u001f",
  );
}

function mergeSources(
  current: ReadingAidRecord["sources"],
  incoming: ReadingAidCandidate["sources"],
): ReadingAidRecord["sources"] {
  const merged = new Map<string, ReadingAidRecord["sources"][number]>();
  for (const source of [...current, ...incoming]) {
    if (!merged.has(source.url)) merged.set(source.url, source);
  }
  return [...merged.values()].slice(0, 5);
}

function mergeCandidates(
  current: ReadingAidCandidate,
  incoming: ReadingAidCandidate,
): ReadingAidCandidate {
  const context = current.context ?? incoming.context;
  return ReadingAidCandidateSchema.parse({
    kind:
      current.kind === "explanation" || incoming.kind === "explanation"
        ? "explanation"
        : "translation",
    text: current.text,
    ...(candidateBefore(current) ? { before: candidateBefore(current) } : {}),
    ...(candidateAfter(current) ? { after: candidateAfter(current) } : {}),
    ...((incoming.translation ?? current.translation)
      ? { translation: incoming.translation ?? current.translation }
      : {}),
    explanation: incoming.explanation || current.explanation,
    sources: mergeSources(current.sources, incoming.sources),
    ...(context === undefined ? {} : { context }),
    source: incoming.source,
  });
}

function mergeRecord(
  record: ReadingAidRecord,
  candidate: ReadingAidCandidate,
  now: number,
): ReadingAidRecord {
  const translation = candidate.translation ?? readingAidTranslation(record);
  return ResearchAnchorRecordSchema.parse({
    ...record,
    kind:
      record.kind === "explanation" || candidate.kind === "explanation"
        ? "explanation"
        : "translation",
    ...(translation ? { translation } : {}),
    explanation: candidate.explanation || record.explanation,
    sources: mergeSources(record.sources, candidate.sources),
    ...(candidate.context === undefined ? {} : { context: candidate.context }),
    source: candidate.source,
    updatedAt: now,
  }) as ReadingAidRecord;
}

function makeRecord(
  pageKey: string,
  candidate: ReadingAidCandidate,
  anchor: TextQuoteAnchor,
  now: number,
): ReadingAidRecord {
  const context = candidateContext(candidate);
  return ResearchAnchorRecordSchema.parse({
    id: createId("research"),
    pageKey,
    anchor,
    kind: candidate.kind,
    ...(candidate.translation === undefined ? {} : { translation: candidate.translation }),
    explanation: candidate.explanation,
    sources: candidate.sources,
    ...(context === undefined ? {} : { context }),
    source: candidate.source,
    createdAt: now,
    updatedAt: now,
  }) as ReadingAidRecord;
}

function anchorOverlap(left: TextQuoteAnchor, right: TextQuoteAnchor): boolean {
  return left.start < right.end && right.start < left.end;
}

function anchorEqual(left: TextQuoteAnchor, right: TextQuoteAnchor): boolean {
  return left.start === right.start && left.end === right.end;
}

function summary(items: readonly ReadingAidPreviewItem[]): ReadingAidPreviewSummary {
  return {
    total: items.length,
    ready: items.filter((item) => item.status === "ready").length,
    existing: items.filter((item) => item.status === "existing").length,
    ambiguous: items.filter((item) => item.status === "ambiguous").length,
    not_found: items.filter((item) => item.status === "not_found").length,
    conflict: items.filter((item) => item.status === "conflict").length,
    invalid: items.filter((item) => item.status === "invalid").length,
  };
}

function bytesOf(records: readonly ReadingAidRecord[]): number {
  const payload = JSON.stringify(records);
  if (typeof TextEncoder === "function") return new TextEncoder().encode(payload).byteLength;
  return unescape(encodeURIComponent(payload)).length;
}

function checkCapacity(
  records: readonly ReadingAidRecord[],
):
  | { ok: true }
  | { ok: false; code: "reading_aid_count_limit" | "reading_aid_size_limit"; error: string } {
  if (records.length > MAX_READING_AIDS) {
    return {
      ok: false,
      code: "reading_aid_count_limit",
      error: `页面理解记录不能超过 ${MAX_READING_AIDS} 条`,
    };
  }
  if (bytesOf(records) > MAX_READING_AIDS_BYTES) {
    return {
      ok: false,
      code: "reading_aid_size_limit",
      error: "页面理解记录超过 512 KiB 容量限制",
    };
  }
  return { ok: true };
}

function safeCandidate(
  input: unknown,
): { ok: true; candidate: ReadingAidCandidate } | { ok: false; error: string } {
  const parsed = ReadingAidCandidateSchema.safeParse(input);
  if (parsed.success) return { ok: true, candidate: parsed.data };
  return { ok: false, error: "阅读辅助候选字段无效" };
}

export function isReadingAidCandidate(input: unknown): input is ReadingAidCandidate {
  return ReadingAidCandidateSchema.safeParse(input).success;
}

export function createReadingAidKey(pageUrl: string, candidate: ReadingAidCandidate): string {
  return candidateKey(httpPageKey(pageUrl), ReadingAidCandidateSchema.parse(candidate));
}

export class ReadingAidService {
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async previewBatch(input: ReadingAidPreviewInput): Promise<ReadingAidPreviewResult> {
    const pageKey = httpPageKey(input.pageUrl);
    if (input.items.length > 30) {
      return {
        ok: false,
        code: "reading_aid_batch_limit",
        error: "单批最多 30 条",
        pageKey,
      };
    }
    const records = await this.readPageRecords(pageKey);
    const results: ReadingAidPreviewItem[] = [];
    const seen = new Map<string, ReadingAidPreviewItem>();

    for (const [index, raw] of input.items.entries()) {
      const normalized = safeCandidate(raw);
      if (!normalized.ok) {
        results.push({ index, status: "invalid", error: normalized.error });
        continue;
      }
      const candidate = normalized.candidate;
      const key = candidateKey(pageKey, candidate);
      const duplicate = seen.get(key);
      if (duplicate) {
        if (duplicate.candidate && duplicate.candidate.kind !== candidate.kind) {
          duplicate.candidate = mergeCandidates(duplicate.candidate, candidate);
          duplicate.error = "已与同范围候选合并";
        } else {
          duplicate.status = "conflict";
          duplicate.error = "批次内重复";
        }
        results.push({
          index,
          status: "conflict",
          candidate,
          error:
            duplicate.candidate && duplicate.candidate.kind !== candidate.kind
              ? "已与同范围候选合并"
              : "批次内重复",
        });
        continue;
      }

      const item: ReadingAidPreviewItem = { index, status: "ready", candidate };
      seen.set(key, item);
      results.push(item);
    }

    for (const item of results.filter((entry) => entry.status === "ready")) {
      const candidate = item.candidate;
      if (!candidate) continue;
      const existing = records.find(
        (record) => recordKey(record) === candidateKey(pageKey, candidate),
      );
      if (existing && existing.kind === candidate.kind) {
        item.status = "existing";
        item.existingId = existing.id;
        item.anchor = existing.anchor;
        continue;
      }
      if (!input.locate) {
        item.status = "not_found";
        item.error = "当前页面未提供锚点定位器";
        continue;
      }
      let location: ReadingAidLocation;
      try {
        location = await input.locate(candidate, pageKey);
      } catch {
        location = { status: "missing" };
      }
      if (location.status === "ambiguous") {
        item.status = "ambiguous";
        item.error = location.error ?? "原文定位存在多个匹配项";
        continue;
      }
      if (location.status !== "found") {
        item.status = "not_found";
        item.error = location.error ?? "原文无法定位";
        continue;
      }
      const parsedAnchor = TextQuoteAnchorSchema.safeParse(location.anchor);
      if (!parsedAnchor.success || parsedAnchor.data.exact !== candidate.text) {
        item.status = "not_found";
        item.error = "定位器返回的原文与候选不一致";
        continue;
      }
      item.anchor = parsedAnchor.data;
      item.status = "ready";
      if (existing) {
        item.operation = "update";
        item.existingId = existing.id;
        item.candidate = mergeCandidates(
          {
            kind: existing.kind,
            text: existing.anchor.exact,
            ...(recordBefore(existing) ? { before: recordBefore(existing) } : {}),
            ...(recordAfter(existing) ? { after: recordAfter(existing) } : {}),
            ...(readingAidTranslation(existing)
              ? { translation: readingAidTranslation(existing) }
              : {}),
            explanation: existing.explanation ?? "待补充解释",
            sources: existing.sources,
            ...(existing.context === undefined ? {} : { context: existing.context }),
            source: existing.source,
          },
          candidate,
        );
      } else {
        item.operation = "add";
      }
    }

    const accepted = results
      .filter(
        (
          item,
        ): item is ReadingAidPreviewItem & {
          anchor: TextQuoteAnchor;
          candidate: ReadingAidCandidate;
        } => item.status === "ready" && item.anchor !== undefined && item.candidate !== undefined,
      )
      .sort(
        (left, right) =>
          left.anchor.end - left.anchor.start - (right.anchor.end - right.anchor.start) ||
          left.index - right.index,
      );
    const retained: typeof accepted = [];
    for (const item of accepted) {
      const conflict = retained.find((current) => anchorOverlap(current.anchor, item.anchor));
      if (!conflict) {
        retained.push(item);
        continue;
      }
      if (anchorEqual(conflict.anchor, item.anchor)) {
        conflict.candidate = mergeCandidates(conflict.candidate, item.candidate);
        item.error = "已与同范围候选合并";
      } else {
        item.error = "与更具体的候选重叠";
      }
      item.status = "conflict";
      const conflicted = item as ReadingAidPreviewItem;
      delete conflicted.anchor;
    }

    const currentSummary = summary(results);
    const ready = results.filter(
      (
        item,
      ): item is ReadingAidPreviewItem & {
        anchor: TextQuoteAnchor;
        candidate: ReadingAidCandidate;
      } => item.status === "ready" && item.anchor !== undefined && item.candidate !== undefined,
    );
    if (ready.length > 0) {
      const projected = [...records];
      for (const item of ready) {
        const existingIndex = item.existingId
          ? projected.findIndex((record) => record.id === item.existingId)
          : -1;
        const next =
          existingIndex >= 0
            ? mergeRecord(projected[existingIndex] as ReadingAidRecord, item.candidate, this.now())
            : makeRecord(pageKey, item.candidate, item.anchor, this.now());
        if (existingIndex >= 0) projected[existingIndex] = next;
        else projected.push(next);
      }
      const capacity = checkCapacity(projected);
      if (!capacity.ok) {
        return { ...capacity, pageKey, items: results, summary: currentSummary };
      }
    }
    return { ok: true, pageKey, items: results, summary: currentSummary };
  }

  async applyBatch(input: ReadingAidApplyInput): Promise<ReadingAidApplyResult> {
    const pageKey = httpPageKey(input.pageUrl);
    const identity = {
      pageKey,
      ...(input.documentId === undefined ? {} : { documentId: input.documentId }),
    };
    const assertCurrent = async () => {
      if (input.isCurrent && !(await input.isCurrent(identity))) {
        throw domainError("STALE_TARGET", "页面或文档已变化，阅读辅助未写入");
      }
    };
    input.signal?.throwIfAborted();
    await assertCurrent();
    return this.enqueue(async () => {
      input.signal?.throwIfAborted();
      await assertCurrent();
      const preview = await this.previewBatch(input);
      if (!preview.ok) return preview;
      const ready = preview.items.filter(
        (
          item,
        ): item is ReadingAidPreviewItem & {
          anchor: TextQuoteAnchor;
          candidate: ReadingAidCandidate;
        } => item.status === "ready" && item.anchor !== undefined && item.candidate !== undefined,
      );
      if (ready.length === 0) {
        return {
          ok: true,
          pageKey,
          saved: 0,
          added: 0,
          updated: 0,
          rendered: 0,
          renderFailed: 0,
          renderFailures: [],
          items: [],
          summary: preview.summary,
        };
      }
      await assertCurrent();
      let transactionRef: { abort(): void } | undefined;
      const abortTransaction = () => transactionRef?.abort();
      input.signal?.addEventListener("abort", abortTransaction, { once: true });
      const changed: ReadingAidApplyItem[] = [];
      try {
        await this.database.transaction(
          "rw",
          this.database.researchAnchors,
          async (transaction) => {
            transactionRef = transaction;
            input.signal?.throwIfAborted();
            const stored = await this.database.researchAnchors.toArray();
            const records = stored.map((record) => ResearchAnchorRecordSchema.parse(record));
            // Keep the page/document check inside the transaction alive until the final write.
            await Dexie.waitFor(assertCurrent());
            const next = [...records];
            const now = this.now();
            for (const item of ready) {
              input.signal?.throwIfAborted();
              const existingIndex = next.findIndex(
                (record) =>
                  isReadingAidRecord(record) &&
                  record.pageKey === pageKey &&
                  recordKey(record) === candidateKey(pageKey, item.candidate),
              );
              if (existingIndex >= 0) {
                const current = next[existingIndex];
                if (!current || !isReadingAidRecord(current)) continue;
                const updated = mergeRecord(current, item.candidate, now);
                next[existingIndex] = updated;
                changed.push({ record: updated, anchor: current.anchor, operation: "update" });
              } else {
                const created = makeRecord(pageKey, item.candidate, item.anchor, now);
                next.push(created);
                changed.push({ record: created, anchor: item.anchor, operation: "add" });
              }
            }
            const readingAids = next.filter(
              (record): record is ReadingAidRecord =>
                record.pageKey === pageKey && isReadingAidRecord(record),
            );
            const capacity = checkCapacity(readingAids);
            if (!capacity.ok) throw domainError("QUOTA_EXCEEDED", capacity.error);
            await Dexie.waitFor(assertCurrent());
            input.signal?.throwIfAborted();
            await this.database.researchAnchors.bulkPut(next);
            await Dexie.waitFor(assertCurrent());
            input.signal?.throwIfAborted();
          },
        );
      } finally {
        input.signal?.removeEventListener("abort", abortTransaction);
      }

      let rendered = 0;
      const renderFailures: Array<{ id: ReadingAidRecord["id"]; error: string }> = [];
      const buildResult = (cancelled = false): Extract<ReadingAidApplyResult, { ok: true }> => ({
        ok: true,
        pageKey,
        saved: changed.length,
        added: changed.filter((item) => item.operation === "add").length,
        updated: changed.filter((item) => item.operation === "update").length,
        rendered,
        renderFailed: renderFailures.length,
        renderFailures,
        items: changed,
        summary: preview.summary,
        ...(cancelled ? { cancelled: true } : {}),
      });
      if (input.signal?.aborted) {
        return buildResult(true);
      }
      for (const item of changed) {
        if (input.signal?.aborted) return buildResult(true);
        await assertCurrent();
        if (!input.render) {
          continue;
        }
        try {
          await input.render(item.record, item.anchor);
          rendered += 1;
        } catch (error) {
          if (input.signal?.aborted) return buildResult(true);
          renderFailures.push({
            id: item.record.id,
            error: error instanceof Error ? error.message : "阅读辅助渲染失败",
          });
          continue;
        }
        if (input.signal?.aborted) return buildResult(true);
        await assertCurrent();
      }
      return buildResult();
    });
  }

  async list(pageUrl: string): Promise<ReadingAidRecord[]> {
    const pageKey = httpPageKey(pageUrl);
    return (await this.readPageRecords(pageKey)).sort(
      (left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id),
    );
  }

  async update(
    id: ResearchAnchorRecord["id"],
    input: ReadingAidUpdateInput,
  ): Promise<ReadingAidRecord> {
    const pageKey = httpPageKey(input.pageUrl);
    const patch = ReadingAidPatchSchema.parse(input.patch) as ReadingAidPatch;
    return this.enqueue(async () => {
      let updated!: ReadingAidRecord;
      await this.database.transaction("rw", this.database.researchAnchors, async () => {
        const current = ResearchAnchorRecordSchema.parse(
          await this.database.researchAnchors.get(id),
        );
        if (!isReadingAidRecord(current) || current.pageKey !== pageKey) {
          throw domainError("STALE_TARGET", "阅读辅助记录不属于当前页面");
        }
        const currentTranslation = readingAidTranslation(current);
        const next = ResearchAnchorRecordSchema.parse({
          ...current,
          ...(patch.kind === undefined ? {} : { kind: patch.kind }),
          ...(patch.translation === undefined
            ? currentTranslation === undefined
              ? {}
              : { translation: currentTranslation }
            : { translation: patch.translation }),
          ...(patch.explanation === undefined ? {} : { explanation: patch.explanation }),
          ...(patch.sources === undefined ? {} : { sources: patch.sources }),
          ...(patch.context === undefined ? {} : { context: patch.context }),
          updatedAt: this.now(),
        });
        if (!isReadingAidRecord(next) || (!readingAidTranslation(next) && !next.explanation)) {
          throw domainError("INVALID_MESSAGE", "更新后的阅读辅助内容不能为空");
        }
        updated = next;
        await this.database.researchAnchors.put(next);
      });
      return updated;
    });
  }

  async delete(id: ResearchAnchorRecord["id"], pageUrl: string): Promise<{ deleted: true }> {
    const pageKey = httpPageKey(pageUrl);
    return this.enqueue(async () => {
      await this.database.transaction("rw", this.database.researchAnchors, async () => {
        const stored = await this.database.researchAnchors.get(id);
        const current = stored === undefined ? undefined : ResearchAnchorRecordSchema.parse(stored);
        if (!current || !isReadingAidRecord(current) || current.pageKey !== pageKey) {
          throw domainError("STALE_TARGET", "阅读辅助记录不属于当前页面");
        }
        await this.database.researchAnchors.delete(id);
      });
      return { deleted: true } as const;
    });
  }

  private async readPageRecords(pageKey: string): Promise<ReadingAidRecord[]> {
    const stored = await this.database.researchAnchors.where("pageKey").equals(pageKey).toArray();
    return stored
      .map((record) => ResearchAnchorRecordSchema.parse(record))
      .filter(isReadingAidRecord);
  }

  private async enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.writeQueue;
    let release!: () => void;
    this.writeQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
