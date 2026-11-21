import { deriveRunConversationActivity } from "@web-assist/agent-core";
import type { AgentRun, ConversationActivityPhase } from "@web-assist/contracts";

export type OperationPointerActivity = {
  runId?: AgentRun["id"];
  surface?: "main" | "inline";
  phase: ConversationActivityPhase | "aborted";
  label: string;
  active: boolean;
  canPause: boolean;
};
export interface OperationPointerSessionSource {
  readonly documentId?: string;
  update(
    activity: OperationPointerActivity,
    actions: { pause?: () => void; hide?: () => Promise<boolean> },
  ): void;
  clear(): void;
}
const running = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);
export function operationPointerPresentation(
  run: AgentRun | undefined,
  stopping = false,
  pauseAvailable = true,
): OperationPointerActivity {
  if (!run) return { phase: "idle", label: "Agent · 待机", active: false, canPause: false };
  const base = { runId: run.id };
  if (run.status === "completed")
    return { ...base, phase: "completed", label: "Agent · 已完成", active: false, canPause: false };
  if (run.status === "failed" || run.status === "uncertain")
    return {
      ...base,
      phase: "failed",
      label: run.status === "uncertain" ? "Agent · 结果待核对" : "Agent · 执行失败",
      active: false,
      canPause: false,
    };
  if (run.status === "aborted")
    return { ...base, phase: "aborted", label: "Agent · 已停止", active: false, canPause: false };
  if (run.status === "created" && !run.activity)
    return { ...base, phase: "idle", label: "Agent · 待机", active: false, canPause: false };
  const activity = deriveRunConversationActivity(run);
  const phase = stopping ? "stopping" : activity.phase;
  const labels: Partial<Record<ConversationActivityPhase, string>> = {
    requesting: "等待模型响应",
    streaming: "模型处理中",
    steering: "Auto Steering 判断",
    stopping: "停止中",
  };
  const detail = (stopping ? "停止中" : activity.detail || labels[phase] || activity.label)
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 72);
  const description =
    ["tool", "approval"].includes(phase) && activity.detail
      ? `${phase === "tool" ? "执行工具" : "等待授权"} · ${detail}`
      : detail;
  return {
    ...base,
    phase,
    label: `Agent · ${description}`.slice(0, 120),
    active: activity.active,
    canPause:
      pauseAvailable &&
      running.has(run.status) &&
      [
        "preparing",
        "requesting",
        "streaming",
        "approval",
        "tool",
        "waiting",
        "retrying",
        "compacting",
        "steering",
      ].includes(phase),
  };
}
export function selectOperationPointerActivity(input: {
  main?: AgentRun;
  inline?: AgentRun;
  currentOwnerId?: AgentRun["id"];
  stopping?: ReadonlySet<string>;
  pauseAvailable?: boolean;
}): OperationPointerActivity {
  const candidates = [
    { run: input.inline, surface: "inline" as const },
    { run: input.main, surface: "main" as const },
  ].filter((candidate) => candidate.run !== undefined);
  const owner = candidates.find(
    (candidate) =>
      candidate.run &&
      candidate.run.id === input.currentOwnerId &&
      operationPointerPresentation(
        candidate.run,
        input.stopping?.has(candidate.run.id),
        input.pauseAvailable,
      ).active,
  );
  const selected = owner ?? candidates[0];
  return {
    ...operationPointerPresentation(
      selected?.run,
      selected?.run ? input.stopping?.has(selected.run.id) : false,
      input.pauseAvailable,
    ),
    ...(selected ? { surface: selected.surface } : {}),
  };
}
