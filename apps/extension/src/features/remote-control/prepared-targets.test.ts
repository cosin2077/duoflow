import { RunIdSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { PreparedRemoteTargetStore } from "./prepared-targets";

describe("PreparedRemoteTargetStore", () => {
  it("rolls back a new conversation and its created Tab", async () => {
    const runId = RunIdSchema.parse("run_00000000-0000-4000-8000-000000000001");
    const deleteConversation = vi.fn(async () => undefined);
    const closeTab = vi.fn(async () => undefined);
    const store = new PreparedRemoteTargetStore({
      deleteConversation,
      discardDraft: vi.fn(async () => undefined),
      closeTab,
    });
    const prepared = store.set(
      "task_1",
      { runId, tabId: 9, createdTab: true },
      { tabId: "9", convId: "conversation_1" },
      "conversation",
    );

    await prepared.rollback?.();

    expect(deleteConversation).toHaveBeenCalledWith(runId);
    expect(closeTab).toHaveBeenCalledWith(9);
    expect(store.get("task_1")).toBeUndefined();
  });

  it("discards only a new Draft Run when the conversation already existed", async () => {
    const runId = RunIdSchema.parse("run_00000000-0000-4000-8000-000000000002");
    const discardDraft = vi.fn(async () => undefined);
    const deleteConversation = vi.fn(async () => undefined);
    const store = new PreparedRemoteTargetStore({
      deleteConversation,
      discardDraft,
      closeTab: vi.fn(async () => undefined),
    });
    const prepared = store.set(
      "task_1",
      { runId, tabId: 7, createdTab: false },
      { tabId: "7", convId: "conversation_1" },
      "draft",
    );

    await prepared.rollback?.();

    expect(discardDraft).toHaveBeenCalledWith(runId);
    expect(deleteConversation).not.toHaveBeenCalled();
    expect(store.get("task_1")).toBeUndefined();
  });
});
