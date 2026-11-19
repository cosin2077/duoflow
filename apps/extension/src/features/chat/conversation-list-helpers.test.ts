import { describe, expect, it } from "vitest";
import {
  formatConversationClock,
  formatConversationDay,
  isEmptyDraftConversation,
} from "./ConversationMenu";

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

  it("formats the row clock only", () => {
    expect(formatConversationClock(new Date(2026, 9, 16, 9, 5).getTime())).toBe("09:05");
    expect(formatConversationClock(new Date(2026, 9, 15, 23, 1).getTime())).toBe("23:01");
  });

  it("always spells out the calendar date in history day headers", () => {
    // 2026-10-16 is a Friday; the week starts Monday 2026-10-12.
    const now = new Date(2026, 9, 16, 18, 0).getTime();
    expect(formatConversationDay(new Date(2026, 9, 16, 9, 5).getTime(), now)).toBe(
      "今天 · 2026年10月16日",
    );
    expect(formatConversationDay(new Date(2026, 9, 15, 23, 1).getTime(), now)).toBe(
      "昨天 · 2026年10月15日",
    );
    expect(formatConversationDay(new Date(2026, 9, 13, 8, 0).getTime(), now)).toBe(
      "周二 · 2026年10月13日",
    );
    expect(formatConversationDay(new Date(2026, 9, 3, 7, 0).getTime(), now)).toBe(
      "2026年10月3日",
    );
    expect(formatConversationDay(new Date(2025, 0, 2, 7, 0).getTime(), now)).toBe(
      "2025年1月2日",
    );
  });

  it("keeps separate headers for two days inside the same compact bucket", () => {
    const now = new Date(2026, 9, 16, 18, 0).getTime();
    // The old compact mode collapsed everything older than yesterday into "更早", which hid the date.
    expect(formatConversationDay(new Date(2026, 9, 14, 10, 0).getTime(), now)).not.toBe(
      formatConversationDay(new Date(2026, 9, 13, 10, 0).getTime(), now),
    );
  });
});
