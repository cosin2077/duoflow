import "@testing-library/jest-dom/vitest";
import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  ConversationSchema,
  createId,
} from "@duoflow/contracts";
import { act, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { useSidePanelHistory } from "./use-sidepanel-history";

function makeSnapshot(input: {
  conversationId: AgentSessionSnapshot["conversation"]["id"];
  runId?: AgentSessionSnapshot["run"]["id"];
  title: string;
  createdAt: number;
  revision: number;
  pinnedAt?: number;
}): AgentSessionSnapshot {
  const runId = input.runId ?? createId("run");
  return {
    conversation: ConversationSchema.parse({
      id: input.conversationId,
      title: input.title,
      messageIds: [],
      revision: input.revision,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      lastUserMessageAt: input.createdAt,
      ...(input.pinnedAt !== undefined ? { pinnedAt: input.pinnedAt } : {}),
    }),
    run: AgentRunSchema.parse({
      id: runId,
      sessionId: createId("session"),
      conversationId: input.conversationId,
      mode: "guarded",
      status: "completed",
      revision: 1,
      eventSequence: 1,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    }),
    messages: [],
  };
}

describe("useSidePanelHistory pin/unpin ordering and stale snapshot guard", () => {
  it("reorders immediately on pin and unpin for the same runId while ignoring stale lower-revision snapshots", () => {
    const convOlderId = createId("conversation");
    const convNewerId = createId("conversation");
    const olderRunId = createId("run");
    const newerRunId = createId("run");
    const olderInitial = makeSnapshot({
      conversationId: convOlderId,
      runId: olderRunId,
      title: "Older Session",
      createdAt: 1000,
      revision: 1,
    });
    const newerInitial = makeSnapshot({
      conversationId: convNewerId,
      runId: newerRunId,
      title: "Newer Session",
      createdAt: 2000,
      revision: 1,
    });

    const { result } = renderHook(() => {
      const sessionRef = useRef<AgentSessionSnapshot | undefined>(newerInitial);
      const draftIdRef = useRef(createId("conversation"));
      return useSidePanelHistory({
        historySource: undefined,
        session: newerInitial,
        sessionRef,
        draftIdRef,
      });
    });

    act(() => {
      result.current.setHistory([newerInitial, olderInitial]);
    });
    expect(result.current.conversationItems.map((item) => item.conversationId)).toEqual([
      convNewerId,
      convOlderId,
    ]);

    // 1. Pin older conversation with the SAME runId (revision 2) -> immediately moves to top
    const olderPinned = makeSnapshot({
      conversationId: convOlderId,
      runId: olderRunId,
      title: "Older Session",
      createdAt: 1000,
      revision: 2,
      pinnedAt: 3000,
    });
    act(() => {
      result.current.replaceHistoryEntry(olderPinned);
    });
    expect(result.current.conversationItems.map((item) => item.conversationId)).toEqual([
      convOlderId,
      convNewerId,
    ]);
    expect(result.current.conversationItems[0]?.runId).toBe(olderRunId);
    expect(result.current.conversationItems[0]?.pinnedAt).toBe(3000);

    // 2. Late out-of-order stale unpinned snapshot with the SAME runId (revision 1) must be ignored
    act(() => {
      result.current.replaceHistoryEntry(olderInitial);
    });
    expect(result.current.conversationItems.map((item) => item.conversationId)).toEqual([
      convOlderId,
      convNewerId,
    ]);
    expect(result.current.conversationItems[0]?.pinnedAt).toBe(3000);

    // 3. Unpin older conversation with the SAME runId (revision 3, pinnedAt undefined) -> immediately restores recency order
    const olderUnpinned = makeSnapshot({
      conversationId: convOlderId,
      runId: olderRunId,
      title: "Older Session",
      createdAt: 1000,
      revision: 3,
    });
    act(() => {
      result.current.replaceHistoryEntry(olderUnpinned);
    });
    expect(result.current.conversationItems.map((item) => item.conversationId)).toEqual([
      convNewerId,
      convOlderId,
    ]);
    expect(result.current.conversationItems[1]?.runId).toBe(olderRunId);
    expect(result.current.conversationItems[1]?.pinnedAt).toBeUndefined();
  });
});
