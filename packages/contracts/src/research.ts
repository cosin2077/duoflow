import { z } from "zod";

import {
  AnnotationIdSchema,
  ConversationIdSchema,
  MemoryIdSchema,
  ResearchAnchorIdSchema,
} from "./ids";

const TimestampSchema = z.number().int().nonnegative();

export const TextQuoteAnchorSchema = z
  .object({
    exact: z.string().min(1).max(32_000),
    prefix: z.string().max(128),
    suffix: z.string().max(128),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .strict()
  .refine((anchor) => anchor.end > anchor.start, {
    path: ["end"],
    message: "Text quote end must follow its start",
  });

export const AnnotationColorSchema = z.enum(["yellow", "pink", "blue", "green"]);

export const ReadingAidKindSchema = z.enum(["translation", "explanation"]);

export const ReadingAidSourceSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    url: z
      .string()
      .trim()
      .max(2_000)
      .url()
      .refine((value) => {
        const protocol = new URL(value).protocol;
        return protocol === "http:" || protocol === "https:";
      }, "Reading aid sources must use HTTP(S) URLs"),
  })
  .strict();

export const ReadingAidResultSchema = z
  .object({
    kind: ReadingAidKindSchema,
    translation: z.string().trim().min(1).max(8_000).optional(),
    explanation: z.string().trim().min(1).max(12_000).optional(),
    sources: z.array(ReadingAidSourceSchema).max(5).default([]),
  })
  .strict()
  .refine((result) => Boolean(result.translation || result.explanation), {
    message: "Reading aid result requires a translation or explanation",
  });

export const ReadingAidContextSchema = z
  .object({
    before: z.string().max(500).optional(),
    after: z.string().max(500).optional(),
    paragraph: z.string().max(3_000).optional(),
    title: z.string().max(500).optional(),
    url: z.string().max(4_000).url().optional(),
  })
  .strict();

export const ReadingAidTriggerSourceSchema = z.enum(["selection", "selection-bar", "agent"]);

const ReadingAidFields = {
  translation: z.string().trim().min(1).max(8_000).optional(),
  explanation: z.string().trim().min(1).max(12_000).optional(),
  sources: z.array(ReadingAidSourceSchema).max(5).default([]),
  context: ReadingAidContextSchema.optional(),
  source: ReadingAidTriggerSourceSchema.default("agent"),
  batchId: z.string().trim().min(1).max(200).optional(),
};

const ReadingAidRecordFields = {
  ...ReadingAidFields,
  // `content` is retained only for records created by the old translation path.
  content: z.string().trim().min(1).max(100_000).optional(),
  model: z.string().trim().min(1).max(500).optional(),
  targetLanguage: z.string().trim().min(1).max(100).optional(),
};

export const AnnotationRecordSchema = z
  .object({
    id: AnnotationIdSchema,
    pageKey: z.string().url(),
    anchor: TextQuoteAnchorSchema,
    color: AnnotationColorSchema,
    note: z.string().max(10_000).optional(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

const ResearchAnchorBase = {
  id: ResearchAnchorIdSchema,
  pageKey: z.string().url(),
  anchor: TextQuoteAnchorSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
};

const ResearchAnchorRecordUnionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...ResearchAnchorBase,
      kind: z.literal("translation"),
      ...ReadingAidRecordFields,
    })
    .strict(),
  z
    .object({
      ...ResearchAnchorBase,
      kind: z.literal("explanation"),
      ...ReadingAidRecordFields,
    })
    .strict(),
  z
    .object({
      ...ResearchAnchorBase,
      kind: z.literal("agent"),
      conversationId: ConversationIdSchema,
    })
    .strict(),
]);

export const ResearchAnchorRecordSchema = ResearchAnchorRecordUnionSchema.superRefine(
  (record, context) => {
    if (
      (record.kind === "translation" || record.kind === "explanation") &&
      !record.content &&
      !record.translation &&
      !record.explanation
    ) {
      context.addIssue({
        code: "custom",
        path: ["explanation"],
        message: "Reading aid content cannot be empty",
      });
    }
  },
);

export const ReadingAidCandidateSchema = z
  .object({
    kind: ReadingAidKindSchema,
    text: z.string().trim().min(1).max(12_000),
    before: z.string().max(500).optional(),
    after: z.string().max(500).optional(),
    translation: z.string().trim().min(1).max(8_000).optional(),
    explanation: z.string().trim().min(1).max(12_000),
    sources: z.array(ReadingAidSourceSchema).max(5).default([]),
    context: ReadingAidContextSchema.optional(),
    source: ReadingAidTriggerSourceSchema.default("agent"),
  })
  .strict();

export const ReadingAidPatchSchema = z
  .object({
    kind: ReadingAidKindSchema.optional(),
    translation: z.string().trim().min(1).max(8_000).optional(),
    explanation: z.string().trim().min(1).max(12_000).optional(),
    sources: z.array(ReadingAidSourceSchema).max(5).optional(),
    context: ReadingAidContextSchema.optional(),
  })
  .strict();

export const NewResearchAnchorSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("translation"),
      pageUrl: z.string().url(),
      anchor: TextQuoteAnchorSchema,
      content: z.string().min(1).max(100_000),
      model: z.string().min(1).max(500),
      translation: z.string().trim().min(1).max(8_000).optional(),
      explanation: z.string().trim().min(1).max(12_000).optional(),
      sources: z.array(ReadingAidSourceSchema).max(5).optional(),
      targetLanguage: z.string().min(1).max(100),
    })
    .strict(),
  z
    .object({
      kind: z.literal("explanation"),
      pageUrl: z.string().url(),
      anchor: TextQuoteAnchorSchema,
      content: z.string().min(1).max(100_000),
      model: z.string().min(1).max(500),
      translation: z.string().trim().min(1).max(8_000).optional(),
      explanation: z.string().trim().min(1).max(12_000).optional(),
      sources: z.array(ReadingAidSourceSchema).max(5).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("agent"),
      pageUrl: z.string().url(),
      anchor: TextQuoteAnchorSchema,
      conversationId: ConversationIdSchema,
    })
    .strict(),
]);

