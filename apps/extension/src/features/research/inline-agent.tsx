import {
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  type TextQuoteAnchor,
} from "@web-assist/contracts";

export function createInlineAgentSession(
  anchor: TextQuoteAnchor,
  question: string,
  now = Date.now(),
) {
  const conversationId = createId("conversation");
  const message = CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role: "user",
    content: `围绕选中文本回答问题。\n\n选中文本：${anchor.exact}\n\n问题：${question.trim()}`,
    createdAt: now,
    updatedAt: now,
  });
  const conversation = ConversationSchema.parse({
    id: conversationId,
    title: question.trim().slice(0, 200) || "Inline Agent",
    messageIds: [message.id],
    createdAt: now,
    updatedAt: now,
    revision: 1,
  });
  return { conversation, messages: [message] };
}
