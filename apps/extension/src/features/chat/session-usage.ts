import type { AgentSessionSnapshot } from "@web-assist/contracts";
import { currentTaskCycleId } from "../agent/task-usage";
import type { ChatShellProps } from "./ChatShell";

export const DEFAULT_USAGE_LIMITS = { maxTurns: 2_000, contextWindow: 1_000_000 };

export function projectSessionUsage(
  session: AgentSessionSnapshot | undefined,
): ChatShellProps["usage"] {
  if (!session) return undefined;
  const taskCycleId = currentTaskCycleId(session.messages);
  const stats = session.conversation.stats;
  const taskUsage = stats?.taskUsage;
  const lastUsage = session.messages.findLast(
    (message) => message.role === "assistant" && message.usage !== undefined,
  )?.usage;
  return {
    ...(taskUsage && taskUsage.taskCycleId === taskCycleId ? { taskUsage } : {}),
    hasTask: taskCycleId !== undefined,
    ...(session.usageContext ? { context: session.usageContext } : {}),
    turns: stats?.turns ?? session.run.usage.turns,
    inputTokens: stats?.lastPromptTokens ?? session.run.usage.inputTokens,
    outputTokens: session.run.usage.outputTokens,
    totalTokens: stats?.totalTokens ?? session.run.usage.totalTokens,
    lastTurnMs: stats?.lastLatencyMs ?? session.run.usage.lastTurnMs,
    ...(lastUsage === undefined ? {} : { lastCacheReadTokens: lastUsage.cacheRead ?? null }),
  };
}
