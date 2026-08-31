import type { CanonicalMessage } from "@web-assist/contracts";
import {
  ArrowDown,
  Copy,
  Download,
  Eye,
  GitFork,
  Paperclip,
  Pencil,
  RotateCcw,
  Volume2,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SafeMarkdown } from "./SafeMarkdown";
import { Trace } from "./Trace";

const MESSAGE_RENDER_BATCH = 100;

const TOOL_SOURCE_LABELS = {
  page: "页面",
  web: "网络",
  server: "服务端",
  "cross-tab": "跨标签页",
  "local-file": "本地文件",
} as const;

export interface MessageListProps {
  messages: CanonicalMessage[];
  onRegenerate?: ((message: CanonicalMessage) => void) | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => void) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  onSpeak?: ((message: CanonicalMessage) => void) | undefined;
  onPreviewArtifact?: ((artifactId: string) => void) | undefined;
  onDownloadArtifact?: ((artifactId: string) => void) | undefined;
  onEmptyPrompt?: ((prompt: string) => void) | undefined;
  followRequest?: number | undefined;
  searchTarget?: { messageId: CanonicalMessage["id"]; request: number } | undefined;
}

export function MessageList({
  messages,
  onRegenerate,
  onEdit,
  onFork,
  onSpeak,
  onPreviewArtifact,
  onDownloadArtifact,
  onEmptyPrompt,
  followRequest,
  searchTarget,
}: MessageListProps) {
  const [editingId, setEditingId] = useState<string>();
  const [draft, setDraft] = useState("");
  const [isFollowing, setIsFollowing] = useState(true);
  const [highlightedMessageId, setHighlightedMessageId] = useState<CanonicalMessage["id"]>();
  const scrollBoundaryRef = useRef<HTMLDivElement>(null);
  const pendingScrollAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const latestMessage = messages.at(-1);
  const transcriptKey = `${messages[0]?.id ?? "empty"}:${latestMessage?.id ?? "empty"}:${messages.length}`;
  const [renderWindow, setRenderWindow] = useState({
    key: transcriptKey,
    count: MESSAGE_RENDER_BATCH,
  });
  const configuredVisibleCount =
    renderWindow.key === transcriptKey ? renderWindow.count : MESSAGE_RENDER_BATCH;
  const leadingSummary = messages[0]?.contextSummary ? messages[0] : undefined;
  const transcript = leadingSummary ? messages.slice(1) : messages;
  const targetIndex = searchTarget
    ? transcript.findIndex(({ id }) => id === searchTarget.messageId)
    : -1;
  const visibleCount =
    targetIndex < 0
      ? configuredVisibleCount
      : Math.max(configuredVisibleCount, transcript.length - targetIndex);
  const visibleStart = Math.max(0, transcript.length - visibleCount);
  const visibleMessages = [
    ...(leadingSummary ? [leadingSummary] : []),
    ...transcript.slice(visibleStart),
  ];

  useEffect(() => {
    if (!latestMessage || !isFollowing) return;
    const boundary = scrollBoundaryRef.current;
    if (boundary) boundary.scrollTop = boundary.scrollHeight;
  }, [isFollowing, latestMessage]);

  useEffect(() => {
    if (followRequest === undefined) return;
    setIsFollowing(true);
    const boundary = scrollBoundaryRef.current;
    if (boundary) boundary.scrollTop = boundary.scrollHeight;
  }, [followRequest]);

  useLayoutEffect(() => {
    const anchor = pendingScrollAnchor.current;
    const boundary = scrollBoundaryRef.current;
    if (!anchor || !boundary) return;
    boundary.scrollTop = anchor.top + Math.max(0, boundary.scrollHeight - anchor.height);
    pendingScrollAnchor.current = undefined;
  });

  useLayoutEffect(() => {
    if (!searchTarget || targetIndex < 0) return;
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    const target = [...boundary.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (element) => element.dataset.messageId === searchTarget.messageId,
    );
    if (!target) return;
    setIsFollowing(false);
    boundary.scrollTop = Math.max(
      0,
      target.offsetTop - Math.max(0, (boundary.clientHeight - target.offsetHeight) / 2),
    );
    setHighlightedMessageId(searchTarget.messageId);
    const timer = window.setTimeout(() => setHighlightedMessageId(undefined), 1_600);
    return () => window.clearTimeout(timer);
  }, [searchTarget, targetIndex]);

  return (
    <div
      ref={scrollBoundaryRef}
      className="wa-message-scroll"
      data-testid="message-scroll-boundary"
      aria-live="polite"
      onScroll={(event) => {
        const boundary = event.currentTarget;
        const distanceFromBottom =
          boundary.scrollHeight - boundary.scrollTop - boundary.clientHeight;
        setIsFollowing(distanceFromBottom <= 40);
      }}
    >
      {messages.length === 0 ? (
        <div className="wa-conversation-empty-state">
          <strong>从当前页面开始</strong>
          <div>
            {(
              [
                ["总结当前页", "总结当前页面"],
                ["提取要点", "提取当前页面的关键要点"],
                ["解释页面", "解释当前页面的主要内容"],
              ] as const
            ).map(([label, prompt]) => (
              <button key={label} type="button" onClick={() => onEmptyPrompt?.(prompt)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          {visibleStart > 0 ? (
            <button
              type="button"
              className="wa-history-load"
              onClick={() => {
                const boundary = scrollBoundaryRef.current;
                if (boundary) {
                  pendingScrollAnchor.current = {
                    height: boundary.scrollHeight,
                    top: boundary.scrollTop,
                  };
                }
                setRenderWindow({ key: transcriptKey, count: visibleCount + MESSAGE_RENDER_BATCH });
              }}
            >
              加载更早消息（{visibleStart}）
            </button>
          ) : null}
          <ol className="wa-message-list">
            {visibleMessages.map((message) =>
              message.kind === "notice" ? (
                <li
                  className={`wa-message-notice is-${message.noticeLevel ?? "info"}`}
                  key={message.id}
                  role={message.noticeLevel === "error" ? "alert" : "status"}
                >
                  {message.content}
                </li>
              ) : (
                <li
                  data-message-id={message.id}
                  className={`wa-message wa-message-${message.role}${
                    message.kind === "background-tab-outcome" ? " wa-message-background-task" : ""
                  }${message.id === highlightedMessageId ? " wa-search-hit" : ""}`}
                  key={message.id}
                >
                  <div className="wa-message-meta">
                    <span>
                      {message.kind === "background-tab-outcome"
                        ? "后台任务"
                        : message.contextSummary
                          ? "上下文摘要"
                          : message.role === "assistant"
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
                      <summary>
                        工具结果
                        {message.toolResult?.outputTrust === "trusted-status" ||
                        message.toolResult === undefined ? null : (
                          <span className="wa-tool-source">
                            {TOOL_SOURCE_LABELS[message.toolResult.outputTrust]}
                          </span>
                        )}
                      </summary>
                      <pre>{message.content}</pre>
                    </details>
                  ) : (
                    <SafeMarkdown
                      components={{
                        p: ({ children }) => <p className="wa-message-content">{children}</p>,
                      }}
                    >
                      {message.content}
                    </SafeMarkdown>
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
                    {message.role === "user" && message.kind !== "background-tab-outcome" ? (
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
              ),
            )}
          </ol>
          {!isFollowing ? (
            <button
              type="button"
              className="wa-scroll-to-bottom"
              aria-label="回到底部"
              title="回到底部"
              onClick={() => {
                setIsFollowing(true);
                const boundary = scrollBoundaryRef.current;
                if (boundary) boundary.scrollTop = boundary.scrollHeight;
              }}
            >
              <ArrowDown aria-hidden="true" size={16} />
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
