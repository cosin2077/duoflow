import {
  AnnotationColorSchema,
  AnnotationIdSchema,
  NewMemoryInputSchema,
  NewResearchAnchorSchema,
  ResearchAnchorIdSchema,
  TextQuoteAnchorSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { WebAssistDatabase } from "../../platform/storage/database";
import { AnnotationService } from "./annotations";
import type { ResearchCompletionInput } from "./completion";
import { MemoryService } from "./memory";
import { ResearchAnchorService } from "./research-anchors";

const PageUrlSchema = z.string().url();

export function registerResearchRoutes<T extends RpcRouter>(
  router: T,
  database: WebAssistDatabase,
  now: () => number = Date.now,
  complete?: (input: ResearchCompletionInput) => Promise<{ text: string; model: string }>,
): T {
  const annotations = new AnnotationService(database, now);
  const memories = new MemoryService(database, now);
  const researchAnchors = new ResearchAnchorService(database, now);
  const registered = router
    .register(
      "research.annotation.create",
      z
        .object({
          pageUrl: PageUrlSchema,
          anchor: TextQuoteAnchorSchema,
          color: AnnotationColorSchema,
          note: z.string().max(10_000).optional(),
        })
        .strict(),
      ({ pageUrl, anchor, color, note }) =>
        annotations.create({
          pageUrl,
          anchor,
          color,
          ...(note === undefined ? {} : { note }),
        }),
    )
    .register(
      "research.annotation.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      ({ pageUrl }) => annotations.list(pageUrl),
    )
    .register(
      "research.annotation.update",
      z
        .object({
          id: AnnotationIdSchema,
          pageUrl: PageUrlSchema,
          color: AnnotationColorSchema.optional(),
          note: z.string().max(10_000).optional(),
        })
        .strict(),
      ({ id, pageUrl, color, note }) =>
        annotations.update(
          id,
          {
            ...(color === undefined ? {} : { color }),
            ...(note === undefined ? {} : { note }),
          },
          pageUrl,
        ),
    )
    .register(
      "research.annotation.delete",
      z.object({ id: AnnotationIdSchema, pageUrl: PageUrlSchema }).strict(),
      async ({ id, pageUrl }) => {
        await annotations.remove(id, pageUrl);
        return { deleted: true };
      },
    )
    .register("research.memory.remember", NewMemoryInputSchema, (input) => memories.remember(input))
    .register(
      "research.memory.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      ({ pageUrl }) => memories.relevantTo(pageUrl),
    )
    .register("research.anchor.create", NewResearchAnchorSchema, (input) =>
      researchAnchors.create(input),
    )
    .register(
      "research.anchor.update-translation",
      z
        .object({
          id: ResearchAnchorIdSchema,
          content: z.string().trim().min(1).max(100_000),
          model: z.string().trim().min(1).max(500),
        })
        .strict(),
      ({ id, content, model }) => researchAnchors.updateTranslation(id, { content, model }),
    )
    .register(
      "research.anchor.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      ({ pageUrl }) => researchAnchors.list(pageUrl),
    )
    .register(
      "research.library.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      async ({ pageUrl }) => {
        const [siteAnnotations, siteResearchAnchors] = await Promise.all([
          annotations.listSite(pageUrl),
          researchAnchors.listSite(pageUrl),
        ]);
        return {
          annotations: siteAnnotations,
          researchAnchors: siteResearchAnchors,
        };
      },
    )
    .register(
      "research.anchor.delete",
      z.object({ id: ResearchAnchorIdSchema }).strict(),
      async ({ id }) => {
        await researchAnchors.remove(id);
        return { deleted: true };
      },
    );
  if (complete) {
    registered.register(
      "research.complete",
      z.discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("translate"),
            text: z.string().trim().min(1).max(100_000),
            targetLanguage: z.string().trim().min(1).max(100),
            pageUrl: PageUrlSchema,
          })
          .strict(),
        z
          .object({
            kind: z.literal("ask"),
            text: z.string().trim().min(1).max(100_000),
            question: z.string().trim().min(1).max(100_000),
            pageUrl: PageUrlSchema,
          })
          .strict(),
      ]),
      complete,
    );
  }
  return registered;
}
