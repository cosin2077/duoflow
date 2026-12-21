import type { deriveConversationActivity } from "@duoflow/agent-core";
import { Square } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { formatConversationProgressElapsed } from "./message-list-projection";

function localizeActivityText(
  text: string | undefined,
  t: ReturnType<typeof useI18n>["t"],
  locale: string,
): string | undefined {
  if (!text) return text;
  if (text === "等待模型响应") return t("chat.activityWaitingModel");
  if (text === "模型正在思考") return t("chat.activityThinking");
  if (text === "模型正在生成回复") return t("chat.activityGenerating");
  if (text === "模型正在规划工具调用") return t("chat.activityPlanningTools");
  const isZh = locale.toLowerCase().startsWith("zh");
  const httpMatch = text.match(/\bHTTP\s*(429|5\d{2})\b/iu);
  if (httpMatch?.[1]) {
    const code = httpMatch[1];
    if (code === "429") {
      return isZh ? "服务端限流（HTTP 429），正在自动重试…" : "Rate limited (HTTP 429), retrying…";
    }
    return isZh
      ? `服务端暂时异常（HTTP ${code}），正在自动重试…`
      : `Server error (HTTP ${code}), retrying…`;
  }
  return text;
}

/**
 * Owns the 1s elapsed-time ticker in isolation so `MessageList` does not re-render every second
 * while an Agent run is active.
 */
function ConversationProgressElapsed({
  startedAt,
  runStartedAt,
  compact,
  label,
  locale,
}: {
  startedAt: number;
  runStartedAt?: number | undefined;
  compact: boolean;
  label: string;
  locale: string;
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
      {label} {formatConversationProgressElapsed(Math.max(0, now - anchor), locale)}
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
  const { t, locale } = useI18n();
  const localizedDetail = localizeActivityText(progressDetail, t, locale);
  const localizedPhaseLabel =
    activityProjection.phase === "requesting"
      ? t("activity.phase.requesting")
      : activityProjection.phase === "streaming"
        ? t("activity.phase.streaming")
        : activityProjection.phase === "tool"
          ? t("activity.phase.tool")
          : activityProjection.phase === "approval"
            ? t("activity.phase.approval")
            : activityProjection.phase === "retrying"
              ? t("activity.phase.retrying")
              : activityProjection.phase === "waiting"
                ? t("activity.phase.waiting")
                : activityProjection.label;
  const compactText =
    activityProjection.phase === "approval"
      ? t("chat.progressAwaitingApproval")
      : localizedDetail || localizedPhaseLabel;
  const visibleLabel = compact ? compactText : localizedPhaseLabel;
  return (
    <li
      className="wa-conversation-progress"
      data-phase={activityProjection.phase}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label={t("chat.progressAria")}
    >
      <span className="wa-conversation-progress-status">
        <span className="wa-conversation-progress-label">
          {/* Review: a real node so the pulse is directly sampleable via getComputedStyle. */}
          <span className="wa-conversation-progress-dot" aria-hidden="true" />
          <span className="wa-conversation-progress-text" title={visibleLabel}>
            {visibleLabel}
          </span>
        </span>
        {!compact && localizedDetail ? (
          <span className="wa-conversation-progress-detail" title={localizedDetail}>
            {localizedDetail}
          </span>
        ) : null}
      </span>
      {activityProjection.startedAt > 0 ? (
        <ConversationProgressElapsed
          startedAt={activityProjection.startedAt}
          runStartedAt={runStartedAt}
          compact={compact}
          label={compact ? t("chat.progressRunningPrefix") : progressElapsedLabel}
          locale={locale}
        />
      ) : null}
      {onStop ? (
        <button
          type="button"
          className="wa-conversation-progress-stop"
          aria-label={t("chat.progressStopTask")}
          data-tip={t("chat.progressStopTask")}
          disabled={stopping}
          onClick={onStop}
        >
          <Square aria-hidden="true" size={11} fill="currentColor" />
        </button>
      ) : null}
    </li>
  );
}
