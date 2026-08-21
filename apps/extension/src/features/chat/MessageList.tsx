import type { CanonicalMessage } from "@web-assist/contracts";
import {
  Copy,
  Download,
  Eye,
  GitFork,
  Paperclip,
  Pencil,
  RotateCcw,
  Sparkles,
  Volume2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Trace } from "./Trace";

export interface MessageListProps {
  messages: CanonicalMessage[];
  onRegenerate?: ((message: CanonicalMessage) => void) | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => void) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  onSpeak?: ((message: CanonicalMessage) => void) | undefined;
  onPreviewArtifact?: ((artifactId: string) => void) | undefined;
  onDownloadArtifact?: ((artifactId: string) => void) | undefined;
}

export function MessageList({
  messages,
  onRegenerate,
  onEdit,
  onFork,
  onSpeak,
  onPreviewArtifact,
  onDownloadArtifact,
}: MessageListProps) {
  const [editingId, setEditingId] = useState<string>();
  const [draft, setDraft] = useState("");
  const scrollBoundaryRef = useRef<HTMLDivElement>(null);
  const latestMessage = messages.at(-1);

  useEffect(() => {
    if (!latestMessage) return;
    const boundary = scrollBoundaryRef.current;
    if (boundary) boundary.scrollTop = boundary.scrollHeight;
  }, [latestMessage]);

  return (
    <div
      ref={scrollBoundaryRef}
      className="wa-message-scroll"
      data-testid="message-scroll-boundary"
      aria-live="polite"
    >
      {messages.length === 0 ? (
        <div className="wa-empty-state">
          <span className="wa-empty-mark" aria-hidden="true">
            <Sparkles size={24} />
          </span>
          <h2>告诉我你想完成什么</h2>
          <p>我可以读取页面、查找信息，也可以按你的要求操作当前网页。</p>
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
              {editingId === message.id ? (
                <form
                  className="wa-message-editor"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const content = draft.trim();
                    if (!content) return;
                    onEdit?.(message, content);
                    setEditingId(undefined);
                  }}
                >
                  <textarea
                    aria-label="编辑消息"
                    value={draft}
                    rows={3}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <div className="wa-message-editor-actions">
                    <button type="button" onClick={() => setEditingId(undefined)}>
                      取消
                    </button>
                    <button type="submit">保存并重新生成</button>
                  </div>
                </form>
              ) : message.role === "tool" ? (
                <details className="wa-tool-result">
                  <summary>工具结果</summary>
                  <pre>{message.content}</pre>
                </details>
              ) : (
                <ReactMarkdown
                  components={{
                    p: ({ children }) => <p className="wa-message-content">{children}</p>,
                  }}
                >
                  {message.content}
                </ReactMarkdown>
              )}
              <Trace reasoning={message.reasoning} />
              {message.artifactIds.length > 0 ? (
                <ul className="wa-message-artifacts" aria-label="消息附件">
                  {message.artifactIds.map((artifactId, index) => (
                    <li key={artifactId}>
                      <Paperclip aria-hidden="true" size={13} />
                      <span>附件 {index + 1}</span>
                      <button
                        type="button"
                        aria-label={`预览附件 ${index + 1}`}
                        onClick={() => onPreviewArtifact?.(artifactId)}
                      >
                        <Eye aria-hidden="true" size={13} />
                      </button>
                      <button
                        type="button"
                        aria-label={`下载附件 ${index + 1}`}
                        onClick={() => onDownloadArtifact?.(artifactId)}
                      >
                        <Download aria-hidden="true" size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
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
                {message.role === "user" ? (
                  <button
                    type="button"
                    aria-label="编辑这条消息"
                    title="编辑"
                    onClick={() => {
                      setDraft(message.content);
                      setEditingId(message.id);
                    }}
                  >
                    <Pencil aria-hidden="true" size={14} />
                  </button>
                ) : null}
                {message.role === "assistant" ? (
                  <button
                    type="button"
                    aria-label="从这条消息分叉"
                    title="分叉"
                    onClick={() => onFork?.(message)}
                  >
                    <GitFork aria-hidden="true" size={14} />
                  </button>
                ) : null}
              </fieldset>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
