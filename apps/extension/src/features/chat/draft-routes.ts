import { ArtifactIdSchema, ConversationIdSchema } from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { ConversationDraftRepository } from "./drafts";

const DraftKeySchema = z.object({ conversationId: ConversationIdSchema }).strict();
const DraftUpdateSchema = DraftKeySchema.extend({
  expectedRevision: z.number().int().nonnegative(),
  patch: z
    .object({
      text: z.string().max(100_000).optional(),
      artifactIds: z
        .array(ArtifactIdSchema)
        .max(20)
        .refine((ids) => new Set(ids).size === ids.length, "Draft artifact IDs must be unique")
        .optional(),
    })
    .strict(),
}).strict();
const DraftConsumeSchema = DraftKeySchema.extend({
  expectedRevision: z.number().int().nonnegative(),
  consumed: z
    .object({
      text: z.string().max(100_000),
      artifactIds: z.array(ArtifactIdSchema).max(20),
    })
    .strict(),
}).strict();

export function registerConversationDraftRoutes<T extends RpcRouter>(
  router: T,
  drafts: Pick<ConversationDraftRepository, "get" | "update" | "consume">,
): T {
  return router
    .register("draft.get", DraftKeySchema, ({ conversationId }) => drafts.get(conversationId))
    .register("draft.update", DraftUpdateSchema, ({ conversationId, expectedRevision, patch }) =>
      drafts.update(conversationId, expectedRevision, {
        ...(patch.text === undefined ? {} : { text: patch.text }),
        ...(patch.artifactIds === undefined ? {} : { artifactIds: patch.artifactIds }),
      }),
    )
    .register(
      "draft.consume",
      DraftConsumeSchema,
      ({ conversationId, expectedRevision, consumed }) =>
        drafts.consume(conversationId, expectedRevision, consumed),
    );
}