export const MemoryKindSchema = z.enum(["semantic", "episodic", "procedural", "card"]);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

export const ProcedureEvidencePolaritySchema = z.enum(["success", "failure", "both"]);
export type ProcedureEvidencePolarity = z.infer<typeof ProcedureEvidencePolaritySchema>;

export const ProcedureStatusSchema = z.enum(["active", "retired", "superseded"]);
export type ProcedureStatus = z.infer<typeof ProcedureStatusSchema>;

export const MemoryEntrySchema = z
  .object({
    id: MemoryIdSchema,
    scope: z.enum(["site", "global"]),
    site: z.string().min(1).optional(),
    kind: MemoryKindSchema.optional(),
    entityId: z.string().trim().min(1).max(160).optional(),
    title: z.string().max(100).optional(),
    content: z.string().min(1).max(50_000),
    active: z.boolean().optional(),
    revision: z.number().int().positive().optional(),
    confidence: z.number().min(0).max(1).optional(),
    validFrom: TimestampSchema.optional(),
    validUntil: TimestampSchema.optional(),
    supersededBy: MemoryIdSchema.optional(),
    evidencePolarity: ProcedureEvidencePolaritySchema.optional(),
    supportCount: z.number().int().positive().optional(),
    procedureStatus: ProcedureStatusSchema.optional(),
    sourceTraceIds: z.array(z.string().min(1).max(120)).max(64).optional(),
    sourceTasks: z.array(z.string().min(1).max(240)).max(16).optional(),
    tags: z.array(z.string().trim().min(1).max(48)).max(12).optional(),
    verifiedAt: TimestampSchema.optional(),
    sourceConversationId: ConversationIdSchema.optional(),
    sourceRefs: z.array(z.string().max(300)).max(12).optional(),
    provenance: z.string().min(1).max(500),
    compactedProvenance: z.array(z.string().min(1).max(500)).max(4_096).optional(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .superRefine((memory, context) => {
    if (memory.scope === "site" && memory.site === undefined) {
      context.addIssue({ code: "custom", path: ["site"], message: "Site memory requires a site" });
    }
    if (memory.scope === "global" && memory.site !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["site"],
        message: "Global memory cannot have a site",
      });
    }
  });

const MemoryContentShape = {
  content: z.string().min(1).max(50_000),
  provenance: z.string().min(1).max(500),
  kind: MemoryKindSchema.optional(),
  entityId: z.string().trim().min(1).max(160).optional(),
  confidence: z.number().min(0).max(1).optional(),
  validFrom: TimestampSchema.optional(),
  validUntil: TimestampSchema.optional(),
  supersededBy: MemoryIdSchema.optional(),
  evidencePolarity: ProcedureEvidencePolaritySchema.optional(),
  supportCount: z.number().int().positive().optional(),
  procedureStatus: ProcedureStatusSchema.optional(),
  sourceTraceIds: z.array(z.string().min(1).max(120)).max(64).optional(),
  sourceTasks: z.array(z.string().min(1).max(240)).max(16).optional(),
  tags: z.array(z.string().trim().min(1).max(48)).max(12).optional(),
  sourceConversationId: ConversationIdSchema.optional(),
  sourceRefs: z.array(z.string().max(300)).max(12).optional(),
};

export const NewMemoryInputSchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("site"), site: z.string().min(1), ...MemoryContentShape }).strict(),
  z.object({ scope: z.literal("global"), ...MemoryContentShape }).strict(),
]);

export type TextQuoteAnchor = z.infer<typeof TextQuoteAnchorSchema>;
export type AnnotationColor = z.infer<typeof AnnotationColorSchema>;
export type AnnotationRecord = z.infer<typeof AnnotationRecordSchema>;
export type ResearchAnchorRecord = z.infer<typeof ResearchAnchorRecordSchema>;
export type NewResearchAnchor = z.infer<typeof NewResearchAnchorSchema>;
export type ReadingAidKind = z.infer<typeof ReadingAidKindSchema>;
export type ReadingAidResult = z.infer<typeof ReadingAidResultSchema>;
export type ReadingAidSource = z.infer<typeof ReadingAidSourceSchema>;
export type ReadingAidContext = z.infer<typeof ReadingAidContextSchema>;
export type ReadingAidTriggerSource = z.infer<typeof ReadingAidTriggerSourceSchema>;
export type ReadingAidCandidate = z.infer<typeof ReadingAidCandidateSchema>;
export type ReadingAidPatch = z.infer<typeof ReadingAidPatchSchema>;
export type ReadingAidRecord = Extract<ResearchAnchorRecord, { kind: ReadingAidKind }>;

export function readingAidTranslation(record: ResearchAnchorRecord): string | undefined {
  if (record.kind !== "translation" && record.kind !== "explanation") return undefined;
  return record.translation ?? record.content;
}

export function isReadingAidRecord(record: ResearchAnchorRecord): record is ReadingAidRecord {
  return record.kind === "translation" || record.kind === "explanation";
}

export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;
export type NewMemoryInput = z.infer<typeof NewMemoryInputSchema>;
