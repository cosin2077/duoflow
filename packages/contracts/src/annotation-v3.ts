import { z } from "zod";

import { AnnotationIdSchema } from "./ids";
import type { AnnotationRecord } from "./research";

export const ANNOTATION_SCHEMA_VERSION = 3 as const;
export const ANNOTATION_MAX_BATCH_ITEMS = 500;
export const ANNOTATION_MAX_BATCH_BYTES = 2 * 1024 * 1024;
export const ANNOTATION_MAX_CARD_BYTES = 16 * 1024;

const TimestampSchema = z.number().int().nonnegative();
const RevisionSchema = z.number().int().positive();
const NonEmptyIdSchema = z.string().trim().min(1).max(512);

export const PageAnnotationExpectedTargetRefSchema = z.union([
  z.object({ textRef: NonEmptyIdSchema }).strict(),
  z.object({ elementRef: NonEmptyIdSchema }).strict(),
]);
export type PageAnnotationExpectedTargetRef = z.infer<typeof PageAnnotationExpectedTargetRefSchema>;

function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

/**
 * 跨块选择的分片锚点：一段跨块选区按块切成多片，每片记录所在块与其在该块内的字符区间。
 * 旧版只有扁平 exact + 单值 blockHash，渲染端只能拿整段字符串重新在扁平文本里定位，
 * 这是 docs/reviews/tech-review.md T1（段落被拆分/复制）的结构性成因之一（不是唯一原因）。
 */
export const PageAnnotationTextAnchorFragmentSchema = z
  .object({
    blockHash: z.string().min(1).max(512),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .strict()
  .refine((fragment) => fragment.end > fragment.start, {
    path: ["end"],
    message: "Text anchor fragment end must follow its start",
  });
export type PageAnnotationTextAnchorFragment = z.infer<
  typeof PageAnnotationTextAnchorFragmentSchema
>;

export const ANNOTATION_MAX_TEXT_FRAGMENTS = 64;

export const PageAnnotationTextAnchorSchema = z
  .object({
    exact: z.string().min(1).max(32_000),
    prefix: z.string().max(512).optional(),
    suffix: z.string().max(512).optional(),
    scopeHint: z.string().max(2_000).optional(),
    blockHash: z.string().max(512).optional(),
    // 可选块级分片：存在时渲染按片逐块包裹，不必对块级祖先做 Range.extractContents。
    fragments: z
      .array(PageAnnotationTextAnchorFragmentSchema)
      .min(1)
      .max(ANNOTATION_MAX_TEXT_FRAGMENTS)
      .optional(),
    startHint: z.number().int().nonnegative().optional(),
    endHint: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((anchor, context) => {
    if (
      anchor.startHint !== undefined &&
      anchor.endHint !== undefined &&
      anchor.endHint <= anchor.startHint
    ) {
      context.addIssue({
        code: "custom",
        path: ["endHint"],
        message: "Text anchor endHint must follow startHint",
      });
    }
    if (anchor.fragments === undefined) return;
    const blocks = new Set<string>();
    for (const [index, fragment] of anchor.fragments.entries()) {
      if (blocks.has(fragment.blockHash)) {
        context.addIssue({
          code: "custom",
          path: ["fragments", index, "blockHash"],
          message: "Text anchor fragments must not repeat a block",
        });
      }
      blocks.add(fragment.blockHash);
    }
  });

export const PageAnnotationTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), anchor: PageAnnotationTextAnchorSchema }).strict(),
  z
    .object({
      kind: z.literal("element"),
      selectorHint: z.string().trim().min(1).max(4_000),
      fingerprint: z.string().trim().min(1).max(2_000),
    })
    .strict(),
]);

/**
 * The V3 store's palette. "auto" means "render with the theme default" and is a presentation mode
 * rather than a user-chosen color; it exists because the legacy palette advertised "red", which V3
 * has no slot for, so the import path has to park an unusable color somewhere.
 *
 * This is the single source of truth: settings derives its pickable set from it, so a color added
 * here cannot silently be missing from the picker (or vice versa).
 */
export const ANNOTATION_V3_COLORS = ["yellow", "green", "blue", "pink", "auto"] as const;

export const AnnotationV3ColorSchema = z.enum(ANNOTATION_V3_COLORS);

/** Colors a user may explicitly pick; "auto" is excluded because it is not a swatch. */
export const ANNOTATION_V3_PICKABLE_COLORS = ["yellow", "green", "blue", "pink"] as const;

