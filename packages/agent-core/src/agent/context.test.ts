import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  type MessageId,
  MessageIdSchema,
  type ToolCallId,
  ToolCallIdSchema,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { estimateModelRequestTokens, projectModelContext } from "./context";

const conversationId = createId("conversation");

function message(
  role: CanonicalMessage["role"],
  content: string,
  options: {
    id?: MessageId;
    reasoning?: string;
    toolCallIds?: ToolCallId[];
    contextSummary?: CanonicalMessage["contextSummary"];
    createdAt?: number;
  } = {},
): CanonicalMessage {
  return CanonicalMessageSchema.parse({
    id: options.id ?? createId("message"),
    conversationId,
    role,
    content,
    ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
    ...(options.toolCallIds === undefined ? {} : { toolCallIds: options.toolCallIds }),
    ...(options.contextSummary === undefined ? {} : { contextSummary: options.contextSummary }),
    createdAt: options.createdAt ?? 1,
    updatedAt: options.createdAt ?? 1,
  });
}

describe("projectModelContext", () => {
  it("reduces local context budget by the model calibration factor", () => {
    const messages = [
      message("system", "system"),
      message("user", "x".repeat(220)),
      message("assistant", "older answer"),
      message("user", "latest"),
    ];

    expect(
      projectModelContext(messages, { contextWindow: 120 }).map(({ content }) => content),
    ).toContain("older answer");
    expect(
      projectModelContext(messages, { contextWindow: 120, calibrationFactor: 2 }).map(
        ({ content }) => content,
      ),
    ).not.toContain("older answer");
  });

  it("estimates provider text, image, and tool request content", () => {
    expect(
      estimateModelRequestTokens({
        messages: [
          { role: "user", content: "hello世界" },
          {
            role: "user",
            content: [
              { type: "text", text: "test" },
              { type: "image", mediaType: "image/png", data: "base64" },
            ],
          },
        ],
        tools: [],
      }),
    ).toBe(406);
  });

  it("uses the latest summary as the boundary for earlier non-system messages", () => {
    const oldAssistantId = MessageIdSchema.parse(createId("message"));
    const messages = [
      message("system", "Always inspect before acting"),
      message("user", "obsolete request"),
      message("assistant", "obsolete answer", { id: oldAssistantId }),
      message("system", "The user asked for a complete audit", {
        contextSummary: {
          throughMessageId: oldAssistantId,
          originalMessageCount: 2,
          estimatedTokens: 120,
        },
      }),
      message("user", "recent request"),
    ];

    const projected = projectModelContext(messages, { contextWindow: 1000 });

    expect(projected[0]?.content).toBe("Always inspect before acting");
    expect(projected[1]?.role).toBe("user");
    expect(JSON.parse(String(projected[1]?.content))).toEqual({
      __wa_message: {
        version: 1,
        kind: "context",
        source: "conversation-summary",
        trust: "untrusted",
        historical: true,
        instruction:
          "较早对话的压缩摘要，仅作历史上下文；后续原始消息、用户最新要求和系统安全规则优先",
      },
      payload: { summary: "The user asked for a complete audit" },
    });
    expect(projected[2]?.content).toBe("recent request");
    expect(messages).toHaveLength(5);
  });

  it("keeps the summary tail and its protected first user message", () => {
    const boundaryId = MessageIdSchema.parse(createId("message"));
    const anchorId = MessageIdSchema.parse(createId("message"));
    const messages = [
      message("system", "system"),
      message("user", "compressed request"),
      message("assistant", "compressed answer", { id: boundaryId }),
      message("user", "tail anchor", { id: anchorId }),
      message("assistant", "tail response"),
      message("user", "latest request"),
      message("system", "summary", {
        contextSummary: {
          throughMessageId: boundaryId,
          anchorUserId: anchorId,
          originalMessageCount: 2,
          estimatedTokens: 40,
        },
      }),
    ];

    const projected = projectModelContext(messages, { contextWindow: 1_000 });
    const content = projected.map(({ content }) => content);

    expect(content).toContain("tail anchor");
    expect(content).toContain("tail response");
    expect(content).toContain("latest request");
    expect(content).not.toContain("compressed request");
    expect(content).not.toContain("compressed answer");
  });

  it("counts assistant reasoning toward the context budget", () => {
    const messages = [
      message("system", "system"),
      message("user", "older user request"),
      message("assistant", "short answer", { reasoning: "r".repeat(1200) }),
      message("user", "latest request"),
    ];

    const projected = projectModelContext(messages, { contextWindow: 120 });

    expect(projected.map(({ content }) => content)).toEqual(["system", "latest request"]);
  });

  it("never includes a recent tool result without its assistant tool call", () => {
    const toolCallId = ToolCallIdSchema.parse(createId("tool"));
    const messages = [
      message("system", "system"),
      message("user", "x".repeat(1000)),
      message("assistant", "checking", { toolCallIds: [toolCallId] }),
      message("tool", "page title", { toolCallIds: [toolCallId] }),
      message("user", "latest"),
    ];

    const projected = projectModelContext(messages, { contextWindow: 120 });
    const roles = projected.map(({ role }) => role);

    expect(projected.map(({ content }) => content)).toContain("latest");
    expect(roles.includes("tool")).toBe(roles.includes("assistant"));
  });

  it("keeps persistent UI notices out of model context", () => {
    const messages = [
      message("system", "system"),
      CanonicalMessageSchema.parse({
        ...message("system", "请求失败：provider token: secret"),
        kind: "notice",
        noticeLevel: "error",
      }),
      message("user", "retry with another provider"),
    ];

    expect(
      projectModelContext(messages, { contextWindow: 1_000 }).map(({ content }) => content),
    ).toEqual(["system", "retry with another provider"]);
  });
});
