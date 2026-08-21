import {
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  type TextQuoteAnchor,
} from "@web-assist/contracts";
import { ArrowUpRight, Send, X } from "lucide-react";
import { useState } from "react";
import type { ResearchPopoverPosition } from "./floating-position";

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

export function InlineAgentCard({
  mode,
  selectedText,
  response,
  position,
  onAsk,
  onPromote,
  onClose,
}: {
  mode: "question" | "loading" | "answer";
  selectedText: string;
  response?: string;
  position: ResearchPopoverPosition;
  onAsk(question: string): void;
  onPromote(response: string): void;
  onClose(): void;
}) {
  const [question, setQuestion] = useState("");
  return (
    <section
      className={`wa-inline-agent is-${position.placement}`}
      role="dialog"
      aria-label="Inline Agent"
      style={{ left: position.x, top: position.y }}
    >
      <header>
        <strong>Inline Agent</strong>
        <button type="button" aria-label="关闭 Inline Agent" onClick={onClose}>
          <X aria-hidden="true" size={15} />
        </button>
      </header>
      <p className="wa-inline-selection" title={selectedText}>
        {selectedText}
      </p>
      {mode === "question" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const value = question.trim();
            if (value) onAsk(value);
          }}
        >
          <textarea
            aria-label="围绕选区提问"
            value={question}
            onChange={(event) => setQuestion(event.currentTarget.value)}
          />
          <button type="submit" aria-label="发送 Inline 问题" disabled={!question.trim()}>
            <Send aria-hidden="true" size={15} />
          </button>
        </form>
      ) : null}
      {mode === "loading" ? <p role="status">正在处理...</p> : null}
      {mode === "answer" && response ? (
        <>
          <p className="wa-inline-response">{response}</p>
          <button type="button" onClick={() => onPromote(response)}>
            <ArrowUpRight aria-hidden="true" size={15} />
            转到主会话
          </button>
        </>
      ) : null}
    </section>
  );
}
