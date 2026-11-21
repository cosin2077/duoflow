import { z } from "zod";

export const PageContentScopeSchema = z.enum(["main", "selection", "element", "page"]);
export const PageContentSegmentSchema = z.enum(["block", "paragraph", "sentence"]);

export const PageContentCoverageSchema = z
  .object({
    scope: PageContentScopeSchema,
    loadedDomOnly: z.literal(true),
    excludedKinds: z.array(z.string().min(1)).max(32),
    unsupportedKinds: z.array(z.string().min(1)).max(32),
    truncated: z.boolean(),
    maxChars: z.number().int().positive().optional(),
  })
  .strict();

export const PageContentBlockSchema = z
  .object({
    id: z.string().min(1),
    textRef: z.string().min(1),
    parentBlockId: z.string().min(1).nullable(),
    kind: z.enum(["heading", "paragraph", "list_item", "table_cell"]),
    text: z.string(),
    order: z.number().int().nonnegative(),
    continuation: z
      .object({
        parentBlockId: z.string().min(1),
        part: z.number().int().positive(),
        totalParts: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const PageContentReadSchema = z
  .object({
    ok: z.literal(true),
    snapshotRef: z.string().min(1),
    documentId: z.string().min(1),
    pageKey: z.string().min(1),
    blocks: PageContentBlockSchema.array().max(50_000).optional(),
    text: z.string(),
    nextCursor: z.string().min(1).nullable(),
    returnedChars: z.number().int().nonnegative(),
    totalChars: z.number().int().nonnegative(),
    complete: z.boolean(),
    coverage: PageContentCoverageSchema,
  })
  .strict();

export const PageContentErrorSchema = z
  .object({
    ok: z.literal(false),
    code: z.string().min(1),
    retryable: z.boolean(),
    recovery: z.string().min(1),
    error: z.string().min(1),
    candidates: z.array(z.record(z.string(), z.unknown())).optional(),
    candidatesTruncated: z.boolean().optional(),
  })
  .strict();

export const PageContentResponseSchema = z.union([PageContentReadSchema, PageContentErrorSchema]);

const QuoteQuerySchema = z
  .object({
    exact: z.string().min(1),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    withinTextRef: z.string().min(1).optional(),
  })
  .strict();
const SliceQuerySchema = z
  .object({
    textRef: z.string().min(1),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .strict();
const MergeQuerySchema = z
  .object({ textRefs: z.array(z.string().min(1)).min(2).max(100) })
  .strict();
const ElementQuerySchema = z
  .object({
    idx: z.number().int().positive().optional(),
    selector: z.string().min(1).max(4_000).optional(),
  })
  .strict()
  .refine(
    (value) => (value.idx === undefined) !== (value.selector === undefined),
    "idx 或 selector 必须二选一",
  );

export const PageContentResolveQuerySchema = z
  .object({
    id: z.string().min(1).max(128),
    quote: QuoteQuerySchema.optional(),
    slice: SliceQuerySchema.optional(),
    merge: MergeQuerySchema.optional(),
    element: ElementQuerySchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ([value.quote, value.slice, value.merge, value.element].filter(Boolean).length !== 1) {
      context.addIssue({
        code: "custom",
        message: "query 必须在 quote/slice/merge/element 中选择一种",
      });
    }
  });

export const PageContentResolveItemSchema = z
  .object({
    id: z.string().min(1),
    status: z.enum(["resolved", "not_found", "ambiguous", "stale"]),
    code: z.string().optional(),
    error: z.string().optional(),
    textRef: z.string().optional(),
    elementRef: z.string().optional(),
    text: z.string().optional(),
    matchCount: z.number().int().nonnegative().optional(),
    anchor: z.record(z.string(), z.unknown()).optional(),
    evidence: z.record(z.string(), z.unknown()).optional(),
    candidates: z.array(z.record(z.string(), z.unknown())).optional(),
    candidatesTruncated: z.boolean().optional(),
  })
  .strict();

export const PageContentResolveResponseSchema = z
  .object({
    ok: z.literal(true),
    snapshotRef: z.string().min(1),
    documentId: z.string().min(1),
    pageKey: z.string().min(1),
    items: PageContentResolveItemSchema.array().max(100),
  })
  .strict();

export type PageContentScope = z.infer<typeof PageContentScopeSchema>;
export type PageContentSegment = z.infer<typeof PageContentSegmentSchema>;
export type PageContentBlock = z.infer<typeof PageContentBlockSchema>;
export type PageContentRead = z.infer<typeof PageContentReadSchema>;
export type PageContentResponse = z.infer<typeof PageContentResponseSchema>;
export type PageContentResolveQuery = z.infer<typeof PageContentResolveQuerySchema>;
export type PageContentResolveItem = z.infer<typeof PageContentResolveItemSchema>;