export const PageAnnotationPresentationSchema = z
  .object({
    style: z.enum(["highlight", "underline", "outline", "note"]),
    color: AnnotationV3ColorSchema.default("auto"),
  })
  .strict();

export const PageAnnotationContentSchema = z
  .object({
    title: z.string().max(200).optional(),
    sections: z
      .array(
        z
          .object({
            title: z.string().max(200).optional(),
            markdown: z.string().max(16_384),
          })
          .strict(),
      )
      .max(12)
      .optional(),
    sources: z
      .array(
        z
          .object({
            title: z.string().max(200).optional(),
            url: z
              .string()
              .url()
              .refine((value) => ["http:", "https:"].includes(new URL(value).protocol), {
                message: "Annotation sources must use HTTP(S)",
              }),
          })
          .strict(),
      )
      .max(5)
      .optional(),
  })
  .strict()
  .refine(
    (content) =>
      content.title !== undefined ||
      (content.sections?.length ?? 0) > 0 ||
      (content.sources?.length ?? 0) > 0,
    "Annotation content cannot be empty",
  )
  .refine((content) => utf8Bytes(content) <= ANNOTATION_MAX_CARD_BYTES, {
    message: "Annotation content exceeds 16 KiB",
  });

export const PageAnnotationProvenanceSchema = z
  .object({
    source: z.enum(["user", "translation", "agent", "legacy"]),
    sourceConvId: z.string().trim().min(1).max(512).optional(),
    model: z.string().trim().min(1).max(500).optional(),
    importedFrom: z.string().trim().min(1).max(200).optional(),
    importedId: z.string().trim().min(1).max(1_024).optional(),
  })
  .strict();

const PageAnnotationRecordObjectSchema = z
  .object({
    schemaVersion: z.literal(ANNOTATION_SCHEMA_VERSION),
    id: AnnotationIdSchema,
    pageKey: z.string().url(),
    target: PageAnnotationTargetSchema,
    targetHash: z.string().min(1).max(512).optional(),
    presentation: PageAnnotationPresentationSchema,
    content: PageAnnotationContentSchema.optional(),
    purpose: z.string().max(80).optional(),
    groupId: z.string().max(512).optional(),
    revision: RevisionSchema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    provenance: PageAnnotationProvenanceSchema,
    tombstone: z.boolean().default(false),
    deletedAt: TimestampSchema.optional(),
  })
  .strict();

export const PageAnnotationRecordSchema = PageAnnotationRecordObjectSchema.superRefine(
  (record, context) => {
    if (record.target.kind === "text" && record.presentation.style === "outline") {
      context.addIssue({
        code: "custom",
        path: ["presentation", "style"],
        message: "Text annotations do not support outline",
      });
    }
    if (
      record.target.kind === "element" &&
      (record.presentation.style === "highlight" || record.presentation.style === "underline")
    ) {
      context.addIssue({
        code: "custom",
        path: ["presentation", "style"],
        message: "Element annotations do not support text presentation styles",
      });
    }
    if (record.presentation.style === "note" && record.content === undefined) {
      context.addIssue({
        code: "custom",
        path: ["content"],
        message: "Note annotations require content",
      });
    }
    if (record.deletedAt !== undefined && !record.tombstone) {
      context.addIssue({
        code: "custom",
        path: ["deletedAt"],
        message: "Only tombstones may have deletedAt",
      });
    }
  },
);

export function convertLegacyAnnotationRecord(annotation: AnnotationRecord): PageAnnotationRecord {
  return PageAnnotationRecordSchema.parse({
    schemaVersion: ANNOTATION_SCHEMA_VERSION,
    id: annotation.id,
    pageKey: annotation.pageKey,
    target: {
      kind: "text",
      anchor: {
        exact: annotation.anchor.exact,
        prefix: annotation.anchor.prefix,
        suffix: annotation.anchor.suffix,
        startHint: annotation.anchor.start,
        endHint: annotation.anchor.end,
      },
    },
    presentation: {
      style: annotation.note ? "note" : "highlight",
      color: annotation.color === "red" ? "auto" : annotation.color,
    },
    ...(annotation.note ? { content: { sections: [{ markdown: annotation.note }] } } : {}),
    purpose: annotation.note ? "note" : "highlight",
    revision: 1,
    createdAt: annotation.createdAt,
    updatedAt: annotation.updatedAt,
    provenance: {
      source: "legacy",
      importedFrom: "annotations",
      importedId: annotation.id,
    },
    tombstone: false,
  });
}

