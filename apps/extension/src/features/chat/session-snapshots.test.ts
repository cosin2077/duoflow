import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  type ConversationId,
  ConversationSchema,
  createId,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import { isOlderSnapshot, mergeSnapshotIntoList, mergeSnapshotLists } from "./session-snapshots";

const conversation = (): ConversationId => createId("conversation");

function snapshot(
  conversationId: ConversationId,
  {
    revision,
    runId,
    runRevision,
    createdAt = 1,
    updatedAt,
    lastUserMessageAt,
  }: {
    revision: number;
    runId?: string;
    runRevision?: number;
    createdAt?: number;
    updatedAt: number;
    lastUserMessageAt?: number;
  },
): AgentSessionSnapshot {
  return {
    run: AgentRunSchema.parse({
      id: runId ?? createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "completed",
      target: { tabId: 1, frameId: 0, documentId: "doc-1", url: "https://example.test/" },
      revision: runRevision ?? revision,
      eventSequence: revision,
      createdAt,
      updatedAt,
    }),
    conversation: ConversationSchema.parse({
      id: conversationId,
      title: conversationId,
      messageIds: [],
      createdAt,
      updatedAt,
      ...(lastUserMessageAt === undefined ? {} : { lastUserMessageAt }),
      revision,
    }),
    messages: [],
  } as AgentSessionSnapshot;
}

describe("session snapshot merging", () => {
  it("treats a higher conversation revision as newer even with an older run", () => {
    const id = conversation();
    const current = snapshot(id, { revision: 3, runId: createId("run"), updatedAt: 5 });
    const next = snapshot(id, { revision: 2, runId: createId("run"), updatedAt: 9 });
    expect(isOlderSnapshot(current, next)).toBe(true);
    expect(isOlderSnapshot(next, current)).toBe(false);
  });

  it("compares run revisions only within the same conversation and run", () => {
    const id = conversation();
    const runId = createId("run");
    const current = snapshot(id, { revision: 2, runId, runRevision: 4, updatedAt: 5 });
    expect(
      isOlderSnapshot(current, snapshot(id, { revision: 2, runId, runRevision: 3, updatedAt: 6 })),
    ).toBe(true);
    // Same conversation revision, a different run: neither side is stale.
    expect(
      isOlderSnapshot(
        current,
        snapshot(id, { revision: 2, runId: createId("run"), runRevision: 1, updatedAt: 6 }),
      ),
    ).toBe(false);
  });

  it("ignores snapshots belonging to another conversation", () => {
    expect(
      isOlderSnapshot(
        snapshot(conversation(), { revision: 9, updatedAt: 9 }),
        snapshot(conversation(), { revision: 1, updatedAt: 1 }),
      ),
    ).toBe(false);
  });

  it("inserts, dedupes and orders by lastUserMessageAt with createdAt fallback", () => {
    const one = snapshot(conversation(), { revision: 1, createdAt: 10, updatedAt: 10 });
    const two = snapshot(conversation(), { revision: 1, createdAt: 20, updatedAt: 20 });
    const merged = mergeSnapshotIntoList([two], one);
    expect(merged.map((entry) => entry.conversation.id)).toEqual([
      two.conversation.id,
      one.conversation.id,
    ]);

    // Streaming/status updatedAt bump without a new user message must not jump order.
    const oneStreaming = {
      ...one,
      conversation: { ...one.conversation, revision: 2, updatedAt: 999 },
    };
    const stable = mergeSnapshotIntoList(merged, oneStreaming);
    expect(stable.map((entry) => entry.conversation.id)).toEqual([
      two.conversation.id,
      one.conversation.id,
    ]);

    // Continuing an older conversation with a new user message bubbles it to the top.
    const oneContinued = {
      ...oneStreaming,
      conversation: {
        ...oneStreaming.conversation,
        revision: 3,
        updatedAt: 1_000,
        lastUserMessageAt: 500,
      },
    };
    const bubbled = mergeSnapshotIntoList(stable, oneContinued);
    expect(bubbled).toHaveLength(2);
    expect(bubbled[0]?.conversation.id).toBe(one.conversation.id);
    expect(bubbled[0]?.conversation.revision).toBe(3);
  });

  it("keeps the shared identity for a stale or unchanged receipt", () => {
    const current = snapshot(conversation(), { revision: 3, updatedAt: 10 });
    const list = [current];
    expect(
      mergeSnapshotIntoList(list, {
        ...current,
        conversation: { ...current.conversation, revision: 2 },
      }),
    ).toBe(list);
    expect(mergeSnapshotIntoList(list, current)).toBe(list);
  });

  it("merges a listed library without rewinding live entries", () => {
    const live = snapshot(conversation(), { revision: 5, createdAt: 10, updatedAt: 10 });
    const fresh = snapshot(conversation(), { revision: 1, createdAt: 30, updatedAt: 30 });
    const stale = { ...live, conversation: { ...live.conversation, revision: 4 } };
    const merged = mergeSnapshotLists([live], [stale, fresh]);
    expect(merged.map((entry) => entry.conversation.id)).toEqual([
      fresh.conversation.id,
      live.conversation.id,
    ]);
    expect(merged[1]?.conversation.revision).toBe(5);
  });

  it("places pinned conversations first ordered by pinnedAt descending and restores chronological order on unpin", () => {
    const oldest = snapshot(conversation(), { revision: 1, createdAt: 10, updatedAt: 10 });
    const middle = snapshot(conversation(), { revision: 1, createdAt: 20, updatedAt: 20 });
    const newest = snapshot(conversation(), { revision: 1, createdAt: 30, updatedAt: 30 });

    const pinnedOldest = {
      ...oldest,
      conversation: { ...oldest.conversation, revision: 2, pinnedAt: 100 },
    };
    const pinnedMiddle = {
      ...middle,
      conversation: { ...middle.conversation, revision: 2, pinnedAt: 200 },
    };

    const ordered = mergeSnapshotLists([], [newest, pinnedOldest, pinnedMiddle]);
    expect(ordered.map((entry) => entry.conversation.id)).toEqual([
      middle.conversation.id,
      oldest.conversation.id,
      newest.conversation.id,
    ]);

    const { pinnedAt: _removed, ...restOldest } = pinnedOldest.conversation;
    const unpinnedOldest = {
      ...pinnedOldest,
      conversation: { ...restOldest, revision: 3 },
    };
    const afterUnpin = mergeSnapshotIntoList(ordered, unpinnedOldest);
    expect(afterUnpin.map((entry) => entry.conversation.id)).toEqual([
      middle.conversation.id,
      newest.conversation.id,
      oldest.conversation.id,
    ]);
  });
});
