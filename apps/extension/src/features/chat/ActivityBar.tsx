import { conversationActivityLabels, deriveConversationActivity } from "@web-assist/agent-core";
import type { ConversationActivityState, RunStatus } from "@web-assist/contracts";
import { Square } from "lucide-react";
import { useEffect, useState } from "react";

const activeStatuses = new Set<RunStatus>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);

function fallbackActivity(status: RunStatus, now: number): ConversationActivityState | undefined {
  const mapped: Partial<
    Record<RunStatus, [Exclude<ConversationActivityState["phase"], "idle">, string]>
  > = {
    running: ["streaming", "模型正在生成回复"],
    waiting_model: ["requesting", "等待模型响应"],
    waiting_tool: ["tool", "执行工具"],
    waiting_document: ["waiting", "等待页面响应"],
  };
  const value = mapped[status];
  return value ? { phase: value[0], detail: value[1], startedAt: now } : undefined;
}

export function formatActivityElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1_000));
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

export function ActivityBar({
  activity,
  status,
  stopping = false,
  onStop,
}: {
  activity?: ConversationActivityState;
  status: RunStatus;
  stopping?: boolean;
  onStop?: (() => void) | undefined;
}) {
  const [now, setNow] = useState(() => Date.now());
  const selected = activity ?? fallbackActivity(status, now);
  const projection = deriveConversationActivity(
    { ...(selected === undefined ? {} : { activity: selected }), stopping },
    now,
  );

  useEffect(() => {
    if (!projection.active || projection.startedAt === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [projection.active, projection.startedAt]);

  // Round 3: an idle (never started) conversation shows no "准备上下文" strip, even with stale activity.
  if (!projection.active || status === "created") return null;
  const canStop = activeStatuses.has(status) && onStop !== undefined;
  return (
    <div
      className="wa-activity-bar"
      data-phase={projection.phase}
      role="status"
      aria-label="Agent 活动"
      aria-live="polite"
    >
      <span className="wa-activity-dot" aria-hidden="true" />
      <span className="wa-activity-copy">
        <strong>{conversationActivityLabels[projection.phase]}</strong>
        {projection.detail ? <span>{projection.detail}</span> : null}
      </span>
      {projection.startedAt > 0 ? (
        <time className="wa-activity-elapsed">{formatActivityElapsed(projection.elapsedMs)}</time>
      ) : null}
      {canStop ? (
        <button
          type="button"
          className="wa-activity-stop"
          aria-label="停止当前任务"
          data-tip="停止当前任务"
          disabled={stopping || projection.phase === "stopping"}
          onClick={onStop}
        >
          <Square aria-hidden="true" size={12} fill="currentColor" />
        </button>
      ) : null}
    </div>
  );
}