const MutablePatchFields = {
  presentation: PageAnnotationPresentationSchema.optional(),
  content: PageAnnotationContentSchema.nullable().optional(),
  purpose: z.string().max(80).nullable().optional(),
  groupId: z.string().max(512).nullable().optional(),
};

export const PageAnnotationCreateChangeSchema = z
  .object({
    itemId: NonEmptyIdSchema,
    op: z.literal("create"),
    target: PageAnnotationTargetSchema,
    presentation: PageAnnotationPresentationSchema,
    content: PageAnnotationContentSchema.optional(),
    purpose: z.string().max(80).optional(),
    groupId: z.string().max(512).optional(),
  })
  .strict();

export const PageAnnotationUpdateChangeSchema = z
  .object({
    itemId: NonEmptyIdSchema,
    op: z.literal("update"),
    id: AnnotationIdSchema,
    expectedRevision: RevisionSchema,
    patch: z.object(MutablePatchFields).strict(),
  })
  .strict()
  .refine((change) => Object.keys(change.patch).length > 0, {
    path: ["patch"],
    message: "Annotation update patch cannot be empty",
  });

export const PageAnnotationDeleteChangeSchema = z
  .object({
    itemId: NonEmptyIdSchema,
    op: z.literal("delete"),
    id: AnnotationIdSchema,
    expectedRevision: RevisionSchema,
  })
  .strict();

export const PageAnnotationChangeSchema = z.discriminatedUnion("op", [
  PageAnnotationCreateChangeSchema,
  PageAnnotationUpdateChangeSchema,
  PageAnnotationDeleteChangeSchema,
]);

export const PageAnnotationChangesSchema = z
  .array(PageAnnotationChangeSchema)
  .min(1)
  .max(ANNOTATION_MAX_BATCH_ITEMS)
  .superRefine((changes, context) => {
    const identities = new Set<string>();
    for (const [index, change] of changes.entries()) {
      const identity = change.op === "create" ? `item:${change.itemId}` : `id:${change.id}`;
      if (identities.has(identity)) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: "Annotation batch contains a duplicate target",
        });
      }
      identities.add(identity);
    }
    if (utf8Bytes(changes) > ANNOTATION_MAX_BATCH_BYTES) {
      context.addIssue({ code: "custom", message: "Annotation batch exceeds 2 MiB" });
    }
  });

export const PageAnnotationFailureModeSchema = z.enum(["all_or_nothing", "ready_only"]);

export const PageAnnotationChangesRefSchema = z
  .object({
    resultRef: z.string().trim().min(1).max(512),
    itemIds: z.array(NonEmptyIdSchema).min(1).max(ANNOTATION_MAX_BATCH_ITEMS).optional(),
  })
  .strict();

const PreviewPageAnnotationsInputSchema = z
  .object({
    action: z.literal("preview_batch"),
    requestKey: z.string().trim().min(1).max(512).optional(),
    changes: PageAnnotationChangesSchema.optional(),
    changesRef: PageAnnotationChangesRefSchema.optional(),
    failureMode: PageAnnotationFailureModeSchema.default("all_or_nothing"),
  })
  .strict()
  .refine((input) => (input.changes === undefined) !== (input.changesRef === undefined), {
    message: "preview_batch requires exactly one of changes or changesRef",
  });

const ApplyPageAnnotationsInputSchema = z
  .object({
    action: z.literal("apply_batch"),
    requestKey: z.string().trim().min(1).max(512).optional(),
    changes: PageAnnotationChangesSchema.optional(),
    changesRef: PageAnnotationChangesRefSchema.optional(),
    planRef: z.string().trim().min(1).max(512).optional(),
    failureMode: PageAnnotationFailureModeSchema.optional(),
  })
  .strict()
  .refine(
    (input) =>
      [input.changes, input.changesRef, input.planRef].filter((value) => value !== undefined)
        .length === 1,
    { message: "apply_batch requires exactly one of changes, changesRef or planRef" },
  );

