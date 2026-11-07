import {
  ANNOTATION_SCHEMA_VERSION,
  AnnotationIdSchema,
  convertLegacyAnnotationRecord,
  createId,
  domainError,
  type PageAnnotationChange,
  PageAnnotationChangesSchema,
  type PageAnnotationExpectedTargetRef,
  PageAnnotationExpectedTargetRefSchema,
  type PageAnnotationFailureMode,
  type PageAnnotationOperation,
  type PageAnnotationOperationItem,
  PageAnnotationOperationSchema,
  type PageAnnotationRecord,
  PageAnnotationRecordSchema,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { normalizePageKey } from "./text-quote";

const MAX_ORIGIN_ITEMS = 5_000;
const MAX_ORIGIN_BYTES = 10 * 1024 * 1024;
const MAX_OPERATIONS_PER_PAGE = 20;
const PLAN_TTL_MS = 5 * 60 * 1_000;

export interface AnnotationV3Context {
  pageUrl: string;
  ownerConvId: string;
  documentId?: string;
  source?: "user" | "translation" | "agent";
  model?: string;
  signal?: AbortSignal;
}

export interface AnnotationBatchFailure {
  itemId: string;
  code: "not_found" | "revision_conflict" | "invalid_change";
  message: string;
  actualRevision?: number | undefined;
}

interface CheckedChange {
  change: PageAnnotationChange;
  before: PageAnnotationRecord | null;
  after: PageAnnotationRecord;
}

interface AnnotationPlan {
  schemaVersion: 3;
  kind: "annotation_plan";
  planRef: string;
  pageKey: string;
  documentId?: string;
  ownerConvId: string;
  requestKey: string;
  requestHash: string;
  failureMode: PageAnnotationFailureMode;
  changes: PageAnnotationChange[];
  readyItems: CheckedChange[];
  failedItems: AnnotationBatchFailure[];
  createdAt: number;
}

export interface AnnotationCommitResult {
  ok: true;
  status: "committed" | "partially_committed" | "undone" | "partially_undone";
  saved: true;
  storage: "committed";
  operationId: string;
  items: PageAnnotationOperationItem[];
  skippedItems: AnnotationBatchFailure[];
  counts: { created: number; updated: number; deleted: number; skipped: number };
  replayed?: boolean;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, field]) => [key, stableValue(field)]),
  );
}

function requestHash(value: unknown): string {
  const text = JSON.stringify(stableValue(value));
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

interface AnnotationListCursor {
  kind: "annotation_list";
  signature: string;
  id: string;
  revision: number;
}

function encodeAnnotationListCursor(cursor: AnnotationListCursor): string {
  return btoa(JSON.stringify(cursor))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/gu, "");
}

function decodeAnnotationListCursor(value: string): AnnotationListCursor {
  try {
    const base64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
    const parsed: unknown = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("kind" in parsed) ||
      parsed.kind !== "annotation_list" ||
      !("signature" in parsed) ||
      typeof parsed.signature !== "string" ||
      !("id" in parsed) ||
      typeof parsed.id !== "string" ||
      !("revision" in parsed) ||
      typeof parsed.revision !== "number" ||
      !Number.isInteger(parsed.revision) ||
      parsed.revision < 1
    ) {
      throw new Error("cursor shape is invalid");
    }
    return parsed as AnnotationListCursor;
  } catch {
    throw domainError("INVALID_MESSAGE", "Annotation cursor is invalid");
  }
}

