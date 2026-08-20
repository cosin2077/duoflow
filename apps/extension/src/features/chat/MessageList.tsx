import type { CanonicalMessage } from "@web-assist/contracts";
import { Copy, GitFork, Pencil, RotateCcw, Volume2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { Trace } from "./Trace";

export interface MessageListProps {
  messages: CanonicalMessage[];
  onRegenerate?: ((message: CanonicalMessage) => void) | undefined;
  onEdit?: ((message: CanonicalMessage) => void) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  onSpeak?: ((message: CanonicalMessage) => void) | undefined;
}

export function MessageList({ messages, onRegenerate, onEdit, onFork, onSpeak }: MessageListProps) {
  return (
    <div className="wa-message-scroll" data-testid="message-scroll-boundary" aria-live="polite">
      {messages.length === 0 ? (
        <div className="wa-empty-state">
          <span className="wa-empty-index">01</span>
          <h2>把浏览器交给一个可追踪的 Agent</h2>
          <p>它能跨页面继续工作。每次操作、授权与恢复都会留在运行记录里。</p>
        </div>
      ) : (
        <ol className="wa-message-list">
          {messages.map((message) => (
            <li className={`wa-message wa-message-${message.role}`} key={message.id}>
              <div className="wa-message-meta">
                <span>
                  {message.role === "assistant"
                    ? "Web Assist"
                    : message.role === "user"
                      ? "你"
                      : "工具"}
                </span>
                <span>{message.status === "streaming" ? "生成中" : ""}</span>
              </div>
              <ReactMarkdown
                components={{
                  p: ({ children }) => <p className="wa-message-content">{children}</p>,
                }}
              >
                {message.content}
              </ReactMarkdown>
              <Trace reasoning={message.reasoning} />
              <fieldset className="wa-message-actions" aria-label="消息操作">
                <button
                  type="button"
                  aria-label="复制这条消息"
                  title="复制"
                  onClick={() => void navigator.clipboard.writeText(message.content)}
                >
                  <Copy aria-hidden="true" size={14} />
                </button>
                {message.role === "assistant" && onSpeak ? (
                  <button
                    type="button"
                    aria-label="朗读这条消息"
                    title="朗读"
                    onClick={() => onSpeak(message)}
                  >
                    <Volume2 aria-hidden="true" size={14} />
                  </button>
                ) : null}
                {message.role === "assistant" ? (
                  <button
                    type="button"
                    aria-label="重新生成这条回复"
                    title="重新生成"
                    onClick={() => onRegenerate?.(message)}
                  >
                    <RotateCcw aria-hidden="true" size={14} />
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label="编辑这条消息"
                  title="编辑"
                  onClick={() => onEdit?.(message)}
                >
                  <Pencil aria-hidden="true" size={14} />
                </button>
                <button
                  type="button"
                  aria-label="从这条消息分叉"
                  title="分叉"
                  onClick={() => onFork?.(message)}
                >
                  <GitFork aria-hidden="true" size={14} />
                </button>
              </fieldset>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
