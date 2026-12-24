import { CanonicalMessageSchema, ConversationIdSchema, createId } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import {
  ensureTranscriptCurrentDateRollover,
  extractCurrentDateFromMessage,
  formatLocalDateStamp,
  injectAppendOnlyCurrentDateMessages,
} from "./current-date";
import { parsePromptEnvelopeXml } from "./prompt-envelope";

function makeMessage(
  conversationId: string,
  role: "user" | "assistant" | "tool" | "system",
  content: string,
  createdAt: number,
  extra: Record<string, unknown> = {},
) {
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role,
    content,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  });
}

describe("current-date append-only context messages", () => {
  it("anchors initial date to active window start and appends rollover notice across midnight without mutating prefix", () => {
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const day1 = new Date(2026, 4, 10, 23, 50, 0).getTime();
    const day1Reply = new Date(2026, 4, 10, 23, 55, 0).getTime();
    const day2 = new Date(2026, 4, 11, 0, 5, 0).getTime();

    const m1 = makeMessage(conversationId, "user", "晚上好", day1);
    const m2 = makeMessage(conversationId, "assistant", "你好", day1Reply);

    const beforeMidnight = injectAppendOnlyCurrentDateMessages(conversationId, [m1, m2], day1Reply);
    expect(beforeMidnight).toHaveLength(3);
    expect(extractCurrentDateFromMessage(beforeMidnight[0]!)).toBe(
      formatLocalDateStamp(day1).isoDate,
    );
    expect(beforeMidnight[1]?.id).toBe(m1.id);
    expect(beforeMidnight[2]?.id).toBe(m2.id);

    const parsedInitial = parsePromptEnvelopeXml(beforeMidnight[0]!.content);
    expect(parsedInitial).toMatchObject({
      tag: "duoflow_context",
      kind: "context",
      wrappedInSystemReminder: true,
      attrs: {
        source: "current-date",
        trust: "runtime",
        date: formatLocalDateStamp(day1).isoDate,
      },
    });

    const m3 = makeMessage(conversationId, "user", "今天继续", day2);
    const afterMidnight = injectAppendOnlyCurrentDateMessages(conversationId, [m1, m2, m3], day2);

    // Prefix from day 1 stays 100% byte-identical!
    expect(afterMidnight.slice(0, beforeMidnight.length).map((m) => m.content)).toEqual(
      beforeMidnight.map((m) => m.content),
    );
    expect(afterMidnight).toHaveLength(5);
    expect(extractCurrentDateFromMessage(afterMidnight[3]!)).toBe(
      formatLocalDateStamp(day2).isoDate,
    );
    expect(afterMidnight[3]?.content).toContain("日期已更新");
    expect(afterMidnight[4]?.id).toBe(m3.id);
  });

  it("never inserts a date rollover message between an assistant tool call and its tool result", () => {
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const day1 = new Date(2026, 4, 10, 23, 59, 0).getTime();
    const day2 = new Date(2026, 4, 11, 0, 1, 0).getTime();

    const user = makeMessage(conversationId, "user", "检查页面", day1);
    const assistant = makeMessage(conversationId, "assistant", "", day1 + 1000, {
      toolCalls: [{ id: "call-1", name: "page_snapshot", arguments: {} }],
    });
    const tool = makeMessage(conversationId, "tool", "ok", day2, {
      toolResult: {
        toolCallId: "call-1",
        name: "page_snapshot",
        result: "ok",
        outputTrust: "page",
      },
    });

    const injected = injectAppendOnlyCurrentDateMessages(
      conversationId,
      [user, assistant, tool],
      day2,
    );
    const assistantIdx = injected.findIndex((m) => m.id === assistant.id);
    const toolIdx = injected.findIndex((m) => m.id === tool.id);
    expect(toolIdx).toBe(assistantIdx + 1);
    // Rollover notice appears safely AFTER the tool result
    expect(extractCurrentDateFromMessage(injected.at(-1)!)).toBe(
      formatLocalDateStamp(day2).isoDate,
    );
  });

  it("re-anchors the date after a contextSummary boundary and rolls over live transcripts in place", () => {
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const day1 = new Date(2026, 4, 10, 10, 0, 0).getTime();
    const day2 = new Date(2026, 4, 11, 10, 0, 0).getTime();

    const oldUser = makeMessage(conversationId, "user", "昨天的问题", day1);
    const summary = makeMessage(conversationId, "system", "summary", day1 + 5000, {
      contextSummary: {
        throughMessageId: oldUser.id,
        mode: "super",
        originalMessageCount: 1,
        estimatedTokens: 10,
      },
    });
    const transcript = injectAppendOnlyCurrentDateMessages(
      conversationId,
      [oldUser, summary],
      day1 + 5000,
    );
    expect(extractCurrentDateFromMessage(transcript.at(-1)!)).toBe(
      formatLocalDateStamp(day1).isoDate,
    );

    // Mid-run rollover across midnight appends a rollover message in place
    expect(ensureTranscriptCurrentDateRollover(transcript, conversationId, day2)).toBe(true);
    expect(extractCurrentDateFromMessage(transcript.at(-1)!)).toBe(
      formatLocalDateStamp(day2).isoDate,
    );
    // Calling again on the same day is a no-op
    expect(ensureTranscriptCurrentDateRollover(transcript, conversationId, day2 + 60_000)).toBe(
      false,
    );
  });

  it("keeps backward-compatible XML parsing for legacy wa_* prompt tags", () => {
    const legacy =
      '<system-reminder>\n<wa_context source="memory" trust="persistent">\n{"ok":true}\n</wa_context>\n</system-reminder>';
    expect(parsePromptEnvelopeXml(legacy)).toMatchObject({
      tag: "wa_context",
      kind: "context",
      wrappedInSystemReminder: true,
      attrs: { source: "memory", trust: "persistent" },
      payload: '{"ok":true}',
    });
  });
});
