import type { deriveConversationActivity } from "@duoflow/agent-core";
import { Square } from "lucide-react";
import { useEffect, useState } from "react";
import { formatConversationProgressElapsed } from "./message-list-projection";

/**
 * Owns the 1s elapsed-time ticker in isolation so `MessageList` does not re-render every second
 * while an Agent run is active.
 */
function ConversationProgressElapsed({
  startedAt,
  runStartedAt,
  compact,
  label,
}: {
  startedAt: number;
  runStartedAt?: number | undefined;
  compact: boolean;
  label: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  const anchor = compact && runStartedAt !== undefined ? runStartedAt : startedAt;
  useEffect(() => {
    void anchor;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [anchor]);
  return (
    <time>
      {label} {formatConversationProgressElapsed(Math.max(0, now - anchor))}
    </time>
  );
}

export function ConversationProgressRow({
  activityProjection,
  progressDetail,
  progressElapsedLabel,
  runStartedAt,
  compact,
  stopping,
  onStop,
}: {
  activityProjection: ReturnType<typeof deriveConversationActivity>;
  progressDetail: string | undefined;
  progressElapsedLabel: string;
  runStartedAt?: number | undefined;
  compact: boolean;
  stopping?: boolean | undefined;
  onStop?: (() => void) | undefined;
}) {
  return (
    <li
      className="wa-conversation-progress"
      data-phase={activityProjection.phase}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label="Agent 活动"
    >
      <span className="wa-conversation-progress-status">
        <span className="wa-conversation-progress-label">
          {/* Review: a real node so the pulse is directly sampleable via getComputedStyle. */}
          <span className="wa-conversation-progress-dot" aria-hidden="true" />
          {compact
            ? activityProjection.phase === "approval"
              ? "等待你的确认"
              : progressDetail || activityProjection.label
            : activityProjection.label}
        </span>
        {!compact && progressDetail ? (
          <span className="wa-conversation-progress-detail">{progressDetail}</span>
        ) : null}
      </span>
      {activityProjection.startedAt > 0 ? (
        <ConversationProgressElapsed
          startedAt={activityProjection.startedAt}
          runStartedAt={runStartedAt}
          compact={compact}
          label={compact ? "· 已运行" : progressElapsedLabel}
        />
      ) : null}
      {onStop ? (
        <button
          type="button"
          className="wa-conversation-progress-stop"
          aria-label="停止当前任务"
          data-tip="停止当前任务"
          disabled={stopping}
          onClick={onStop}
        >
          <Square aria-hidden="true" size={11} fill="currentColor" />
        </button>
      ) : null}
    </li>
  );
}
