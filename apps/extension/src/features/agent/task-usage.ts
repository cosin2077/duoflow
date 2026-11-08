import type { CanonicalMessage, Conversation, TaskUsage } from "@web-assist/contracts";
import type { UsageCounters } from "./usage-counters";

export function currentTaskCycleId(
  messages: readonly CanonicalMessage[],
): CanonicalMessage["taskCycleId"] {
  const users = messages.filter(
    (message) =>
      message.role === "user" &&
      message.kind !== "background-tab-outcome" &&
      message.kind !== "notice" &&
      message.promptEnvelope?.source !== "auto-steering",
  );
  const latest = users.at(-1);
  if (latest?.taskCycleId) return latest.taskCycleId;
  return (
    users.findLast((message) => message.promptEnvelope?.source !== "user-steer")?.id ?? latest?.id
  );
}
export function taskUsageFor(
  conversation: Conversation,
  messages: readonly CanonicalMessage[],
): TaskUsage | undefined {
  const id = currentTaskCycleId(messages);
  if (!id) return undefined;
  const saved = conversation.stats?.taskUsage;
  if (saved?.taskCycleId === id) return { ...saved };
  const start = messages.findIndex(
    (message) => message.role === "user" && (message.id === id || message.taskCycleId === id),
  );
  const previous = messages
    .slice(start < 0 ? 0 : start + 1)
    .some((message) => message.role === "assistant");
  return {
    taskCycleId: id,
    turns: 0,
    totalTokens: 0,
    turnsComplete: !previous,
    tokensComplete: !previous,
    hasUsage: false,
    lastLatencyMs: null,
    pending: false,
  };
}
export function beginTaskRequest(task: TaskUsage): TaskUsage {
  return {
    ...task,
    turns: task.turns + 1,
    tokensComplete: task.tokensComplete && !task.pending,
    pending: true,
  };
}
export function accumulatePendingTaskUsage(
  task: TaskUsage,
  usage: UsageCounters,
  latencyMs: number,
): TaskUsage {
  const reported = usage.totalTokens;
  return {
    ...task,
    totalTokens: task.totalTokens + (reported ?? 0),
    hasUsage: task.hasUsage || reported !== undefined,
    tokensComplete: task.tokensComplete && reported !== undefined,
    lastLatencyMs: Math.max(0, latencyMs),
  };
}
export function settleTaskRequest(
  task: TaskUsage,
  usage: UsageCounters | undefined,
  latencyMs: number,
): TaskUsage {
  const reported = usage?.totalTokens;
  return {
    ...task,
    turns: task.turns + (task.pending ? 0 : 1),
    totalTokens: task.totalTokens + (reported ?? 0),
    hasUsage: task.hasUsage || reported !== undefined,
    tokensComplete: task.tokensComplete && reported !== undefined,
    lastLatencyMs: Math.max(0, latencyMs),
    pending: false,
  };
}
