import { describe, expect, it } from "vitest";
import { formatConversationTime, isEmptyDraftConversation } from "./ConversationMenu";

const base = {
  runId: "run_a" as never,
  title: "新对话",
  status: "completed" as const,
  updatedAt: 0,
};

describe("conversation history helpers", () => {
  it("hides never-used drafts but keeps active, queued and real ones", () => {
    expect(isEmptyDraftConversation({ ...base, messages: [] })).toBe(true);
    expect(isEmptyDraftConversation({ ...base, messages: [] }, "run_a")).toBe(false);
    expect(isEmptyDraftConversation({ ...base, messages: [], queueCount: 1 })).toBe(false);
    expect(isEmptyDraftConversation({ ...base, messages: [{ role: "user" } as never] })).toBe(
      false,
    );
    expect(isEmptyDraftConversation(base)).toBe(false);
  });

  it("formats timestamps relative to today", () => {
    const now = new Date(2026, 9, 16, 18, 0).getTime();
    expect(formatConversationTime(new Date(2026, 9, 16, 9, 5).getTime(), now)).toBe("09:05");
    expect(formatConversationTime(new Date(2026, 9, 15, 23, 1).getTime(), now)).toBe("昨天 23:01");
    expect(formatConversationTime(new Date(2026, 8, 3, 7, 0).getTime(), now)).toBe("9月3日 07:00");
    expect(formatConversationTime(new Date(2025, 0, 2).getTime(), now)).toBe("2025年1月2日");
  });
});