function bytesOf(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function operationId(): string {
  return `annotation-operation_${crypto.randomUUID()}`;
}

function planId(): string {
  return `annotation-plan_${crypto.randomUUID()}`;
}

function failure(
  change: PageAnnotationChange,
  code: AnnotationBatchFailure["code"],
  message: string,
  actualRevision?: number,
): AnnotationBatchFailure {
  return {
    itemId: change.itemId,
    code,
    message,
    ...(actualRevision === undefined ? {} : { actualRevision }),
  };
}

function createRecord(
  change: Extract<PageAnnotationChange, { op: "create" }>,
  pageKey: string,
  context: AnnotationV3Context,
  timestamp: number,
): PageAnnotationRecord {
  return PageAnnotationRecordSchema.parse({
    schemaVersion: ANNOTATION_SCHEMA_VERSION,
    id: createId("annotation"),
    pageKey,
    target: change.target,
    presentation: change.presentation,
    ...(change.content === undefined ? {} : { content: change.content }),
    ...(change.purpose === undefined ? {} : { purpose: change.purpose }),
    ...(change.groupId === undefined ? {} : { groupId: change.groupId }),
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    provenance: {
      source: context.source ?? "agent",
      sourceConvId: context.ownerConvId,
      ...(context.model === undefined ? {} : { model: context.model }),
    },
    tombstone: false,
  });
}

function updatedRecord(
  current: PageAnnotationRecord,
  change: Extract<PageAnnotationChange, { op: "update" }>,
  timestamp: number,
): PageAnnotationRecord {
  const patch = change.patch;
  return PageAnnotationRecordSchema.parse({
    ...current,
    ...(patch.presentation === undefined ? {} : { presentation: patch.presentation }),
    ...(patch.content === undefined
      ? {}
      : patch.content === null
        ? { content: undefined }
        : { content: patch.content }),
    ...(patch.purpose === undefined
      ? {}
      : patch.purpose === null
        ? { purpose: undefined }
        : { purpose: patch.purpose }),
    ...(patch.groupId === undefined
      ? {}
      : patch.groupId === null
        ? { groupId: undefined }
        : { groupId: patch.groupId }),
    revision: current.revision + 1,
    updatedAt: timestamp,
  });
}

function deletedRecord(current: PageAnnotationRecord, timestamp: number): PageAnnotationRecord {
  return PageAnnotationRecordSchema.parse({
    ...current,
    revision: current.revision + 1,
    updatedAt: timestamp,
    tombstone: true,
    deletedAt: timestamp,
  });
}

function commitResult(
  operation: PageAnnotationOperation,
  replayed = false,
): AnnotationCommitResult {
  const created = operation.items.filter((item) => item.op === "create").length;
  const updated = operation.items.filter((item) => item.op === "update").length;
  const deleted = operation.items.filter(
    (item) => item.op === "delete" || (item.op === "undo" && item.after?.tombstone === true),
  ).length;
  return {
    ok: true,
    status:
      operation.status === "partially_committed" ||
      operation.status === "undone" ||
      operation.status === "partially_undone"
        ? operation.status
        : "committed",
    saved: true,
    storage: "committed",
    operationId: operation.operationId,
    items: operation.items,
    skippedItems: operation.skippedItems,
    counts: { created, updated, deleted, skipped: operation.skippedItems.length },
    ...(replayed ? { replayed: true } : {}),
  };
}

export class PageAnnotationRepository {
  private readonly importedPages = new Set<string>();

  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async list(input: {
    pageUrl: string;
    limit?: number;
    cursor?: string;
    purpose?: string;
    groupId?: string;
    includeTombstones?: boolean;
  }): Promise<{ items: PageAnnotationRecord[]; nextCursor: string | null }> {
    const pageKey = normalizePageKey(input.pageUrl);
    await this.importLegacyPage(pageKey);
    const limit = Math.min(100, Math.max(1, input.limit ?? 50));
    const records = (await this.database.pageAnnotations.where("pageKey").equals(pageKey).toArray())
      .map((record) => PageAnnotationRecordSchema.parse(record))
      .filter((record) => input.includeTombstones || !record.tombstone)
      .filter((record) => input.purpose === undefined || record.purpose === input.purpose)
      .filter((record) => input.groupId === undefined || record.groupId === input.groupId)
      .sort((left, right) => left.updatedAt - right.updatedAt || left.id.localeCompare(right.id));
    const rows = records.map((record) => [record.id, record.revision, record.updatedAt]);
    const signature = requestHash({
      pageKey,
      purpose: input.purpose ?? null,
      groupId: input.groupId ?? null,
      includeTombstones: input.includeTombstones ?? false,
      rows,
    });
    let start = 0;
    if (input.cursor !== undefined) {
      const cursor = decodeAnnotationListCursor(input.cursor);
      if (cursor.signature !== signature) {
        throw domainError("STALE_CURSOR", "Annotation cursor is stale");
      }
      const index = records.findIndex(
        (record) => record.id === cursor.id && record.revision === cursor.revision,
      );
      if (index < 0) throw domainError("STALE_CURSOR", "Annotation cursor is stale");
      start = index + 1;
    }
    const items = records.slice(start, start + limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        last && start + items.length < records.length
          ? encodeAnnotationListCursor({
              kind: "annotation_list",
              signature,
              id: last.id,
              revision: last.revision,
            })
          : null,
    };
  }

  async listSite(pageUrl: string): Promise<PageAnnotationRecord[]> {
    const origin = new URL(normalizePageKey(pageUrl)).origin;
    const legacyPages = new Set(
      (await this.database.annotations.toArray())
        .filter((record) => originOfPageKey(record.pageKey) === origin)
        .map((record) => record.pageKey),
    );
    for (const key of legacyPages) await this.importLegacyPage(key);
    return (await this.database.pageAnnotations.toArray())
      .map((record) => PageAnnotationRecordSchema.parse(record))
      .filter((record) => !record.tombstone && originOfPageKey(record.pageKey) === origin)
      .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  }

  async get(id: string, pageUrl?: string): Promise<PageAnnotationRecord | undefined> {
    if (pageUrl !== undefined) await this.importLegacyPage(normalizePageKey(pageUrl));
    const stored = await this.database.pageAnnotations.get(AnnotationIdSchema.parse(id));
    if (!stored) return undefined;
    const record = PageAnnotationRecordSchema.parse(stored);
    if (pageUrl !== undefined && record.pageKey !== normalizePageKey(pageUrl)) return undefined;
    return record;
  }

  async operation(id: string): Promise<PageAnnotationOperation | undefined> {
    const stored = await this.database.annotationOperations.get(id);
    return stored === undefined ? undefined : PageAnnotationOperationSchema.parse(stored);
  }

  async preview(
    changesInput: readonly PageAnnotationChange[],
    context: AnnotationV3Context,
  ): Promise<{ readyItems: CheckedChange[]; failedItems: AnnotationBatchFailure[] }> {
    const changes = PageAnnotationChangesSchema.parse(changesInput);
    const pageKey = normalizePageKey(context.pageUrl);
    await this.importLegacyPage(pageKey);
    const timestamp = this.now();
    const readyItems: CheckedChange[] = [];
    const failedItems: AnnotationBatchFailure[] = [];
    for (const change of changes) {
      if (change.op === "create") {
        try {
          readyItems.push({
            change,
            before: null,
            after: createRecord(change, pageKey, context, timestamp),
          });
        } catch {
          failedItems.push(failure(change, "invalid_change", "Annotation fields are incompatible"));
        }
        continue;
      }
      const current = await this.get(change.id, context.pageUrl);
      if (!current || current.tombstone) {
        failedItems.push(failure(change, "not_found", "Annotation not found on the current page"));
        continue;
      }
      if (current.revision !== change.expectedRevision) {
        failedItems.push(
          failure(
            change,
            "revision_conflict",
            `Expected revision ${change.expectedRevision}, found ${current.revision}`,
            current.revision,
          ),
        );
        continue;
      }
      try {
        readyItems.push({
          change,
          before: current,
          after:
            change.op === "update"
              ? updatedRecord(current, change, timestamp)
              : deletedRecord(current, timestamp),
        });
      } catch {
        failedItems.push(failure(change, "invalid_change", "Annotation patch is incompatible"));
      }
    }
    return { readyItems, failedItems };
  }

  async commit(input: {
    requestKey: string;
    requestHash: string;
    changes: PageAnnotationChange[];
    failureMode: PageAnnotationFailureMode;
    context: AnnotationV3Context;
  }): Promise<AnnotationCommitResult> {
    input.context.signal?.throwIfAborted();
    const pageKey = normalizePageKey(input.context.pageUrl);
    await this.importLegacyPage(pageKey);
    const existing = await this.database.annotationOperations
      .where("requestKey")
      .equals(input.requestKey)
      .first();
    if (existing) {
      const operation = PageAnnotationOperationSchema.parse(existing);
      if (operation.requestHash !== input.requestHash) {
        throw domainError(
          "REVISION_CONFLICT",
          "Annotation requestKey was reused with different changes",
        );
      }
      return commitResult(operation, true);
    }

    let result!: AnnotationCommitResult;
    await this.database.transaction(
      "rw",
      this.database.pageAnnotations,
      this.database.annotationOperations,
      async () => {
        input.context.signal?.throwIfAborted();
        const duplicate = await this.database.annotationOperations
          .where("requestKey")
          .equals(input.requestKey)
          .first();
        if (duplicate) {
          const operation = PageAnnotationOperationSchema.parse(duplicate);
          if (operation.requestHash !== input.requestHash) {
            throw domainError(
              "REVISION_CONFLICT",
              "Annotation requestKey was reused with different changes",
            );
          }
          result = commitResult(operation, true);
          return;
        }
        const checked = await this.preview(input.changes, input.context);
        if (checked.failedItems.length > 0 && input.failureMode === "all_or_nothing") {
          throw domainError("REVISION_CONFLICT", "Annotation batch preflight failed", false, {
            failedItems: checked.failedItems,
          });
        }
        if (checked.readyItems.length === 0) {
          throw domainError("REVISION_CONFLICT", "Annotation batch has no ready changes", false, {
            failedItems: checked.failedItems,
          });
        }
        const timestamp = this.now();
        const items: PageAnnotationOperationItem[] = checked.readyItems.map(
          ({ change, before, after }) => ({
            itemId: change.itemId,
            id: after.id,
            op: change.op,
            expectedRevision: change.op === "create" ? 0 : change.expectedRevision,
            newRevision: after.revision,
            before,
            after,
          }),
        );
        const operation = PageAnnotationOperationSchema.parse({
          schemaVersion: ANNOTATION_SCHEMA_VERSION,
          operationId: operationId(),
          requestKey: input.requestKey,
          requestHash: input.requestHash,
          ownerConvId: input.context.ownerConvId,
          pageKey,
          ...(input.context.documentId === undefined
            ? {}
            : { documentId: input.context.documentId }),
          status: checked.failedItems.length > 0 ? "partially_committed" : "committed",
          failureMode: input.failureMode,
          changes: input.changes,
          items,
          skippedItems: checked.failedItems,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        await this.assertQuota(
          pageKey,
          checked.readyItems.map((item) => item.after),
          operation,
        );
        await this.database.pageAnnotations.bulkPut(checked.readyItems.map((item) => item.after));
        await this.database.annotationOperations.add(operation);
        await this.trimOperations(pageKey, operation.operationId);
        input.context.signal?.throwIfAborted();
        result = commitResult(operation);
      },
    );
    return result;
  }

  async undo(input: {
    operationId: string;
    itemIds?: string[];
    context: AnnotationV3Context;
  }): Promise<AnnotationCommitResult> {
    input.context.signal?.throwIfAborted();
    const source = await this.operation(input.operationId);
    if (!source || source.pageKey !== normalizePageKey(input.context.pageUrl)) {
      throw domainError("NOT_FOUND", "Annotation operation not found on the current page");
    }
    const selected =
      input.itemIds === undefined
        ? source.items
        : input.itemIds.map((itemId) => {
            const item = source.items.find((candidate) => candidate.itemId === itemId);
            if (!item) throw domainError("INVALID_MESSAGE", `Unknown operation item: ${itemId}`);
            return item;
          });
    const normalizedItemIds = selected.map((item) => item.itemId).sort();
    const undoKey = `undo:${source.operationId}:${requestHash(normalizedItemIds)}`;
    const prior = await this.database.annotationOperations
      .where("requestKey")
      .equals(undoKey)
      .first();
    if (prior) return commitResult(PageAnnotationOperationSchema.parse(prior), true);

    let result!: AnnotationCommitResult;
    await this.database.transaction(
      "rw",
      this.database.pageAnnotations,
      this.database.annotationOperations,
      async () => {
        const duplicate = await this.database.annotationOperations
          .where("requestKey")
          .equals(undoKey)
          .first();
        if (duplicate) {
          result = commitResult(PageAnnotationOperationSchema.parse(duplicate), true);
          return;
        }
        const writes: PageAnnotationRecord[] = [];
        const items: PageAnnotationOperationItem[] = [];
        const timestamp = this.now();
        for (const sourceItem of selected) {
          const currentInput = await this.database.pageAnnotations.get(sourceItem.id);
          const current =
            currentInput === undefined ? undefined : PageAnnotationRecordSchema.parse(currentInput);
          if (!current || current.revision !== sourceItem.newRevision) {
            throw domainError("REVISION_CONFLICT", "Cannot undo a changed annotation", false, {
              itemId: sourceItem.itemId,
              expectedRevision: sourceItem.newRevision,
              actualRevision: current?.revision ?? null,
            });
          }
          const restored = PageAnnotationRecordSchema.parse(
            sourceItem.op === "create"
              ? {
                  ...current,
                  revision: current.revision + 1,
                  updatedAt: timestamp,
                  tombstone: true,
                  deletedAt: timestamp,
                }
              : {
                  ...sourceItem.before,
                  revision: current.revision + 1,
                  updatedAt: timestamp,
                },
          );
          writes.push(restored);
          items.push({
            itemId: sourceItem.itemId,
            id: sourceItem.id,
            op: "undo",
            expectedRevision: current.revision,
            newRevision: restored.revision,
            before: current,
            after: restored,
          });
        }
        const undoOperation = PageAnnotationOperationSchema.parse({
          schemaVersion: ANNOTATION_SCHEMA_VERSION,
          operationId: operationId(),
          requestKey: undoKey,
          requestHash: requestHash({ operationId: source.operationId, itemIds: normalizedItemIds }),
          ownerConvId: input.context.ownerConvId,
          pageKey: source.pageKey,
          ...(input.context.documentId === undefined
            ? {}
            : { documentId: input.context.documentId }),
          status: "undone",
          failureMode: "all_or_nothing",
          changes: selected.map((item) =>
            source.changes.find((change) => change.itemId === item.itemId),
          ),
          items,
          skippedItems: [],
          sourceOperationId: source.operationId,
          selectedItemIds: normalizedItemIds,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        await this.assertQuota(source.pageKey, writes, undoOperation);
        await this.database.pageAnnotations.bulkPut(writes);
        await this.database.annotationOperations.put(
          PageAnnotationOperationSchema.parse({
            ...source,
            status: selected.length === source.items.length ? "undone" : "partially_undone",
            updatedAt: timestamp,
          }),
        );
        await this.database.annotationOperations.add(undoOperation);
        await this.trimOperations(source.pageKey, [source.operationId, undoOperation.operationId]);
        input.context.signal?.throwIfAborted();
        result = commitResult(undoOperation);
      },
    );
    return result;
  }

  private async assertQuota(
    pageKey: string,
    writes: readonly PageAnnotationRecord[],
    operation: PageAnnotationOperation,
  ): Promise<void> {
    const origin = new URL(pageKey).origin;
    const allRecords = (await this.database.pageAnnotations.toArray()).map((record) =>
      PageAnnotationRecordSchema.parse(record),
    );
    const projected = new Map(allRecords.map((record) => [record.id, record]));
    for (const record of writes) projected.set(record.id, record);
    const originRecords = [...projected.values()].filter(
      (record) => new URL(record.pageKey).origin === origin && !record.tombstone,
    );
    if (originRecords.length > MAX_ORIGIN_ITEMS) {
      throw domainError("QUOTA_EXCEEDED", "Origin exceeds 5000 active annotations");
    }
    const originOperations = (await this.database.annotationOperations.toArray()).filter(
      (candidate) => new URL(candidate.pageKey).origin === origin,
    );
    if (bytesOf(originRecords) + bytesOf([...originOperations, operation]) > MAX_ORIGIN_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "Origin annotation storage exceeds 10 MiB");
    }
  }

  private async importLegacyPage(pageKey: string): Promise<void> {
    if (this.importedPages.has(pageKey)) return;
    const legacy = await this.database.annotations.where("pageKey").equals(pageKey).toArray();
    if (legacy.length > 0) {
      await this.database.transaction(
        "rw",
        this.database.annotations,
        this.database.pageAnnotations,
        async () => {
          const existing = new Set(
            (await this.database.pageAnnotations.bulkGet(legacy.map((record) => record.id)))
              .filter((record): record is PageAnnotationRecord => record !== undefined)
              .map((record) => record.id),
          );
          const missing = legacy
            .filter((record) => !existing.has(record.id))
            .map(convertLegacyAnnotationRecord);
          if (missing.length > 0) await this.database.pageAnnotations.bulkPut(missing);
          await this.database.annotations.bulkDelete(legacy.map((record) => record.id));
        },
      );
    }
    this.importedPages.add(pageKey);
  }

  private async trimOperations(
    pageKey: string,
    preserveIds: string | readonly string[],
  ): Promise<void> {
    const preserved = new Set(typeof preserveIds === "string" ? [preserveIds] : preserveIds);
    const operations = (
      await this.database.annotationOperations.where("pageKey").equals(pageKey).toArray()
    ).sort((left, right) => right.createdAt - left.createdAt);
    const expired = operations
      .filter((operation) => !preserved.has(operation.operationId))
      .slice(Math.max(0, MAX_OPERATIONS_PER_PAGE - preserved.size))
      .map((operation) => operation.operationId);
    if (expired.length > 0) await this.database.annotationOperations.bulkDelete(expired);
  }
}

function originOfPageKey(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

export class PageAnnotationService {
  private readonly plans = new Map<string, AnnotationPlan>();

  constructor(
    private readonly repository: PageAnnotationRepository,
    private readonly now: () => number = Date.now,
    private readonly onCommitted?: (pageUrl: string, documentId?: string) => Promise<unknown>,
  ) {}

  async previewBatch(input: {
    changes: unknown;
    requestKey?: string;
    failureMode?: PageAnnotationFailureMode;
    context: AnnotationV3Context;
  }): Promise<{
    ok: true;
    status: "preview";
    planRef: string;
    pageKey: string;
    items: Array<{ itemId: string; status: "ready"; op: string }>;
    failedItems: AnnotationBatchFailure[];
    estimatedBytes: number;
  }> {
    input.context.signal?.throwIfAborted();
    this.prunePlans();
    const changes = PageAnnotationChangesSchema.parse(input.changes);
    const failureMode = input.failureMode ?? "all_or_nothing";
    const checked = await this.repository.preview(changes, input.context);
    if (checked.failedItems.length > 0 && failureMode === "all_or_nothing") {
      throw domainError("REVISION_CONFLICT", "Annotation batch preflight failed", false, {
        failedItems: checked.failedItems,
      });
    }
    if (checked.readyItems.length === 0) {
      throw domainError("REVISION_CONFLICT", "Annotation batch has no ready changes", false, {
        failedItems: checked.failedItems,
      });
    }
    const pageKey = normalizePageKey(input.context.pageUrl);
    const hash = requestHash({ pageKey, failureMode, changes });
    const planRef = planId();
    this.plans.set(planRef, {
      schemaVersion: ANNOTATION_SCHEMA_VERSION,
      kind: "annotation_plan",
      planRef,
      pageKey,
      ...(input.context.documentId === undefined ? {} : { documentId: input.context.documentId }),
      ownerConvId: input.context.ownerConvId,
      requestKey: input.requestKey?.trim() || `preview:${hash}`,
      requestHash: hash,
      failureMode,
      changes,
      readyItems: checked.readyItems,
      failedItems: checked.failedItems,
      createdAt: this.now(),
    });
    return {
      ok: true,
      status: "preview",
      planRef,
      pageKey,
      items: checked.readyItems.map(({ change }) => ({
        itemId: change.itemId,
        status: "ready",
        op: change.op,
      })),
      failedItems: checked.failedItems,
      estimatedBytes: bytesOf(changes),
    };
  }

  async applyBatch(input: {
    changes?: unknown;
    planRef?: string;
    requestKey?: string;
    failureMode?: PageAnnotationFailureMode;
    context: AnnotationV3Context;
  }): Promise<AnnotationCommitResult> {
    input.context.signal?.throwIfAborted();
    const hasChanges = input.changes !== undefined;
    const hasPlan = input.planRef !== undefined;
    if (hasChanges === hasPlan) {
      throw domainError(
        "INVALID_MESSAGE",
        "apply_batch requires exactly one of changes or planRef",
      );
    }
    this.prunePlans();
    let changes: PageAnnotationChange[];
    let requestKeyValue: string;
    let failureMode: PageAnnotationFailureMode;
    if (input.planRef !== undefined) {
      const plan = this.plans.get(input.planRef);
      if (!plan) throw domainError("STALE_TARGET", "Annotation plan has expired");
      const pageKey = normalizePageKey(input.context.pageUrl);
      if (
        plan.pageKey !== pageKey ||
        plan.ownerConvId !== input.context.ownerConvId ||
        plan.documentId !== input.context.documentId
      ) {
        throw domainError("STALE_TARGET", "Annotation plan does not belong to this page context");
      }
      changes = plan.changes;
      requestKeyValue = input.requestKey?.trim() || plan.requestKey;
      failureMode = input.failureMode ?? plan.failureMode;
    } else {
      changes = PageAnnotationChangesSchema.parse(input.changes);
      requestKeyValue = input.requestKey?.trim() ?? "";
      failureMode = input.failureMode ?? "all_or_nothing";
    }
    if (!requestKeyValue || requestKeyValue.length > 512) {
      throw domainError("INVALID_MESSAGE", "apply_batch requires a valid requestKey");
    }
    const hash = requestHash({
      pageKey: normalizePageKey(input.context.pageUrl),
      failureMode,
      changes,
    });
    const result = await this.repository.commit({
      requestKey: requestKeyValue,
      requestHash: hash,
      changes,
      failureMode,
      context: input.context,
    });
    await this.publishCommitted(input.context.pageUrl, input.context.documentId);
    return result;
  }

  list(input: Parameters<PageAnnotationRepository["list"]>[0]) {
    return this.repository.list(input);
  }

  listSite(pageUrl: string) {
    return this.repository.listSite(pageUrl);
  }

  async get(id: string, pageUrl: string): Promise<PageAnnotationRecord> {
    const record = await this.repository.get(id, pageUrl);
    if (!record || record.tombstone) throw domainError("NOT_FOUND", "Annotation not found");
    return record;
  }

  async verify(input: {
    ids?: string[];
    operationId?: string;
    expectedTargetRefs: PageAnnotationExpectedTargetRef[];
    expectedTargets?: PageAnnotationRecord["target"][];
    pageUrl: string;
  }): Promise<{
    ok: true;
    verified: boolean;
    items: Array<{
      id: string;
      stored: boolean;
      targetMatched: boolean;
      expectedTargetRef: PageAnnotationExpectedTargetRef;
      revision?: number;
      tombstone?: boolean;
    }>;
    coverage: { storage: true; dom: false };
  }> {
    const ids =
      input.ids ??
      (input.operationId
        ? (await this.repository.operation(input.operationId))?.items.map((item) => item.id)
        : undefined);
    if (!ids?.length) throw domainError("INVALID_MESSAGE", "verify requires ids or operationId");
    if (input.expectedTargetRefs.length !== ids.length) {
      throw domainError("INVALID_MESSAGE", "verify expectedTargetRefs 必须与目标数量一致");
    }
    if (input.expectedTargets !== undefined && input.expectedTargets.length !== ids.length) {
      throw domainError("INVALID_MESSAGE", "verify expectedTargets 必须与目标数量一致");
    }
    const items = await Promise.all(
      ids.map(async (id, index) => {
        const expectedTargetRef = PageAnnotationExpectedTargetRefSchema.parse(
          input.expectedTargetRefs[index],
        );
        const record = await this.repository.get(id, input.pageUrl);
        const targetMatched =
          record !== undefined &&
          ((record.target.kind === "text" && "textRef" in expectedTargetRef) ||
            (record.target.kind === "element" && "elementRef" in expectedTargetRef)) &&
          (input.expectedTargets === undefined ||
            JSON.stringify(record.target) === JSON.stringify(input.expectedTargets[index]));
        return {
          id,
          stored: record !== undefined,
          targetMatched,
          expectedTargetRef,
          ...(record === undefined
            ? {}
            : { revision: record.revision, tombstone: record.tombstone }),
        };
      }),
    );
    return {
      ok: true,
      verified: items.every((item) => item.stored && item.targetMatched && !item.tombstone),
      items,
      coverage: { storage: true, dom: false },
    };
  }

  async reconcile(ids: string[], pageUrl: string) {
    if (ids.length === 0) throw domainError("INVALID_MESSAGE", "reconcile requires ids");
    const items = await Promise.all(
      ids.map(async (id) => {
        const record = await this.repository.get(id, pageUrl);
        return { id, status: record && !record.tombstone ? "stored" : "missing" } as const;
      }),
    );
    return { ok: true, items, coverage: { storage: true, dom: false } };
  }

  async reveal(id: string, pageUrl: string) {
    const record = await this.get(id, pageUrl);
    return { ok: true, record, revealed: false, reason: "renderer_runtime_not_connected" };
  }

  async undo(input: { operationId: string; itemIds?: string[]; context: AnnotationV3Context }) {
    const result = await this.repository.undo(input);
    await this.publishCommitted(input.context.pageUrl, input.context.documentId);
    return result;
  }

  private async publishCommitted(pageUrl: string, documentId?: string): Promise<void> {
    try {
      await this.onCommitted?.(pageUrl, documentId);
    } catch {
      console.warn("[web-assist] 标注已保存，但页面显示同步失败");
    }
  }

  private prunePlans(): void {
    const cutoff = this.now() - PLAN_TTL_MS;
    for (const [ref, plan] of this.plans) {
      if (plan.createdAt < cutoff) this.plans.delete(ref);
    }
  }
}

export { requestHash as annotationRequestHash };
