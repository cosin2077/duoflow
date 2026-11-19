import { PRODUCT_NAME } from "@web-assist/brand";
import type { AgentRun, RunStatus } from "@web-assist/contracts";
import { AlertTriangle, CheckCircle2, Circle, PauseCircle, XCircle } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { displayConversationTitle } from "../chat/display-title";

const labels: Record<RunStatus, string> = {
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

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

export function runStatusLabel(status: RunStatus): string {
  return labels[status];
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
  if (runs.length === 0) {
    return (
      <div className="wa-surface-empty">
        <p>暂无浏览器任务</p>
        <span>从任意网页打开 {PRODUCT_NAME} 并发送第一条指令。</span>
      </div>
    );
  }
  return (
    <ol className="wa-run-list">
      {runs.map((run, index) => {
        const Icon = statusIcon(run.status);
        const url = run.target?.url ?? "尚未绑定网页";
        const host = run.target?.url
          ? new URL(run.target.url, "https://invalid.local").hostname
          : "未绑定";
        const title = displayConversationTitle(titles?.get(run.id) ?? "未命名任务");
        return (
          <Fragment key={run.id}>
            <li>
              <button
                type="button"
                className={selectedId === run.id ? "is-selected" : ""}
                aria-label={`打开任务 ${title}（${url}）`}
                title={url}
                onClick={() => onSelect(run)}
              >
                <Icon aria-hidden="true" size={16} />
                <span className="wa-run-copy">
                  <strong>{title}</strong>
                  <small>
                    {host} · {runStatusLabel(run.status)}
                    {run.updatedAt ? ` · ${formatRelativeTime(run.updatedAt)}` : ""}
                  </small>
                </span>
                <span
                  className={`wa-r11-status is-${run.status}`}
                  title={runStatusLabel(run.status)}
                >
                  {run.status === "uncertain" ? "等待恢复" : runStatusLabel(run.status)}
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
