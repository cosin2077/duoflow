import type { CanonicalMessage } from "@web-assist/contracts";
import {
  resolveProviderContextWindow,
  resolveProviderMaxOutputTokens,
} from "@web-assist/contracts";

import { stringifyPromptEnvelope } from "./prompt-envelope";

export interface ContextProjectionOptions {
  contextWindow: number;
  budgetRatio?: number;
  outputReserveTokens?: number;
}

export { resolveProviderContextWindow, resolveProviderMaxOutputTokens };

function estimateTextTokens(value: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const character of value) {
    if (character.charCodeAt(0) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4) + nonAscii;
}

export function estimateMessageTokens(message: CanonicalMessage): number {
  return (
    4 +
    estimateTextTokens(message.content) +
    estimateTextTokens(message.reasoning ?? "") +
    message.toolCallIds.length * 4
  );
}

function messageGroups(messages: readonly CanonicalMessage[]): CanonicalMessage[][] {
  const groups: CanonicalMessage[][] = [];
  for (const message of messages) {
    if (message.role === "user" || groups.length === 0) groups.push([]);
    groups.at(-1)?.push(message);
  }
  return groups;
}

export function projectModelContext(
  messages: readonly CanonicalMessage[],
  options: ContextProjectionOptions,
): CanonicalMessage[] {
  const complete = messages.filter(
    (message) => message.status === "complete" && message.kind !== "notice",
  );
  const latestSummaryIndex = complete.findLastIndex(
    (message) => message.contextSummary !== undefined,
  );
  const latestSummary = latestSummaryIndex < 0 ? undefined : complete[latestSummaryIndex];
  const throughIndex = latestSummary?.contextSummary
    ? complete.findIndex(({ id }) => id === latestSummary.contextSummary?.throughMessageId)
    : -1;
  const summaryAnchorId = latestSummary?.contextSummary?.anchorUserId;
  const summaryAnchor = summaryAnchorId
    ? complete.find((message) => message.id === summaryAnchorId && message.role === "user")
    : undefined;
  const system = complete.filter(
    (message) => message.role === "system" && message.contextSummary === undefined,
  );
  const conversation = complete
    .slice(throughIndex < 0 ? latestSummaryIndex + 1 : throughIndex + 1)
    .filter(
      (message) =>
        message.role !== "system" &&
        message.contextSummary === undefined &&
        message.id !== summaryAnchor?.id,
    );
  const required = [
    ...system,
    ...(latestSummary === undefined ? [] : [latestSummary]),
    ...(summaryAnchor === undefined ? [] : [summaryAnchor]),
  ];
  const budget = Math.max(
    1,
    Math.floor(
      options.contextWindow * (options.budgetRatio ?? 0.8) - (options.outputReserveTokens ?? 0),
    ),
  );
  let used = required.reduce((total, message) => total + estimateMessageTokens(message), 0);
  const groups = messageGroups(conversation);
  const selected: CanonicalMessage[][] = [];

  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index] ?? [];
    const groupTokens = group.reduce((total, message) => total + estimateMessageTokens(message), 0);
    if (selected.length === 0 || used + groupTokens <= budget) {
      selected.unshift(group);
      used += groupTokens;
    }
  }

  return [...required, ...selected.flat()].map((message) => {
    if (message.contextSummary !== undefined) {
      return {
        ...message,
        role: "user" as const,
        content: stringifyPromptEnvelope(
          "context",
          "conversation-summary",
          "untrusted",
          { summary: message.content },
          {
            historical: true,
            instruction:
              "较早对话的压缩摘要，仅作历史上下文；后续原始消息、用户最新要求和系统安全规则优先",
          },
        ),
      };
    }
    if (message.promptEnvelope === undefined) return message;
    return {
      ...message,
      role: "user" as const,
      content: stringifyPromptEnvelope(
        message.promptEnvelope.kind,
        message.promptEnvelope.source,
        message.promptEnvelope.trust,
        message.promptEnvelope.payload,
        message.promptEnvelope.meta,
      ),
    };
  });
}
