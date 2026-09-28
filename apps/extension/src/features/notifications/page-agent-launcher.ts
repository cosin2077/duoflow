import { conversationActivityLabels, deriveRunConversationActivity } from "@web-assist/agent-core";
import type { AgentRun } from "@web-assist/contracts";

const activeStatuses = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);

const phasePriority = [
  "attention",
  "stopping",
  "retrying",
  "waiting",
  "working",
  "organizing",
  "steering",
  "responding",
  "preparing",
  "thinking",
] as const;

type LauncherPhase = (typeof phasePriority)[number];

const phaseLabels: Record<LauncherPhase, string> = {
  attention: conversationActivityLabels.approval,
  stopping: conversationActivityLabels.stopping,
  retrying: conversationActivityLabels.retrying,
  waiting: conversationActivityLabels.waiting,
  working: conversationActivityLabels.tool,
  organizing: conversationActivityLabels.compacting,
  steering: "自动续跑判断",
  responding: conversationActivityLabels.streaming,
  preparing: conversationActivityLabels.preparing,
  thinking: "正在思考",
};

function launcherPhase(run: AgentRun): LauncherPhase {
  const activity = deriveRunConversationActivity(run);
  switch (activity.phase) {
    case "approval":
      return "attention";
    case "stopping":
      return "stopping";
    case "retrying":
      return "retrying";
    case "waiting":
    case "requesting":
      return "waiting";
    case "tool":
      return "working";
    case "compacting":
      return "organizing";
    case "steering":
      return "steering";
    case "streaming":
      return activity.detail.includes("生成回复") ? "responding" : "thinking";
    case "preparing":
      return "preparing";
    default:
      return "thinking";
  }
}

export type PageAgentLauncherOutcome = "success" | "error" | undefined;

export interface LauncherRunTransition {
  run: AgentRun;
  previousStatus?: AgentRun["status"];
}

export function updateUnseenLauncherOutcomes(
  current: ReadonlyMap<string, Exclude<PageAgentLauncherOutcome, undefined>>,
  transitions: readonly LauncherRunTransition[],
  viewedConversationIds: ReadonlySet<string>,
): Map<string, Exclude<PageAgentLauncherOutcome, undefined>> {
  const next = new Map(current);
  for (const conversationId of viewedConversationIds) next.delete(conversationId);

  for (const { run, previousStatus } of transitions) {
    if (activeStatuses.has(run.status)) {
      next.delete(run.conversationId);
      continue;
    }
    if (!previousStatus || !activeStatuses.has(previousStatus)) continue;
    const outcome =
      run.status === "failed" || run.status === "uncertain"
        ? "error"
        : run.status === "completed"
          ? "success"
          : undefined;
    if (outcome && !viewedConversationIds.has(run.conversationId)) {
      next.set(run.conversationId, outcome);
    }
  }
  return next;
}

export function derivePageAgentLauncherState(
  runs: readonly AgentRun[],
  outcome: PageAgentLauncherOutcome = undefined,
): { phase: string; label: string; outcome: PageAgentLauncherOutcome } {
  const active = runs.filter((run) => activeStatuses.has(run.status));
  const phase = active
    .map(launcherPhase)
    .sort((left, right) => phasePriority.indexOf(left) - phasePriority.indexOf(right))[0];
  if (phase !== undefined) {
    return { phase, label: phaseLabels[phase], outcome: undefined };
  }
  return {
    phase: "idle",
    label: outcome === "error" ? "执行失败" : outcome === "success" ? "已完成" : "",
    outcome,
  };
}
