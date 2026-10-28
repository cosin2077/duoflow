import type {
  AgentRun,
  ConversationActivityPhase,
  ConversationActivityState,
} from "@web-assist/contracts";

export const conversationActivityLabels: Record<ConversationActivityPhase, string> = {
  idle: "空闲",
  queued: "等待运行",
  preparing: "准备任务",
  requesting: "请求模型",
  streaming: "生成回复",
  approval: "等待授权",
  tool: "执行工具",
  waiting: "等待响应",
  retrying: "自动重试",
  compacting: "压缩上下文",
  steering: "Auto Steering",
  stopping: "停止中",
  completed: "已完成",
  failed: "执行失败",
};

export interface ConversationActivityInput {
  activity?: ConversationActivityState;
  stopping?: boolean;
  compacting?: boolean;
  streaming?: boolean;
  queuedCount?: number;
}

export interface ConversationActivityProjection {
  phase: ConversationActivityPhase;
  label: string;
  detail: string;
  startedAt: number;
  elapsedMs: number;
  active: boolean;
}

export function setConversationActivity(
  previous: ConversationActivityState | undefined,
  phaseInput: ConversationActivityPhase,
  detail = "",
  now = Date.now(),
): ConversationActivityState | undefined {
  if (phaseInput === "idle") return undefined;
  // The elapsed clock belongs to the run, not to the current phase: keeping the earliest start
  // time makes "已用" grow monotonically instead of jumping back when the phase changes.
  const startedAt =
    previous !== undefined && previous.startedAt > 0
      ? previous.startedAt
      : Number.isFinite(now)
        ? Math.max(0, now)
        : 0;
  return {
    phase: phaseInput,
    detail: String(detail),
    startedAt,
  };
}

export function deriveConversationActivity(
  input: ConversationActivityInput,
  now = Date.now(),
): ConversationActivityProjection {
  let phase: ConversationActivityPhase = "idle";
  let detail = "";
  let startedAt = 0;
  if (input.stopping) {
    phase = "stopping";
    detail = input.activity?.detail || "正在结束当前任务";
    startedAt = input.activity?.startedAt ?? 0;
  } else if (input.activity) {
    ({ phase, detail, startedAt } = input.activity);
  } else if (input.compacting) {
    phase = "compacting";
  } else if (input.streaming) {
    phase = "streaming";
  } else if ((input.queuedCount ?? 0) > 0) {
    phase = "queued";
    detail = `${input.queuedCount} 条待运行`;
  }
  return {
    phase,
    label: conversationActivityLabels[phase],
    detail,
    startedAt,
    elapsedMs: startedAt > 0 ? Math.max(0, now - startedAt) : 0,
    active: phase !== "idle",
  };
}

export function deriveRunConversationActivity(
  run: AgentRun,
  queuedCount = 0,
  now = Date.now(),
): ConversationActivityProjection {
  if (run.activity) return deriveConversationActivity({ activity: run.activity }, now);
  if (run.status === "created" && queuedCount > 0) {
    return deriveConversationActivity({ queuedCount }, now);
  }
  const fallback: Partial<Record<AgentRun["status"], [ConversationActivityPhase, string]>> = {
    running: ["streaming", "模型正在生成回复"],
    waiting_model: ["requesting", "等待模型响应"],
    waiting_tool: ["tool", "执行工具"],
    waiting_document: ["waiting", "等待页面响应"],
    paused: ["waiting", "等待用户操作"],
    uncertain: ["failed", "工具结果不确定"],
    completed: ["completed", ""],
    failed: ["failed", ""],
  };
  const mapped = fallback[run.status];
  if (!mapped) return deriveConversationActivity({}, now);
  const projection = deriveConversationActivity(
    {
      activity: {
        phase: mapped[0] as Exclude<ConversationActivityPhase, "idle">,
        detail: mapped[1],
        startedAt: run.updatedAt,
      },
    },
    now,
  );
  return ["completed", "failed", "uncertain"].includes(run.status)
    ? { ...projection, active: false }
    : projection;
}
