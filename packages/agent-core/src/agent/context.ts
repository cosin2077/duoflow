import type { CanonicalMessage } from "@duoflow/contracts";
import {
  type Conversation,
  type ProviderProfile,
  resolveProviderContextCompactionThreshold,
  resolveProviderContextInputLimit,
  resolveProviderContextWindow,
  resolveProviderMaxOutputTokens,
  resolveContextCalibrationFactor as resolveStoredContextCalibrationFactor,
} from "@duoflow/contracts";
import type { ModelRequest } from "../providers/types";
import { stringifyPromptEnvelope } from "./prompt-envelope";

const PAGE_STATE_TOOLS = new Set(["page_snapshot", "get_page_text", "resolve_text"]);
const STALE_PAGE_STATE_RESULT = "[历史页面状态已过期，如需最新状态请重新调用 page_snapshot]";
// Quantized batch folding keeps older page snapshots / HTML dumps bounded without mutating the
// mid-history prefix on every single snapshot call (which would invalidate KV Prompt Cache on
// every round). Folding only triggers once at 10, then stays byte-identical until 18, 26, ...
const SNAPSHOT_FOLD_TRIGGER_COUNT = 10;
const SNAPSHOT_FOLD_KEEP_RECENT = 2;
const SNAPSHOT_FOLD_BATCH_SIZE = 8;
const SNAPSHOT_FOLD_MIN_CHARS = 400;
const HTML_FOLD_TRIGGER_COUNT = 10;
const HTML_FOLD_KEEP_RECENT = 2;
const HTML_FOLD_BATCH_SIZE = 8;
const HTML_FOLD_MIN_CHARS = 600;
const BULKY_FOLD_TRIGGER_COUNT = 10;
const BULKY_FOLD_KEEP_RECENT = 2;
const BULKY_FOLD_EPOCH_STRIDE = 8;
const PAGE_TEXT_FOLD_TOOLS = new Set(["get_page_text", "resolve_text"]);
const PAGE_TEXT_FOLD_MIN_CHARS = 1_000;
const BATCH_ACTIONS_FOLD_MIN_CHARS = 900;
const BULKY_READ_FOLD_TOOLS = new Set(["run_js", "network_log", "web_extract", "fetch_url"]);
const BULKY_READ_FOLD_MIN_CHARS = 1_200;

/**
 * Epoch-aligned folding cutoff for KV Prompt Cache stability on bulky tool outputs:
 * - Aligned with quantized snapshot/HTML folding (`trigger=10`, `keepMin=2`, `stride=8`):
 * - Below `trigger` (10): fold 0.
 * - At `trigger..trigger+stride-1` (10..17): fold `trigger - keepMin` (8) so turns 10..17 share
 *   a byte-identical prefix instead of invalidating prompt cache every few tool calls.
 * - Advances in fixed `stride` (8) batches thereafter (18..25 -> 16, 26..33 -> 24, ...).
 */
export function computeEpochFoldCutoff(
  count: number,
  trigger = BULKY_FOLD_TRIGGER_COUNT,
  keepMin = BULKY_FOLD_KEEP_RECENT,
  stride = BULKY_FOLD_EPOCH_STRIDE,
): number {
  if (count < trigger) return 0;
  const baseFold = Math.max(1, trigger - keepMin);
  return Math.min(count - keepMin, baseFold + Math.floor((count - trigger) / stride) * stride);
}

function computeQuantizedFoldCount(
  totalCount: number,
  triggerCount: number,
  keepRecent: number,
  batchSize: number,
): number {
  if (totalCount < triggerCount) return 0;
  const foldable = Math.max(0, totalCount - keepRecent);
  return Math.floor(foldable / batchSize) * batchSize;
}

