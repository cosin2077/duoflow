import {
  type AgentRun,
  AgentRunSchema,
  type AgentSessionSnapshot,
  type ConversationId,
  ConversationSchema,
  createId,
  type RunId,
  type SessionId,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { isOlderSnapshot, mergeSnapshotIntoList } from "../chat/session-snapshots";
import {
  pickCanonicalConversationRun,
  selectCanonicalRunsByConversation,
  shouldPreferConversationRun,
} from "./canonical-run";

function makeRun(
  overrides: Partial<AgentRun> & { id?: RunId; conversationId: ConversationId },
): AgentRun {
  return AgentRunSchema.parse({
    id: overrides.id ?? (createId("run") as RunId),
    sessionId: overrides.sessionId ?? (createId("session") as SessionId),
    contextScope: "unbound",
    mode: "guarded",
    status: "completed",
    providerProfileId: "profile_1",
    providerModel: "gpt-4o",
    revision: 1,
    eventSequence: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  });
}

describe("canonical-run", () => {
  it("always prefers a non-terminal run over a terminal run in the same conversation even on timestamp tie", () => {
    const conv1 = createId("conversation") as ConversationId;
    const aborted = makeRun({
      conversationId: conv1,
      status: "aborted",
      createdAt: 1_000,
      updatedAt: 5_000,
      revision: 10,
    });
    const paused = makeRun({
      conversationId: conv1,
      status: "paused",
      createdAt: 2_000,
      updatedAt: 5_000,
      revision: 3,
    });

    expect(shouldPreferConversationRun(paused, aborted)).toBe(true);
    expect(shouldPreferConversationRun(aborted, paused)).toBe(false);
    expect(pickCanonicalConversationRun([aborted, paused], conv1)?.id).toBe(paused.id);
    expect(pickCanonicalConversationRun([paused, aborted], conv1)?.id).toBe(paused.id);
  });

  it("prefers higher revision/eventSequence for updates to the same run", () => {
    const conv1 = createId("conversation") as ConversationId;
    const runId = createId("run") as RunId;
    const older = makeRun({
      id: runId,
      conversationId: conv1,
      status: "running",
      revision: 2,
      eventSequence: 4,
      updatedAt: 2_000,
    });
    const newer = makeRun({
      id: runId,
      conversationId: conv1,
      status: "paused",
      revision: 3,
      eventSequence: 5,
      updatedAt: 2_000,
    });

    expect(shouldPreferConversationRun(newer, older)).toBe(true);
    expect(shouldPreferConversationRun(older, newer)).toBe(false);
  });

  it("deduplicates multiple runs per conversation and sorts newest-first", () => {
    const conv1 = createId("conversation") as ConversationId;
    const conv2 = createId("conversation") as ConversationId;
    const conv1Aborted = makeRun({
      conversationId: conv1,
      status: "aborted",
      updatedAt: 3_000,
    });
    const conv1Paused = makeRun({
      conversationId: conv1,
      status: "paused",
      updatedAt: 2_500,
    });
    const conv2Done = makeRun({
      conversationId: conv2,
      status: "completed",
      updatedAt: 4_000,
    });

    const map = selectCanonicalRunsByConversation([conv1Aborted, conv1Paused, conv2Done]);
    expect([...map.entries()].map(([conversationId, run]) => [conversationId, run.id])).toEqual([
      [conv2, conv2Done.id],
      [conv1, conv1Paused.id],
    ]);
  });

  it("prevents mergeSnapshotIntoList from downgrading a paused run to an older aborted run with equal conversation revision", () => {
    const conv1 = createId("conversation") as ConversationId;
    const conversation = ConversationSchema.parse({
      id: conv1,
      title: "Test",
      messageIds: [],
      createdAt: 1_000,
      updatedAt: 5_000,
      revision: 3,
    });
    const pausedSnapshot: AgentSessionSnapshot = {
      conversation,
      messages: [],
      run: makeRun({
        conversationId: conv1,
        status: "paused",
        createdAt: 2_000,
        updatedAt: 5_000,
        revision: 2,
      }),
    };
    const abortedSnapshot: AgentSessionSnapshot = {
      conversation,
      messages: [],
      run: makeRun({
        conversationId: conv1,
        status: "aborted",
        createdAt: 1_000,
        updatedAt: 5_000,
        revision: 8,
      }),
    };

    expect(isOlderSnapshot(pausedSnapshot, abortedSnapshot)).toBe(true);
    expect(isOlderSnapshot(abortedSnapshot, pausedSnapshot)).toBe(false);
    expect(mergeSnapshotIntoList([pausedSnapshot], abortedSnapshot)[0]?.run.id).toBe(
      pausedSnapshot.run.id,
    );
    expect(mergeSnapshotIntoList([abortedSnapshot], pausedSnapshot)[0]?.run.id).toBe(
      pausedSnapshot.run.id,
    );
  });

  it("keeps stable createdAt order when concurrently running conversations receive newer updatedAt timestamps", () => {
    const olderConvId = createId("conversation") as ConversationId;
    const newerConvId = createId("conversation") as ConversationId;
    const olderInitial: AgentSessionSnapshot = {
      conversation: ConversationSchema.parse({
        id: olderConvId,
        title: "Earlier task",
        messageIds: [],
        createdAt: 1_000,
        updatedAt: 1_000,
        revision: 1,
      }),
      messages: [],
      run: makeRun({ conversationId: olderConvId, status: "running", updatedAt: 1_000 }),
    };
    const newerInitial: AgentSessionSnapshot = {
      conversation: ConversationSchema.parse({
        id: newerConvId,
        title: "Later task",
        messageIds: [],
        createdAt: 2_000,
        updatedAt: 2_000,
        revision: 1,
      }),
      messages: [],
      run: makeRun({ conversationId: newerConvId, status: "running", updatedAt: 2_000 }),
    };

    const olderStreamed: AgentSessionSnapshot = {
      ...olderInitial,
      conversation: { ...olderInitial.conversation, updatedAt: 9_000, revision: 2 },
      run: { ...olderInitial.run, updatedAt: 9_000, revision: 2 },
    };

    const merged = mergeSnapshotIntoList([newerInitial, olderInitial], olderStreamed);
    expect(merged.map((entry) => entry.conversation.id)).toEqual([newerConvId, olderConvId]);
  });
});
