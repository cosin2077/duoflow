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
    exact: z.string().min(1).max(20_000),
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

export const AnnotationColorSchema = z.enum(["yellow", "pink", "red", "blue", "green"]);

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

export const ResearchAnchorRecordSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...ResearchAnchorBase,
      kind: z.literal("translation"),
      content: z.string().min(1).max(100_000),
      model: z.string().min(1).max(500),
      targetLanguage: z.string().min(1).max(100),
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

export const NewResearchAnchorSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("translation"),
      pageUrl: z.string().url(),
      anchor: TextQuoteAnchorSchema,
      content: z.string().min(1).max(100_000),
      model: z.string().min(1).max(500),
      targetLanguage: z.string().min(1).max(100),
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

export const MemoryEntrySchema = z
  .object({
    id: MemoryIdSchema,
    scope: z.enum(["site", "global"]),
    site: z.string().min(1).optional(),
    content: z.string().min(1).max(50_000),
    provenance: z.string().min(1).max(500),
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
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;
export type NewMemoryInput = z.infer<typeof NewMemoryInputSchema>;
