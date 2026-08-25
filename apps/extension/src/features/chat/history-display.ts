import type { AgentBehaviorSettings, CanonicalMessage } from "@web-assist/contracts";

export function projectHistoryForDisplay(
  messages: readonly CanonicalMessage[],
  mode: AgentBehaviorSettings["historyDisplayMode"],
): CanonicalMessage[] {
  if (mode === "full") return [...messages];
  const summaryIndex = messages.findLastIndex((message) => message.contextSummary !== undefined);
  return summaryIndex < 0 ? [...messages] : messages.slice(summaryIndex);
}
