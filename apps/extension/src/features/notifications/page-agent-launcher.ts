import { conversationActivityLabels, deriveRunConversationActivity } from "@web-assist/agent-core";
import type { AgentRun } from "@web-assist/contracts";
import { needsUserInput, type TabSession } from "./tab-status";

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
  "responding",
  "preparing",
  "steering",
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
  awaitingInput?: boolean;
}

export function updateUnseenLauncherOutcomes(
  current: ReadonlyMap<string, Exclude<PageAgentLauncherOutcome, undefined>>,
  transitions: readonly LauncherRunTransition[],
  viewedConversationIds: ReadonlySet<string>,
): Map<string, Exclude<PageAgentLauncherOutcome, undefined>> {
  const next = new Map(current);
  for (const conversationId of viewedConversationIds) next.delete(conversationId);

  for (const { run, previousStatus, awaitingInput } of transitions) {
    if (awaitingInput) {
      next.delete(run.conversationId);
      continue;
    }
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
  options: { sessions?: readonly TabSession[]; approvals?: number; pending?: boolean } = {},
): PageAgentLauncherState {
  const active = runs.filter((run) => activeStatuses.has(run.status));
  const approvals = Math.max(
    options.approvals ?? 0,
    active.filter((run) => run.activity?.phase === "approval").length,
  );
  const awaitingInput = options.sessions?.some(needsUserInput) ?? false;
  const phase = active
    .map(launcherPhase)
    .sort((left, right) => phasePriority.indexOf(left) - phasePriority.indexOf(right))[0];
  if (approvals || awaitingInput) {
    return {
      state: "paused",
      phase: "attention",
      label: approvals ? "等待授权" : "等待你回复",
      outcome: undefined,
      approvals,
      busy: false,
    };
  }
  if (phase !== undefined) {
    return {
      phase,
      label: phaseLabels[phase],
      outcome: undefined,
      approvals,
      state:
        phase === "attention" || phase === "stopping"
          ? "paused"
          : phase === "waiting" || phase === "retrying"
            ? "waiting"
            : "running",
      busy: phase !== "stopping",
    };
  }
  if (options.pending) {
    return {
      state: "paused",
      phase: "idle",
      label: "有任务被打断",
      outcome: undefined,
      approvals,
      busy: false,
    };
  }
  return {
    state: outcome === "success" ? "done" : outcome === "error" ? "error" : "idle",
    phase: "idle",
    label: outcome === "error" ? "执行失败" : outcome === "success" ? "已完成" : "",
    outcome,
    approvals,
    busy: false,
  };
}

export interface PageAgentLauncherState {
  state: "idle" | "running" | "waiting" | "paused" | "done" | "error";
  phase: string;
  label: string;
  outcome: PageAgentLauncherOutcome;
  approvals: number;
  busy: boolean;
}
