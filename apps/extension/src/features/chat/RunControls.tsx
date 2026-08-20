import type { RunStatus } from "@web-assist/contracts";
import { CircleAlert, CircleCheck, Pause, Radio } from "lucide-react";

const labels: Record<RunStatus, string> = {
  created: "待开始",
  running: "运行中",
  waiting_model: "模型思考中",
  waiting_tool: "正在操作页面",
  waiting_document: "等待新页面",
  paused: "已暂停",
  uncertain: "需要确认",
  completed: "已完成",
  failed: "失败",
  aborted: "已停止",
};

export function RunControls({ status }: { status: RunStatus }) {
  const Icon =
    status === "completed"
      ? CircleCheck
      : status === "uncertain" || status === "failed"
        ? CircleAlert
        : status === "paused" || status === "aborted"
          ? Pause
          : Radio;
  return (
    <span className={`wa-run-status wa-run-status-${status}`}>
      <Icon aria-hidden="true" size={14} /> {labels[status]}
    </span>
  );
}
