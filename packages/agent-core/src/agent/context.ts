import type { CanonicalMessage } from "@web-assist/contracts";
import {
  type Conversation,
  type ProviderProfile,
  resolveProviderContextCompactionThreshold,
  resolveProviderContextInputLimit,
  resolveProviderContextWindow,
  resolveProviderMaxOutputTokens,
  resolveContextCalibrationFactor as resolveStoredContextCalibrationFactor,
} from "@web-assist/contracts";
import type { ModelRequest } from "../providers/types";
import { stringifyPromptEnvelope } from "./prompt-envelope";

const PAGE_STATE_TOOLS = new Set(["page_snapshot", "get_page_text", "resolve_text"]);
const STALE_PAGE_STATE_RESULT = "[历史页面状态已过期，如需最新状态请重新调用 page_snapshot]";

export interface ContextProjectionOptions {
  contextWindow: number;
  budgetRatio?: number;
  outputReserveTokens?: number;
  calibrationFactor?: number;
  fixedInputTokens?: number;
  completeHistory?: boolean;
}

export {
  resolveProviderContextCompactionThreshold,
  resolveProviderContextInputLimit,
  resolveProviderContextWindow,
  resolveProviderMaxOutputTokens,
};

/**
 * The single token estimator for every budget decision in this module. Group
 * selection and the hard input limit must agree, otherwise one can believe there is
 * budget left while the other has already crossed the limit.
 */
export function estimateTextTokens(value: string): number {
  const cjk = value.match(/[\u2e80-\u9fff\u3040-\u30ff\uac00-\ud7af\uff00-\uffef]/gu)?.length ?? 0;
  return Math.ceil((value.length - cjk) / 4 + cjk);
}

export function estimateMessageTokens(message: CanonicalMessage): number {
  const toolCalls = message.toolCalls?.length ? JSON.stringify(message.toolCalls) : "";
  const imageTokens = (message.modelArtifactIds?.length ?? 0) * 400;
  return (
    4 +
    estimateTextTokens(message.content) +
    estimateTextTokens(message.reasoning ?? "") +
    estimateTextTokens(toolCalls) +
    imageTokens +
    message.toolCallIds.length * 4
  );
}

function estimateModelContentTokens(content: ModelRequest["messages"][number]["content"]): number {
  if (typeof content === "string") return estimateTextTokens(content);
  return content.reduce(
    (total, part) => total + (part.type === "image" ? 400 : estimateTextTokens(part.text)),
    0,
  );
}

/** Estimates the provider request in the same coarse units as the upstream prompt budget. */
export function estimateModelRequestTokens(request: ModelRequest): number {
  const messages = request.messages.reduce((total, message) => {
    const toolCalls = message.toolCalls?.length ? JSON.stringify(message.toolCalls) : "";
    return (
      total +
      estimateModelContentTokens(message.content) +
      estimateTextTokens(message.reasoning ?? "") +
      estimateTextTokens(toolCalls)
    );
  }, 0);
  return messages + estimateTextTokens(JSON.stringify(request.tools));
}

export function resolveConversationContextCalibrationFactor(
  conversation: Pick<Conversation, "stats"> | undefined,
  profile: Pick<ProviderProfile, "baseUrl" | "model">,
): number {
  return resolveStoredContextCalibrationFactor(
    conversation?.stats?.contextCalibrationByModel,
    profile,
  );
}

export function resolveContextProjectionBudget(options: ContextProjectionOptions): number {
  const calibrationFactor = Number.isFinite(options.calibrationFactor)
    ? Math.max(1, Math.min(32, options.calibrationFactor ?? 1))
    : 1;
  return Math.max(
    1,
    Math.floor(
      (options.contextWindow * (options.budgetRatio ?? 0.8) - (options.outputReserveTokens ?? 0)) /
        calibrationFactor -
        Math.max(0, options.fixedInputTokens ?? 0),
    ),
  );
}

export function resolveRecentHistoryProjectionBudget(contextWindow: number): number {
  const windowSize = Math.max(1, Math.floor(contextWindow));
  return Math.min(windowSize, 40_000, Math.max(8_000, Math.floor(windowSize * 0.25)));
}

/** Keep complete assistant/tool rounds, plus the user request owning an assistant tail. */
export function findRecentHistorySplit(
  messages: readonly CanonicalMessage[],
  budget: number,
): number {
  if (messages.length < 2) return 0;
  const tail = (start: number) => {
    const result = messages.slice(start);
    if (result[0]?.role !== "assistant") return result;
    const anchor = messages.slice(0, start).findLast((message) => message.role === "user");
    return anchor ? [anchor, ...result] : result;
  };
  const estimate = (value: readonly CanonicalMessage[]) =>
    estimateModelRequestTokens({
      messages: [...value],
      tools: [],
    });
  if (estimate(messages) <= budget) return 0;
  let best = -1;
  for (let index = messages.length - 1; index >= 1; index--) {
    if (!["user", "assistant"].includes(messages[index]?.role ?? "")) continue;
    if (estimate(tail(index)) <= budget) best = index;
    else if (best !== -1) break;
  }
  if (best !== -1) return best;
  for (let index = messages.length - 1; index >= 1; index--) {
    if (["user", "assistant"].includes(messages[index]?.role ?? "")) return index;
  }
  return 0;
}

