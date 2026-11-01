import { z } from "zod";

import { ArtifactIdSchema } from "./ids";

const TimestampSchema = z.number().int().nonnegative();
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/iu);

export const PageSourceKindSchema = z.enum([
  "dom",
  "html",
  "script",
  "stylesheet",
  "source-map",
  "response",
]);
export const PageSourceOriginSchema = z.enum(["dom", "page", "debugger", "network"]);

export const PageSourceResourceSchema = z
  .object({
    id: z.string().min(1),
    tabId: z.number().int().nonnegative(),
    documentId: z.string().min(1),
    kind: PageSourceKindSchema,
    source: PageSourceOriginSchema,
    url: z.string().max(4_000),
    mimeType: z.string().min(1).max(255),
    size: z.number().int().nonnegative(),
    sha256: Sha256Schema.optional(),
    sourceMapUrl: z.string().max(4_000).optional(),
    artifactId: ArtifactIdSchema.optional(),
    capturedAt: TimestampSchema,
    availability: z.enum(["available", "unavailable"]),
    unavailableReason: z.string().min(1).max(500).optional(),
    redacted: z.boolean(),
    truncated: z.boolean(),
  })
  .strict()
  .superRefine((resource, context) => {
    if (resource.availability === "available" && resource.sha256 === undefined) {
      context.addIssue({
        code: "custom",
        path: ["sha256"],
        message: "Available source requires a digest",
      });
    }
    if (resource.availability === "unavailable" && resource.unavailableReason === undefined) {
      context.addIssue({
        code: "custom",
        path: ["unavailableReason"],
        message: "Unavailable source requires a reason",
      });
    }
  });

export const PageSourceSearchQuerySchema = z
  .object({
    tabId: z.number().int().nonnegative(),
    documentId: z.string().min(1).optional(),
    kinds: z.array(PageSourceKindSchema).max(6).optional(),
    url: z.string().max(1_000).optional(),
    text: z.string().max(1_000).optional(),
    regex: z.boolean().default(false),
    maxSize: z.number().int().positive().max(20_000_000).optional(),
    limit: z.number().int().min(1).max(50).default(50),
  })
  .strict()
  .refine((query) => Boolean(query.text?.trim() || query.url?.trim() || query.kinds?.length), {
    message: "Source search requires a filter",
  });

export const PageSourceReadRequestSchema = z
  .object({
    resourceId: z.string().min(1),
    startLine: z.number().int().min(1).default(1),
    lineCount: z.number().int().min(1).max(500).default(100),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(64 * 1024)
      .default(16 * 1024),
  })
  .strict();

export const PageSourceOriginalLocationSchema = z
  .object({
    url: z.string().max(4_000),
    line: z.number().int().min(1),
    column: z.number().int().min(1),
  })
  .strict();

export const PageSourceSearchHitSchema = z
  .object({
    resourceId: z.string().min(1),
    kind: PageSourceKindSchema,
    url: z.string().max(4_000),
    line: z.number().int().min(1),
    snippet: z.string().max(2_048),
    artifactId: ArtifactIdSchema.optional(),
    originalLocation: PageSourceOriginalLocationSchema.optional(),
  })
  .strict();

export const PageSourceReadResultSchema = z
  .object({
    resource: PageSourceResourceSchema,
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    text: z.string().max(64 * 1024),
    hasMore: z.boolean(),
    // Additive and optional on purpose: absence means the window came back whole, so existing
    // callers keep working while a clipped line can say so instead of looking complete.
    truncated: z.boolean().optional(),
  })
  .strict();

export const PageSourceOverlaySchema = z
  .object({
    id: z.string().min(1),
    tabId: z.number().int().nonnegative(),
    documentId: z.string().min(1),
    origin: z.string().url(),
    urlPattern: z.string().min(1).max(4_000),
    kind: z.enum(["css", "javascript"]),
    code: z.string().min(1).max(500_000),
    persistent: z.boolean(),
    enabled: z.boolean(),
    applications: z
      .array(
        z
          .object({
            tabId: z.number().int().nonnegative(),
            documentId: z.string().min(1),
          })
          .strict(),
      )
      .max(200),
    userScriptId: z.string().min(1).optional(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export type PageSourceKind = z.infer<typeof PageSourceKindSchema>;
export type PageSourceOrigin = z.infer<typeof PageSourceOriginSchema>;
export type PageSourceResource = z.infer<typeof PageSourceResourceSchema>;
export type PageSourceSearchQuery = z.infer<typeof PageSourceSearchQuerySchema>;
export type PageSourceReadRequest = z.infer<typeof PageSourceReadRequestSchema>;
export type PageSourceSearchHit = z.infer<typeof PageSourceSearchHitSchema>;
export type PageSourceReadResult = z.infer<typeof PageSourceReadResultSchema>;
export type PageSourceOriginalLocation = z.infer<typeof PageSourceOriginalLocationSchema>;
export type PageSourceOverlay = z.infer<typeof PageSourceOverlaySchema>;
