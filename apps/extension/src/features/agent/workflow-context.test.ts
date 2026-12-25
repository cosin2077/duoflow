import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  ConversationIdSchema,
  createId,
  MessageIdSchema,
  ToolCallIdSchema,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import { buildLivePriorContextSummary } from "./workflow-context";

const conversationId = ConversationIdSchema.parse(createId("conversation"));

function makeMessage(
  partial: Partial<CanonicalMessage> & Pick<CanonicalMessage, "role" | "content">,
  now = 1_700_000_000_000,
): CanonicalMessage {
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId,
    toolCallIds: [],
    createdAt: now,
    updatedAt: now,
    ...partial,
  });
}

describe("buildLivePriorContextSummary", () => {
  it("prioritizes newest turns and preserves recent tool results even when earlier turns and tools exceed budget", () => {
    const messages: CanonicalMessage[] = [];
    // Seed 10 old verbose turns + 12 tool rounds so naive slice(-14) / forward-budget drops newest turns
    for (let i = 1; i <= 10; i += 1) {
      messages.push(
        makeMessage({
          role: "user",
          content: `OLD_USER_${i}: ${"历史长文本内容".repeat(70)}`,
        }),
      );
      const callId = ToolCallIdSchema.parse(createId("tool"));
      messages.push(
        makeMessage({
          role: "assistant",
          content: `OLD_ASSISTANT_${i}: ${"历史回复内容".repeat(70)}`,
          toolCalls: [{ id: callId, name: "page_read", arguments: {}, status: "committed" }],
          toolCallIds: [callId],
        }),
      );
      messages.push(
        makeMessage({
          role: "tool",
          content: `OLD_TOOL_RESULT_${i}`,
          toolCallIds: [callId],
          toolResult: {
            toolCallId: callId,
            name: "page_read",
            result: `OLD_TOOL_RESULT_${i}`,
            outputTrust: "page",
            status: "completed",
          },
        }),
      );
    }

    const latestCallId = ToolCallIdSchema.parse(createId("tool"));
    const failedCallId = ToolCallIdSchema.parse(createId("tool"));
    messages.push(
      makeMessage({
        role: "user",
        content: "LATEST_CONSTRAINT: 订单号必须核对成 ORD-99812 且金额不能超过 500",
        artifactIds: [createId("artifact"), createId("artifact")],
      }),
    );
    messages.push(
      makeMessage({
        role: "assistant",
        content: "我先查询接口返回和页面状态。",
        toolCalls: [
          { id: latestCallId, name: "fetch_order", arguments: {}, status: "committed" },
          { id: failedCallId, name: "click_element", arguments: {}, status: "failed" },
        ],
        toolCallIds: [latestCallId, failedCallId],
      }),
    );
    messages.push(
      makeMessage({
        role: "tool",
        content: '{"orderId":"ORD-99812","amount":420,"status":"pending_approval"}',
        toolCallIds: [latestCallId],
        toolResult: {
          toolCallId: latestCallId,
          name: "fetch_order",
          result: '{"orderId":"ORD-99812","amount":420,"status":"pending_approval"}',
          outputTrust: "server",
          status: "completed",
        },
      }),
    );
    messages.push(
      makeMessage({
        role: "tool",
        content: "Element #14 is obscured by modal overlay",
        toolCallIds: [failedCallId],
        toolResult: {
          toolCallId: failedCallId,
          name: "click_element",
          result: "Element #14 is obscured by modal overlay",
          outputTrust: "page",
          status: "failed",
        },
      }),
    );
    messages.push(
      makeMessage({
        role: "assistant",
        content: "LATEST_ASSISTANT: 已查到订单数据，但点击被弹窗遮挡，建议切 Live 看画面处理。",
      }),
    );

    const summary = buildLivePriorContextSummary(messages);
    expect(summary).toBeDefined();
    expect(summary).toContain("Prior Conversation Context");
    // Newest user constraint, attachments count, newest tool results (including failed status), and latest assistant reply MUST all be kept
    expect(summary).toContain("LATEST_CONSTRAINT: 订单号必须核对成 ORD-99812");
    expect(summary).toContain("[attachments: 2]");
    expect(summary).toContain(
      '- Tool (fetch_order): {"orderId":"ORD-99812","amount":420,"status":"pending_approval"}',
    );
    expect(summary).toContain(
      "- Tool (click_element, failed): Element #14 is obscured by modal overlay",
    );
    expect(summary).toContain("LATEST_ASSISTANT: 已查到订单数据");
    // Very old turn should be dropped in favor of recency
    expect(summary).not.toContain("OLD_USER_1:");
    // Chronological order preserved among selected entries
    const rendered = summary ?? "";
    expect(rendered.indexOf("LATEST_CONSTRAINT")).toBeLessThan(rendered.indexOf("ORD-99812"));
    expect(rendered.indexOf("ORD-99812")).toBeLessThan(rendered.indexOf("LATEST_ASSISTANT"));
  });

  it("includes the latest compaction contextSummary alongside post-compaction turns", () => {
    const oldUser = makeMessage({
      role: "user",
      content: "VERY_OLD_PRE_COMPACT_USER",
    });
    const oldAssistant = makeMessage({
      role: "assistant",
      content: "VERY_OLD_PRE_COMPACT_ASSISTANT",
    });
    const compactionSummary = makeMessage({
      role: "system",
      content: "COMPACT_SUMMARY: 用户正在排查生产账单异常，已定位到项目 billing-prod-7。",
      contextSummary: {
        throughMessageId: oldAssistant.id,
        mode: "normal",
        anchorUserId: oldUser.id,
        sourceLastMessageId: oldAssistant.id,
        originalMessageCount: 2,
        estimatedTokens: 320,
      },
    });
    const postUser = makeMessage({
      role: "user",
      content: "POST_COMPACT_USER: 现在我们打开 Live 看图表细节",
    });

    const summary = buildLivePriorContextSummary([
      oldUser,
      oldAssistant,
      compactionSummary,
      postUser,
    ]);
    expect(summary).toBeDefined();
    expect(summary).toContain("### Earlier Summary");
    expect(summary).toContain("COMPACT_SUMMARY: 用户正在排查生产账单异常");
    expect(summary).toContain("### Recent Turns");
    expect(summary).toContain("POST_COMPACT_USER: 现在我们打开 Live 看图表细节");
    expect(summary).not.toContain("VERY_OLD_PRE_COMPACT_USER");
  });

  it("returns undefined for empty history", () => {
    expect(buildLivePriorContextSummary([])).toBeUndefined();
  });
});
