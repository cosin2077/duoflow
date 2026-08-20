import {
  AnnotationColorSchema,
  NewMemoryInputSchema,
  TextQuoteAnchorSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { WebAssistDatabase } from "../../platform/storage/database";
import { AnnotationService } from "./annotations";
import { MemoryService } from "./memory";

const PageUrlSchema = z.string().url();

export function registerResearchRoutes<T extends RpcRouter>(
  router: T,
  database: WebAssistDatabase,
  now: () => number = Date.now,
): T {
  const annotations = new AnnotationService(database, now);
  const memories = new MemoryService(database, now);
  router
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
    .register("research.memory.remember", NewMemoryInputSchema, (input) => memories.remember(input))
    .register(
      "research.memory.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      ({ pageUrl }) => memories.relevantTo(pageUrl),
    );
  return router;
}
