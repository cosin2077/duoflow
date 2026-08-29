import { ArtifactIdSchema, createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { RpcRouter } from "../../platform/messaging/router";
import { registerConversationDraftRoutes } from "./draft-routes";
import type { ConversationDraftRepository } from "./drafts";

describe("conversation Draft routes", () => {
  it("keeps omitted patch fields absent instead of applying canonical Draft defaults", async () => {
    const update = vi.fn<ConversationDraftRepository["update"]>(
      async (conversationId, expectedRevision, patch) => ({
        conversationId,
        text: patch.text ?? "",
        artifactIds: patch.artifactIds ?? [],
        revision: expectedRevision + 1,
        updatedAt: Date.now(),
      }),
    );
    const router = registerConversationDraftRoutes(new RpcRouter(), {
      get: vi.fn(),
      update,
      consume: vi.fn(),
    });
    const conversationId = createId("conversation");

    await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "draft.update",
      params: { conversationId, expectedRevision: 1, patch: { text: "keep attachments" } },
    });
    expect(update).toHaveBeenLastCalledWith(conversationId, 1, { text: "keep attachments" });

    const artifactId = ArtifactIdSchema.parse(createId("artifact"));
    await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "draft.update",
      params: { conversationId, expectedRevision: 2, patch: { artifactIds: [artifactId] } },
    });
    expect(update).toHaveBeenLastCalledWith(conversationId, 2, { artifactIds: [artifactId] });
  });
});