export const ManagePageAnnotationsInputSchema = z.union([
  PreviewPageAnnotationsInputSchema,
  ApplyPageAnnotationsInputSchema,
  z
    .object({
      action: z.literal("list"),
      limit: z.number().int().min(1).max(100).default(50),
      cursor: z.string().min(1).max(512).optional(),
      purpose: z.string().max(80).optional(),
      groupId: z.string().max(512).optional(),
    })
    .strict(),
  z.object({ action: z.literal("get"), id: AnnotationIdSchema }).strict(),
  z
    .object({
      action: z.literal("verify"),
      ids: z.array(AnnotationIdSchema).min(1).max(ANNOTATION_MAX_BATCH_ITEMS).optional(),
      operationId: z.string().min(1).max(512).optional(),
      expectedTargetRefs: z
        .array(PageAnnotationExpectedTargetRefSchema)
        .min(1)
        .max(ANNOTATION_MAX_BATCH_ITEMS),
    })
    .strict()
    .refine((input) => (input.ids === undefined) !== (input.operationId === undefined), {
      message: "verify requires exactly one of ids or operationId",
    }),
  z
    .object({
      action: z.literal("reconcile"),
      ids: z.array(AnnotationIdSchema).min(1).max(ANNOTATION_MAX_BATCH_ITEMS),
    })
    .strict(),
  z.object({ action: z.literal("reveal"), id: AnnotationIdSchema }).strict(),
  z
    .object({
      action: z.literal("undo"),
      operationId: z.string().min(1).max(512),
      itemIds: z.array(NonEmptyIdSchema).min(1).max(ANNOTATION_MAX_BATCH_ITEMS).optional(),
    })
    .strict(),
]);

export const PageAnnotationOperationItemSchema = z
  .object({
    itemId: NonEmptyIdSchema,
    id: AnnotationIdSchema,
    op: z.enum(["create", "update", "delete", "undo"]),
    expectedRevision: z.number().int().nonnegative(),
    newRevision: RevisionSchema,
    before: PageAnnotationRecordSchema.nullable(),
    after: PageAnnotationRecordSchema.nullable(),
  })
  .strict();

export const PageAnnotationOperationSchema = z
  .object({
    schemaVersion: z.literal(ANNOTATION_SCHEMA_VERSION),
    operationId: z.string().trim().min(1).max(512),
    requestKey: z.string().trim().min(1).max(512),
    requestHash: z.string().trim().min(1).max(512),
    ownerConvId: z.string().trim().min(1).max(512),
    pageKey: z.string().url(),
    documentId: z.string().trim().min(1).max(512).optional(),
    status: z.enum(["previewed", "committed", "partially_committed", "undone", "partially_undone"]),
    failureMode: PageAnnotationFailureModeSchema,
    changes: PageAnnotationChangesSchema,
    items: z.array(PageAnnotationOperationItemSchema).max(ANNOTATION_MAX_BATCH_ITEMS),
    skippedItems: z
      .array(
        z
          .object({
            itemId: NonEmptyIdSchema,
            code: z.enum(["not_found", "revision_conflict", "invalid_change"]),
            message: z.string().min(1),
            actualRevision: RevisionSchema.optional(),
          })
          .strict(),
      )
      .max(ANNOTATION_MAX_BATCH_ITEMS)
      .default([]),
    sourceOperationId: z.string().min(1).max(512).optional(),
    selectedItemIds: z.array(NonEmptyIdSchema).max(ANNOTATION_MAX_BATCH_ITEMS).optional(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export type PageAnnotationTextAnchor = z.infer<typeof PageAnnotationTextAnchorSchema>;
export type PageAnnotationTarget = z.infer<typeof PageAnnotationTargetSchema>;
export type PageAnnotationPresentation = z.infer<typeof PageAnnotationPresentationSchema>;
export type PageAnnotationContent = z.infer<typeof PageAnnotationContentSchema>;
export type PageAnnotationProvenance = z.infer<typeof PageAnnotationProvenanceSchema>;
export type PageAnnotationRecord = z.infer<typeof PageAnnotationRecordSchema>;
export type PageAnnotationChange = z.infer<typeof PageAnnotationChangeSchema>;
export type PageAnnotationFailureMode = z.infer<typeof PageAnnotationFailureModeSchema>;
export type ManagePageAnnotationsInput = z.infer<typeof ManagePageAnnotationsInputSchema>;
export type PageAnnotationOperationItem = z.infer<typeof PageAnnotationOperationItemSchema>;
export type PageAnnotationOperation = z.infer<typeof PageAnnotationOperationSchema>;