function foldHistoricalPageSnapshot(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const snap =
        parsed.snapshot && typeof parsed.snapshot === "object" && !Array.isArray(parsed.snapshot)
          ? (parsed.snapshot as Record<string, unknown>)
          : parsed;
      const nodes = Array.isArray(snap.nodes) ? snap.nodes : undefined;
      const nodeCount =
        nodes !== undefined
          ? nodes.length
          : typeof snap.nodeCount === "number"
            ? snap.nodeCount
            : undefined;
      const alerts = Array.isArray(snap.alerts)
        ? snap.alerts.filter((item): item is string => typeof item === "string").slice(0, 3)
        : undefined;
      return JSON.stringify({
        folded: true,
        ...(typeof parsed.navigatedTo === "string"
          ? { navigatedTo: parsed.navigatedTo.slice(0, 300) }
          : {}),
        ...(parsed.navigatedBack === true ? { navigatedBack: true } : {}),
        ...(typeof snap.url === "string" ? { url: snap.url.slice(0, 300) } : {}),
        ...(typeof snap.title === "string" ? { title: snap.title.slice(0, 120) } : {}),
        ...(typeof snap.revision === "number" ? { revision: snap.revision } : {}),
        ...(nodeCount === undefined ? {} : { nodeCount }),
        ...(alerts && alerts.length > 0 ? { alerts } : {}),
        note: "历史页面快照节点已折叠，如需操作或获取最新编号请重新调用 page_snapshot",
      });
    }
  } catch {
    /* Non-JSON snapshot output falls back to a generic folded stub. */
  }
  return JSON.stringify({
    folded: true,
    chars: raw.length,
    note: "历史页面快照已折叠，如需最新状态请重新调用 page_snapshot",
  });
}

function foldHistoricalPageHtml(raw: string): string {
  return JSON.stringify({
    folded: true,
    chars: raw.length,
    note: "历史页面 HTML 已折叠，如需最新 DOM 请重新调用 get_page_html",
  });
}

function foldHistoricalPageText(raw: string, toolName: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const textBody =
        typeof parsed.text === "string"
          ? parsed.text
          : typeof parsed.content === "string"
            ? parsed.content
            : "";
      return JSON.stringify({
        folded: true,
        tool: toolName,
        ...(typeof parsed.url === "string" ? { url: parsed.url.slice(0, 300) } : {}),
        ...(typeof parsed.title === "string" ? { title: parsed.title.slice(0, 120) } : {}),
        chars: raw.length,
        ...(textBody ? { preview: textBody.replace(/\s+/gu, " ").trim().slice(0, 240) } : {}),
        note: `历史 ${toolName} 文本已折叠，关键事实请记录在任务状态中，如需原文请重新读取`,
      });
    }
  } catch {
    /* Fall back to plain preview stub. */
  }
  return JSON.stringify({
    folded: true,
    tool: toolName,
    chars: raw.length,
    preview: raw.replace(/\s+/gu, " ").trim().slice(0, 240),
    note: `历史 ${toolName} 输出已折叠，如需原文请重新调用`,
  });
}

function foldHistoricalBatchActions(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const delta =
        parsed.causalDelta && typeof parsed.causalDelta === "object"
          ? (parsed.causalDelta as Record<string, unknown>)
          : undefined;
      const validationErrors = Array.isArray(delta?.validationErrors)
        ? delta.validationErrors
            .filter((item): item is string => typeof item === "string")
            .slice(0, 3)
        : undefined;
      const toasts = Array.isArray(delta?.toasts)
        ? delta.toasts.filter((item): item is string => typeof item === "string").slice(0, 2)
        : undefined;
      const completedSteps =
        typeof parsed.completedSteps === "number"
          ? parsed.completedSteps
          : typeof parsed.completedCount === "number"
            ? parsed.completedCount
            : undefined;
      return JSON.stringify({
        folded: true,
        tool: "page_batch_actions",
        ...(typeof parsed.ok === "boolean" ? { ok: parsed.ok } : {}),
        ...(completedSteps !== undefined ? { completedSteps } : {}),
        ...(delta?.urlChanged ? { urlChanged: delta.urlChanged } : {}),
        ...(validationErrors && validationErrors.length > 0 ? { validationErrors } : {}),
        ...(toasts && toasts.length > 0 ? { toasts } : {}),
        chars: raw.length,
        note: "历史批量操作详细快照已折叠，已保留关键因果状态",
      });
    }
  } catch {
    /* Fall back to generic stub. */
  }
  return JSON.stringify({
    folded: true,
    tool: "page_batch_actions",
    chars: raw.length,
    note: "历史批量操作输出已折叠",
  });
}

function foldHistoricalBulkyOutput(raw: string, toolName: string): string {
  return JSON.stringify({
    folded: true,
    tool: toolName,
    chars: raw.length,
    preview: raw.replace(/\s+/gu, " ").trim().slice(0, 240),
    note: `历史 ${toolName} 长输出已折叠，关键结果请保留在工作笔记或工作区文件中`,
  });
}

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
function isCjkCodeUnit(code: number): boolean {
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function estimateTextTokens(value: string): number {
  let cjk = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (isCjkCodeUnit(value.charCodeAt(i))) cjk += 1;
  }
  return Math.ceil((value.length - cjk) / 4 + cjk);
}

export const DEFAULT_IMAGE_TOKENS_ESTIMATE = 1_200;

