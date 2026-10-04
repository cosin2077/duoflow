import type { AgentBehaviorSettings, CanonicalMessage } from "@web-assist/contracts";

export function projectHistoryForDisplay(
  messages: readonly CanonicalMessage[],
  mode: AgentBehaviorSettings["historyDisplayMode"],
): CanonicalMessage[] {
  if (mode === "full") return [...messages];
  const summaryIndex = messages.findLastIndex((message) => message.contextSummary !== undefined);
  const summary = messages[summaryIndex];
  if (summary?.contextSummary?.mode === "normal") {
    const through = messages.findIndex(
      (message) => message.id === summary.contextSummary?.throughMessageId,
    );
    if (through >= 0) {
      const tail = messages
        .slice(through + 1)
        .filter((message) => message.contextSummary === undefined);
      const anchor = messages.find(
        (message) => message.id === summary.contextSummary?.anchorUserId,
      );
      return [
        summary,
        ...(anchor && !tail.some((message) => message.id === anchor.id) ? [anchor] : []),
        ...tail,
      ];
    }
  }
  return summaryIndex < 0 ? [...messages] : messages.slice(summaryIndex);
}
