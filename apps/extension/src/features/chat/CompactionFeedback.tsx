import type { CanonicalMessage } from "@web-assist/contracts";
import { Check, ChevronDown, CircleX, Layers, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Toast } from "../notifications/page-toasts";
import { SafeMarkdown } from "./SafeMarkdown";

export interface CompactionFeedbackState {
  status: "pending" | "failed";
  count: number;
  mode: "normal" | "super";
  startedAt: number;
}

export function CompactionActivity({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1_000));
  return (
    <div className="wa-compaction-activity" role="status" aria-label="Agent 活动">
      <LoaderCircle size={14} className="wa-compaction-spinner" aria-hidden="true" />
      <span>正在压缩上下文…</span>
      <time>
        {String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}
      </time>
    </div>
  );
}

export function useCompactionFeedback({
  conversationId,
  count,
  onCompact,
  onToast,
  onDismissToast,
}: {
  conversationId: string;
  count: number;
  onCompact?: ((mode?: "normal" | "super") => Promise<void> | void) | undefined;
  onToast(toast: Omit<Toast, "id">): void;
  onDismissToast?(key: string): void;
}) {
  const [feedback, setFeedback] = useState<CompactionFeedbackState & { conversationId: string }>();
  const pending = useRef(false);
  const currentConversation = useRef(conversationId);
  currentConversation.current = conversationId;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const compact = useCallback(
    async (mode: "normal" | "super" = "normal") => {
      if (pending.current) return;
      if (count < 3) {
        onToast({ key: "compaction", kind: "warning", title: "当前历史无需压缩" });
        return;
      }
      if (!onCompact) {
        onToast({ key: "compaction", kind: "error", title: "当前无法压缩会话" });
        return;
      }
      onDismissToast?.("compaction");
      pending.current = true;
      const state = {
        conversationId,
        status: "pending" as const,
        count,
        mode,
        startedAt: Date.now(),
      };
      setFeedback(state);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const relevant = () => mounted.current && currentConversation.current === conversationId;
      try {
        await Promise.race([
          Promise.resolve().then(() => onCompact(mode)),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("压缩超时（300 秒）")), 300_000);
          }),
        ]);
        if (relevant()) {
          setFeedback(undefined);
        }
      } catch (cause) {
        if (relevant()) {
          setFeedback({ ...state, status: "failed" });
          const reason = cause instanceof Error ? cause.message : "压缩失败";
          onToast({
            key: "compaction",
            kind: "error",
            title: /timeout|timed out/iu.test(reason) ? "压缩超时" : reason,
          });
        }
      } finally {
        clearTimeout(timeout);
        pending.current = false;
      }
    },
    [conversationId, count, onCompact, onToast, onDismissToast],
  );
  return { feedback: feedback?.conversationId === conversationId ? feedback : undefined, compact };
}

export function CompactionFeedback({
  state,
  onRetry,
}: {
  state: CompactionFeedbackState;
  onRetry?: ((mode: "normal" | "super") => void) | undefined;
}) {
  return (
    <div className={`wa-sysline${state.status === "failed" ? " is-error" : ""}`} role="status">
      <span>
        {state.status === "pending" ? (
          <>
            <LoaderCircle size={14} className="wa-compaction-spinner" aria-hidden="true" />
            正在压缩 {state.count} 条消息…
          </>
        ) : (
          <>
            <CircleX size={14} aria-hidden="true" />
            压缩失败，继续使用原始历史 ·{" "}
            <button type="button" onClick={() => onRetry?.(state.mode)}>
              重试
            </button>
          </>
        )}
      </span>
    </div>
  );
}

function formatTokens(tokens: number): string {
  return `${(tokens / 1_000).toFixed(1)}k`;
}

export function ContextSummaryCard({ message }: { message: CanonicalMessage }) {
  const [expanded, setExpanded] = useState(false);
  // A 41-section summary is thousands of pixels tall inside a 360px side panel. Expanding it with
  // the native <details> toggle pushed its own header — the only control that collapses it again —
  // far out of view, so the card read as "expanded and stuck". The header is now a real button in
  // a fixed position above a height-capped, independently scrollable body, so collapsing is always
  // one click away no matter how long the summary is.
  const [all, setAll] = useState(false);
  const bodyId = useId();
  const boundary = message.contextSummary;
  if (!boundary) return null;
  const hasTokens = boundary.sourceTokens !== undefined && boundary.summaryTokens !== undefined;
  const points = message.content
    .split("\n")
    .filter((line) => line.trim() && !/^#{1,6}\s/u.test(line));
  const sections = message.content.match(/^#{1,6}\s/gmu)?.length ?? points.length;
  return (
    <>
      <div className={`wa-context-summary-card${expanded ? " is-expanded" : ""}`}>
        <button
          type="button"
          className="wa-summary-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={expanded ? "收起较早对话摘要" : "展开较早对话摘要"}
          onClick={() => setExpanded((open) => !open)}
        >
          <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
          <strong>较早对话摘要</strong>
          <span className="wa-summary-meta">
            {boundary.originalMessageCount} 条消息
            {hasTokens ? ` · 约 ${formatTokens(boundary.summaryTokens ?? 0)} tokens` : ""}
          </span>
          <ChevronDown className="wa-summary-chevron" size={14} aria-hidden="true" />
        </button>
        {expanded ? (
          <div className="wa-summary-body" id={bodyId}>
            <SafeMarkdown>{all ? message.content : points.slice(0, 3).join("\n\n")}</SafeMarkdown>
            {points.length > 3 ? (
              <button type="button" aria-expanded={all} onClick={() => setAll((every) => !every)}>
                {all ? "收起全部" : `展开全部 ${sections} 节`}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="wa-sysline is-success" role="status">
        <span>
          <Check size={14} aria-hidden="true" />已{boundary.mode === "super" ? "彻底" : ""}压缩{" "}
          {boundary.originalMessageCount} 条
          {hasTokens
            ? ` · 节省 ${formatTokens(Math.max(0, (boundary.sourceTokens ?? 0) - (boundary.summaryTokens ?? 0)))} tokens`
            : ""}
        </span>
      </div>
    </>
  );
}
