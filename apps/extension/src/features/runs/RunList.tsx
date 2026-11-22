import { PRODUCT_NAME } from "@web-assist/brand";
import type { AgentRun, RunStatus } from "@web-assist/contracts";
import type { StaticMessageKey, TranslateFn } from "@web-assist/i18n";
import { AlertTriangle, CheckCircle2, Circle, PauseCircle, XCircle } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { displayConversationTitle } from "../chat/display-title";

const statusKeys: Record<RunStatus, StaticMessageKey> = {
  created: "runs.status.created",
  running: "runs.status.running",
  waiting_model: "runs.status.running",
  waiting_tool: "runs.status.running",
  waiting_document: "runs.status.running",
  paused: "runs.status.paused",
  uncertain: "runs.status.uncertain",
  completed: "runs.status.completed",
  failed: "runs.status.failed",
  aborted: "runs.status.aborted",
};

const fallbackLabels: Record<RunStatus, string> = {
  created: "待开始",
  running: "运行中",
  waiting_model: "运行中",
  waiting_tool: "运行中",
  waiting_document: "运行中",
  paused: "已暂停",
  uncertain: "需要确认",
  completed: "已完成",
  failed: "失败",
  aborted: "已停止",
};

function statusIcon(status: RunStatus) {
  if (status === "completed") return CheckCircle2;
  if (status === "failed" || status === "aborted") return XCircle;
  if (status === "uncertain") return AlertTriangle;
  if (status === "paused") return PauseCircle;
  return Circle;
}

function formatRelativeTime(timestamp: number, t: TranslateFn): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return t("runs.time.justNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("runs.time.minutesAgo", { count: diffMin });
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return t("runs.time.hoursAgo", { count: diffHour });
  const diffDay = Math.floor(diffHour / 24);
  return t("runs.time.daysAgo", { count: diffDay });
}

export function runStatusLabel(status: RunStatus, t?: TranslateFn): string {
  return t ? t(statusKeys[status]) : fallbackLabels[status];
}

export function RunList({
  runs,
  selectedId,
  titles,
  onSelect,
  afterFirst,
}: {
  runs: AgentRun[];
  titles?: ReadonlyMap<string, string>;
  selectedId?: string;
  onSelect(run: AgentRun): void;
  afterFirst?: ReactNode;
}) {
  const { t } = useI18n();
  if (runs.length === 0) {
    return (
      <div className="wa-surface-empty">
        <p>{t("runs.emptyTitle")}</p>
        <span>{t("runs.emptySubtitle", { product: PRODUCT_NAME })}</span>
      </div>
    );
  }
  return (
    <ol className="wa-run-list">
      {runs.map((run, index) => {
        const Icon = statusIcon(run.status);
        const url = run.target?.url ?? t("runs.unboundPage");
        const host = run.target?.url
          ? new URL(run.target.url, "https://invalid.local").hostname
          : t("runs.unboundShort");
        const title = displayConversationTitle(titles?.get(run.id) ?? t("runs.untitled"), t);
        const statusText = runStatusLabel(run.status, t);
        return (
          <Fragment key={run.id}>
            <li>
              <button
                type="button"
                className={selectedId === run.id ? "is-selected" : ""}
                aria-label={t("runs.openTaskAria", { title, url })}
                title={url}
                onClick={() => onSelect(run)}
              >
                <Icon aria-hidden="true" size={16} />
                <span className="wa-run-copy">
                  <strong>{title}</strong>
                  <small>
                    {host} · {statusText}
                    {run.updatedAt ? ` · ${formatRelativeTime(run.updatedAt, t)}` : ""}
                  </small>
                </span>
                <span className={`wa-r11-status is-${run.status}`} title={statusText}>
                  {run.status === "uncertain" ? t("runs.status.awaitingRecovery") : statusText}
                </span>
              </button>
            </li>
            {index === 0 && afterFirst ? (
              <li className="wa-r11-embedded-persistent">{afterFirst}</li>
            ) : null}
          </Fragment>
        );
      })}
    </ol>
  );
}
