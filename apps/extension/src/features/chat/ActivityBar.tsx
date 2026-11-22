import { deriveConversationActivity } from "@web-assist/agent-core";
import type {
  ConversationActivityPhase,
  ConversationActivityState,
  RunStatus,
} from "@web-assist/contracts";
import type { StaticMessageKey } from "@web-assist/i18n";
import { Square } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

const activeStatuses = new Set<RunStatus>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);

const phaseLabelKey: Record<ConversationActivityPhase, StaticMessageKey> = {
  idle: "activity.phase.idle",
  queued: "activity.phase.queued",
  preparing: "activity.phase.preparing",
  requesting: "activity.phase.requesting",
  streaming: "activity.phase.streaming",
  approval: "activity.phase.approval",
  tool: "activity.phase.tool",
  waiting: "activity.phase.waiting",
  retrying: "activity.phase.retrying",
  compacting: "activity.phase.compacting",
  steering: "activity.phase.steering",
  stopping: "activity.phase.stopping",
  completed: "activity.phase.completed",
  failed: "activity.phase.failed",
};

function fallbackActivity(
  status: RunStatus,
  now: number,
  t: (key: StaticMessageKey) => string,
): ConversationActivityState | undefined {
  const mapped: Partial<
    Record<RunStatus, [Exclude<ConversationActivityState["phase"], "idle">, StaticMessageKey]>
  > = {
    running: ["streaming", "activity.fallback.streaming"],
    waiting_model: ["requesting", "activity.fallback.requesting"],
    waiting_tool: ["tool", "activity.fallback.tool"],
    waiting_document: ["waiting", "activity.fallback.waiting"],
  };
  const value = mapped[status];
  return value ? { phase: value[0], detail: t(value[1]), startedAt: now } : undefined;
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
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const selected = activity ?? fallbackActivity(status, now, t);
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
      aria-label={t("activity.label")}
      aria-live="polite"
    >
      <span className="wa-activity-dot" aria-hidden="true" />
      <span className="wa-activity-copy">
        <strong>{t(phaseLabelKey[projection.phase])}</strong>
        {projection.detail ? <span>{projection.detail}</span> : null}
      </span>
      {projection.startedAt > 0 ? (
        <time className="wa-activity-elapsed">{formatActivityElapsed(projection.elapsedMs)}</time>
      ) : null}
      {canStop ? (
        <button
          type="button"
          className="wa-activity-stop"
          aria-label={t("chat.stopCurrentTask")}
          data-tip={t("chat.stopCurrentTask")}
          disabled={stopping || projection.phase === "stopping"}
          onClick={onStop}
        >
          <Square aria-hidden="true" size={12} fill="currentColor" />
        </button>
      ) : null}
    </div>
  );
}
