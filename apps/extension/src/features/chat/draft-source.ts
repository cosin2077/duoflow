import {
  type ArtifactId,
  type ConversationDraft,
  ConversationDraftSchema,
  type ConversationId,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import type { ConsumedConversationDraft, ConversationDraftPatch } from "./drafts";

export interface ConversationDraftSource {
  get(conversationId: ConversationId): Promise<ConversationDraft>;
  update(
    conversationId: ConversationId,
    expectedRevision: number,
    patch: ConversationDraftPatch,
  ): Promise<ConversationDraft>;
  consume(
    conversationId: ConversationId,
    expectedRevision: number,
    consumed: ConsumedConversationDraft,
  ): Promise<ConversationDraft>;
}

export const chromeConversationDraftSource: ConversationDraftSource = {
  async get(conversationId) {
    return ConversationDraftSchema.parse(
      await createChromeRpcClient().call("draft.get", { conversationId }),
    );
  },
  async update(conversationId, expectedRevision, patch) {
    return ConversationDraftSchema.parse(
      await createChromeRpcClient().call("draft.update", {
        conversationId,
        expectedRevision,
        patch,
      }),
    );
  },
  async consume(conversationId, expectedRevision, consumed) {
    return ConversationDraftSchema.parse(
      await createChromeRpcClient().call("draft.consume", {
        conversationId,
        expectedRevision,
        consumed: {
          text: consumed.text,
          artifactIds: consumed.artifactIds as ArtifactId[],
        },
      }),
    );
  },
};

export function createMemoryConversationDraftSource(
  now: () => number = Date.now,
): ConversationDraftSource {
  const drafts = new Map<ConversationId, ConversationDraft>();
  const get = (conversationId: ConversationId): ConversationDraft => {
    const current = drafts.get(conversationId);
    if (current !== undefined) return current;
    const created = ConversationDraftSchema.parse({
      conversationId,
      text: "",
      artifactIds: [],
      revision: 0,
      updatedAt: now(),
    });
    drafts.set(conversationId, created);
    return created;
  };
  return {
    async get(conversationId) {
      return get(conversationId);
    },
    async update(conversationId, expectedRevision, patch) {
      const current = get(conversationId);
      if (current.revision !== expectedRevision) throw new Error("Draft revision is stale");
      const next = ConversationDraftSchema.parse({
        ...current,
        ...patch,
        revision: current.revision + 1,
        updatedAt: now(),
      });
      drafts.set(conversationId, next);
      return next;
    },
    async consume(conversationId, expectedRevision, consumed) {
      const current = get(conversationId);
      if (current.revision !== expectedRevision || current.text !== consumed.text) {
        throw new Error("Draft revision is stale");
      }
      const consumedIds = new Set(consumed.artifactIds);
      const next = ConversationDraftSchema.parse({
        ...current,
        text: "",
        artifactIds: current.artifactIds.filter((id) => !consumedIds.has(id)),
        revision: current.revision + 1,
        updatedAt: now(),
      });
      drafts.set(conversationId, next);
      return next;
    },
  };
}
