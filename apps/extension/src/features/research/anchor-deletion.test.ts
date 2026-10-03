import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  ConversationSchema,
  createId,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { stopAnchoredConversation } from "./anchor-deletion";

function snapshot(status: string) {
  const conversationId = createId("conversation");
  return AgentSessionSnapshotSchema.parse({
    run: AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status,
      target: {
        tabId: 1,
        frameId: 0,
        documentId: "document-1",
        url: "https://example.test/article",
      },
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    }),
    conversation: ConversationSchema.parse({
      id: conversationId,
      title: "Inline conversation",
      messageIds: [],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    }),
    messages: [],
  });
}

describe("stopAnchoredConversation", () => {
  it("stops an active Run and waits for its terminal snapshot before deletion continues", async () => {
    const running = snapshot("running");
    const aborted = AgentSessionSnapshotSchema.parse({
      ...running,
      run: { ...running.run, status: "aborted" },
    });
    const source = {
      get: vi
        .fn()
        .mockResolvedValueOnce(running)
        .mockResolvedValueOnce(running)
        .mockResolvedValueOnce(aborted),
      stop: vi.fn(async () => undefined),
    };
    let currentTime = 0;

    await stopAnchoredConversation(source, running.run.id, {
      now: () => currentTime,
      wait: async (milliseconds) => {
        currentTime += milliseconds;
      },
    });

    expect(source.stop).toHaveBeenCalledExactlyOnceWith(running.run.id);
    expect(source.get).toHaveBeenCalledTimes(3);
  });

  it("fails closed when stop does not reach a terminal state before the timeout", async () => {
    const running = snapshot("running");
    const source = {
      get: vi.fn(async () => running),
      stop: vi.fn(async () => undefined),
    };
    let currentTime = 0;

    await expect(
      stopAnchoredConversation(source, running.run.id, {
        timeoutMs: 75,
        now: () => currentTime,
        wait: async (milliseconds) => {
          currentTime += milliseconds;
        },
      }),
    ).rejects.toMatchObject({ code: "RUN_FINALIZE_TIMEOUT" });

    expect(source.stop).toHaveBeenCalledExactlyOnceWith(running.run.id);
  });

  it("does not stop a draft or an already completed Run", async () => {
    for (const status of ["created", "completed"]) {
      const current = snapshot(status);
      const source = {
        get: vi.fn(async () => current),
        stop: vi.fn(async () => undefined),
      };

      await stopAnchoredConversation(source, current.run.id);

      expect(source.stop).not.toHaveBeenCalled();
      expect(source.get).toHaveBeenCalledExactlyOnceWith(current.run.id);
    }
  });
});