function messageGroups(messages: readonly CanonicalMessage[]): CanonicalMessage[][] {
  const groups: CanonicalMessage[][] = [];
  for (const message of messages) {
    if (message.role === "user" || groups.length === 0) groups.push([]);
    groups.at(-1)?.push(message);
  }
  return groups;
}

function selectHistoryGroups(
  messages: readonly CanonicalMessage[],
  initialTokens: number,
  budget: number,
): { messages: CanonicalMessage[]; tokens: number } {
  const groups = messageGroups(messages);
  const selected: CanonicalMessage[][] = [];
  let tokens = initialTokens;
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index] ?? [];
    const groupTokens = group.reduce((total, message) => total + estimateMessageTokens(message), 0);
    if (selected.length === 0 || tokens + groupTokens <= budget) {
      selected.unshift(group);
      tokens += groupTokens;
    }
  }
  return { messages: selected.flat(), tokens };
}

export function projectModelContext(
  messages: readonly CanonicalMessage[],
  options: ContextProjectionOptions,
): CanonicalMessage[] {
  const settledReceipts = messages.filter(
    (message) =>
      message.role === "tool" &&
      message.toolResult &&
      (message.status === "complete" || message.status === "error"),
  );
  const readable = messages.flatMap((message) => {
    if (message.role !== "assistant" || message.status === "complete") return [message];
    const linked =
      message.toolCalls?.filter((call) =>
        settledReceipts.some(
          (receipt) =>
            receipt.toolResult?.toolCallId === call.id &&
            receipt.toolResult.name === call.name &&
            receipt.toolCallIds.some((id) => message.toolCallIds.includes(id)),
        ),
      ) ?? [];
    if (!linked.length) return [message];
    // Preserve interrupted prose in the transcript, but expose only the exact
    // finalized call needed to link its independently committed receipt.
    const { reasoning: _reasoning, ...proof } = message;
    return [{ ...proof, content: "", toolCalls: linked, status: "complete" as const }];
  });
  const complete = readable.filter(
    (message) =>
      message.kind !== "notice" &&
      (message.status === "complete" ||
        (message.role === "tool" &&
          message.status === "error" &&
          message.toolResult !== undefined)),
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
  const budget = resolveContextProjectionBudget(options);
  const requiredTokens = required.reduce(
    (total, message) => total + estimateMessageTokens(message),
    0,
  );
  const summaryBoundaryId = latestSummary?.contextSummary?.sourceLastMessageId;
  const summaryBoundaryIndex = summaryBoundaryId
    ? conversation.findIndex((message) => message.id === summaryBoundaryId)
    : -1;
  const savedProjectionBudget = latestSummary?.contextSummary?.historyProjectionBudget;
  const summaryHasBoundary = latestSummary?.contextSummary !== undefined;
  const prefixBudget =
    typeof savedProjectionBudget === "number" &&
    Number.isInteger(savedProjectionBudget) &&
    savedProjectionBudget >= 0
      ? savedProjectionBudget
      : resolveRecentHistoryProjectionBudget(options.contextWindow);
  let selectedMessages: CanonicalMessage[];
  if (options.completeHistory) {
    selectedMessages = [...conversation];
  } else if (summaryHasBoundary && summaryBoundaryIndex < 0) {
    selectedMessages = [...conversation];
  } else if (summaryBoundaryIndex >= 0) {
    const stableBudget = Math.min(budget, Math.max(requiredTokens, prefixBudget));
    const stablePrefix = selectHistoryGroups(
      conversation.slice(0, summaryBoundaryIndex + 1),
      requiredTokens,
      stableBudget,
    );
    const appendedTail = selectHistoryGroups(
      conversation.slice(summaryBoundaryIndex + 1),
      stablePrefix.tokens,
      budget,
    );
    selectedMessages = [...stablePrefix.messages, ...appendedTail.messages];
  } else {
    selectedMessages = selectHistoryGroups(conversation, requiredTokens, budget).messages;
  }

  const selectedIds = new Set(selectedMessages.map(({ id }) => id));
  const stalePageStateMessageIds = new Set<string>();
  // A retained page observation is stale only when a newer request survives after a dropped round.
  let hasSelectedUserAfter = false;
  let omittedRoundAfter = false;
  for (let index = conversation.length - 1; index >= 0; index -= 1) {
    const message = conversation[index];
    if (message?.role === "user" && selectedIds.has(message.id)) {
      hasSelectedUserAfter = true;
      omittedRoundAfter = false;
      continue;
    }
    if (!message || !selectedIds.has(message.id)) {
      if (hasSelectedUserAfter) omittedRoundAfter = true;
      continue;
    }
    if (
      message?.role !== "tool" ||
      message.status !== "complete" ||
      message.toolResult?.status !== "completed" ||
      !PAGE_STATE_TOOLS.has(message.toolResult.name)
    ) {
      continue;
    }
    if (hasSelectedUserAfter && omittedRoundAfter) {
      stalePageStateMessageIds.add(message.id);
    }
  }

  return [...required, ...selectedMessages].map((message) => {
    if (
      stalePageStateMessageIds.has(message.id) &&
      message.role === "tool" &&
      message.toolResult !== undefined
    ) {
      return {
        ...message,
        content: STALE_PAGE_STATE_RESULT,
        toolResult: { ...message.toolResult, result: STALE_PAGE_STATE_RESULT },
      };
    }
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