/**
 * Estimates image tokens from encoded base64 payload size (or falls back to a realistic
 * viewport baseline instead of the historic 400-token floor that under-counted 1280x840 frames).
 */
export function estimateImagePartTokens(dataBase64: string): number {
  const bytes = Math.floor((dataBase64.length * 3) / 4);
  if (bytes <= 0) return 400;
  if (bytes <= 24_000) return 400;
  if (bytes <= 80_000) return 1_000;
  if (bytes <= 220_000) return 1_600;
  return 2_400;
}

export function estimateMessageTokens(message: CanonicalMessage): number {
  const toolCalls = message.toolCalls?.length ? JSON.stringify(message.toolCalls) : "";
  const imageTokens = (message.modelArtifactIds?.length ?? 0) * DEFAULT_IMAGE_TOKENS_ESTIMATE;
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
    (total, part) =>
      total +
      (part.type === "image" ? estimateImagePartTokens(part.data) : estimateTextTokens(part.text)),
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
  const emptyToolsTokens = estimateTextTokens("[]");
  const costs = messages.map((message) => {
    const toolCalls = message.toolCalls?.length ? JSON.stringify(message.toolCalls) : "";
    return (
      estimateModelContentTokens(message.content) +
      estimateTextTokens(message.reasoning ?? "") +
      estimateTextTokens(toolCalls)
    );
  });
  let total = emptyToolsTokens;
  for (const cost of costs) total += cost;
  if (total <= budget) return 0;

  // Precompute nearest preceding user message index for O(1) anchor lookup.
  const precedingUserIndex = new Int32Array(messages.length);
  let lastUser = -1;
  for (let i = 0; i < messages.length; i += 1) {
    precedingUserIndex[i] = lastUser;
    if (messages[i]?.role === "user") lastUser = i;
  }

  let best = -1;
  let suffixTokens = emptyToolsTokens;
  for (let index = messages.length - 1; index >= 1; index--) {
    suffixTokens += costs[index] ?? 0;
    const role = messages[index]?.role;
    if (role !== "user" && role !== "assistant") continue;
    let candidateTokens = suffixTokens;
    if (role === "assistant") {
      const anchor = precedingUserIndex[index] ?? -1;
      if (anchor >= 0) candidateTokens += costs[anchor] ?? 0;
    }
    if (candidateTokens <= budget) {
      best = index;
    } else if (best !== -1 || suffixTokens > budget) {
      break;
    }
  }
  if (best !== -1) return best;
  for (let index = messages.length - 1; index >= 1; index--) {
    const role = messages[index]?.role;
    if (role === "user" || role === "assistant") return index;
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
  requireAtLeastOne = true,
): { messages: CanonicalMessage[]; tokens: number } {
  const groups = messageGroups(messages);
  const selected: CanonicalMessage[][] = [];
  let tokens = initialTokens;
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index] ?? [];
    const groupTokens = group.reduce((total, message) => total + estimateMessageTokens(message), 0);
    if ((requireAtLeastOne && selected.length === 0) || tokens + groupTokens <= budget) {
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
    const { reasoning: _reasoning, reasoningSignature: _reasoningSignature, ...proof } = message;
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
    const prefixCandidates = conversation.slice(0, summaryBoundaryIndex + 1);
    const tailCandidates = conversation.slice(summaryBoundaryIndex + 1);
    if (tailCandidates.length > 0) {
      // Reserve only the latest active group first so prompt-cache prefix stays stable
      // across multi-turn tails while preventing a huge current prompt or tight window
      // from overflowing the hard budget.
      const tailGroups = messageGroups(tailCandidates);
      const latestTailGroup = tailGroups.at(-1) ?? [];
      const latestTailTokens = latestTailGroup.reduce(
        (total, message) => total + estimateMessageTokens(message),
        0,
      );
      const hardBudget = resolveContextProjectionBudget({
        ...options,
        budgetRatio: 1,
      });
      const latestFitsHardBudget = requiredTokens + latestTailTokens < hardBudget;
      const maxPrefixBudget = latestFitsHardBudget
        ? Math.min(
            budget,
            Math.max(requiredTokens, hardBudget - latestTailTokens),
            requiredTokens + prefixBudget,
          )
        : Math.min(budget, requiredTokens + prefixBudget);
      const stablePrefix = selectHistoryGroups(
        prefixCandidates,
        requiredTokens,
        maxPrefixBudget,
        !latestFitsHardBudget,
      );
      const appendedTail = selectHistoryGroups(tailCandidates, stablePrefix.tokens, budget, true);
      selectedMessages = [...stablePrefix.messages, ...appendedTail.messages];
    } else {
      const stableBudget = Math.min(budget, requiredTokens + prefixBudget);
      const stablePrefix = selectHistoryGroups(
        prefixCandidates,
        requiredTokens,
        stableBudget,
        true,
      );
      selectedMessages = [...stablePrefix.messages];
    }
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

  const foldedToolResults = new Map<string, string>();
  const completedSnapshots: CanonicalMessage[] = [];
  const completedHtmlReads: CanonicalMessage[] = [];
  const completedPageTextReads: CanonicalMessage[] = [];
  const completedBatchActions: CanonicalMessage[] = [];
  const completedBulkyReads: CanonicalMessage[] = [];
  for (const message of selectedMessages) {
    if (
      message.role !== "tool" ||
      message.status !== "complete" ||
      message.toolResult?.status !== "completed" ||
      stalePageStateMessageIds.has(message.id)
    ) {
      continue;
    }
    const toolName = message.toolResult.name;
    if (toolName === "page_snapshot" || toolName === "navigate" || toolName === "go_back") {
      completedSnapshots.push(message);
    } else if (toolName === "get_page_html") {
      completedHtmlReads.push(message);
    } else if (PAGE_TEXT_FOLD_TOOLS.has(toolName)) {
      completedPageTextReads.push(message);
    } else if (toolName === "page_batch_actions") {
      completedBatchActions.push(message);
    } else if (BULKY_READ_FOLD_TOOLS.has(toolName)) {
      completedBulkyReads.push(message);
    }
  }
  const snapshotFoldCount = computeQuantizedFoldCount(
    completedSnapshots.length,
    SNAPSHOT_FOLD_TRIGGER_COUNT,
    SNAPSHOT_FOLD_KEEP_RECENT,
    SNAPSHOT_FOLD_BATCH_SIZE,
  );
  if (snapshotFoldCount > 0) {
    for (const message of completedSnapshots.slice(0, snapshotFoldCount)) {
      const raw = message.toolResult?.result ?? message.content;
      if (raw.length > SNAPSHOT_FOLD_MIN_CHARS) {
        foldedToolResults.set(message.id, foldHistoricalPageSnapshot(raw));
      }
    }
  }
  const htmlFoldCount = computeQuantizedFoldCount(
    completedHtmlReads.length,
    HTML_FOLD_TRIGGER_COUNT,
    HTML_FOLD_KEEP_RECENT,
    HTML_FOLD_BATCH_SIZE,
  );
  if (htmlFoldCount > 0) {
    for (const message of completedHtmlReads.slice(0, htmlFoldCount)) {
      const raw = message.toolResult?.result ?? message.content;
      if (raw.length > HTML_FOLD_MIN_CHARS) {
        foldedToolResults.set(message.id, foldHistoricalPageHtml(raw));
      }
    }
  }
  const foldEpochList = (
    items: readonly CanonicalMessage[],
    trigger: number,
    keepMin: number,
    minChars: number,
    folder: (raw: string, toolName: string) => string,
  ) => {
    const cutoff = computeEpochFoldCutoff(items.length, trigger, keepMin);
    for (const message of items.slice(0, cutoff)) {
      const raw = message.toolResult?.result ?? message.content;
      if (raw.length > minChars) {
        foldedToolResults.set(message.id, folder(raw, message.toolResult?.name ?? "tool"));
      }
    }
  };
  foldEpochList(
    completedPageTextReads,
    BULKY_FOLD_TRIGGER_COUNT,
    BULKY_FOLD_KEEP_RECENT,
    PAGE_TEXT_FOLD_MIN_CHARS,
    foldHistoricalPageText,
  );
  foldEpochList(
    completedBatchActions,
    BULKY_FOLD_TRIGGER_COUNT,
    BULKY_FOLD_KEEP_RECENT,
    BATCH_ACTIONS_FOLD_MIN_CHARS,
    (raw) => foldHistoricalBatchActions(raw),
  );
  foldEpochList(
    completedBulkyReads,
    BULKY_FOLD_TRIGGER_COUNT,
    BULKY_FOLD_KEEP_RECENT,
    BULKY_READ_FOLD_MIN_CHARS,
    foldHistoricalBulkyOutput,
  );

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
    const folded = foldedToolResults.get(message.id);
    if (folded !== undefined && message.role === "tool" && message.toolResult !== undefined) {
      return {
        ...message,
        content: folded,
        toolResult: { ...message.toolResult, result: folded },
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
