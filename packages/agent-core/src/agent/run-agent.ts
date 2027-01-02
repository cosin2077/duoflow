import {
  ArtifactIdSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  MessageIdSchema,
  type ModelUsage,
  type ReasoningEffort,
  type ToolCall,
  ToolCallIdSchema,
  ToolCallSchema,
  type ToolDefinition,
  type ToolOutputTrust,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import { isContextWindowExceededError, ProviderStreamError } from "../providers/errors";
import {
  isNormalModelCompletion,
  isToolCallModelCompletion,
  type ModelMessage,
  type ModelProvider,
} from "../providers/types";
import {
  AGENT_STATUS_TODO_REMINDER_INTERVAL,
  AGENT_STATUS_TODO_STALE_USER_TURNS,
  type AgentStatusProjectionInput,
  buildAgentStatusSnapshot,
  computePageContextSignature,
  computeTodoSignature,
  createModelAgentStatusMessage,
} from "./agent-status";
import {
  estimateModelRequestTokens,
  projectModelContext,
  resolveProviderContextCompactionThreshold,
  resolveProviderContextInputLimit,
  resolveProviderContextWindow,
  resolveProviderMaxOutputTokens,
} from "./context";
import { ensureTranscriptCurrentDateRollover } from "./current-date";
import {
  BROWSER_INTERACTION_TOOLS,
  BROWSER_MUTATION_TOOLS,
  detectEnvironmentBlockSignal,
  detectPendingLoadingSignal,
  evaluatePreFinishAudit,
  extractMutationCausalIssue,
  type MutationCausalIssue,
  type PageLoadingSignal,
  type PreFinishAuditResult,
} from "./pre-finish-guard";
import type { SteeringQueue } from "./steering";
import { projectToolOutput } from "./tool-output";

// Capture the platform timer once. Some host applications virtualize the global
// timer for their own scheduling; model timeouts must remain real so a mocked
// scheduler cannot abort a request before its first microtask runs.
const modelSetTimeout = globalThis.setTimeout.bind(globalThis);
const modelClearTimeout = globalThis.clearTimeout.bind(globalThis);

/**
 * Wraps an exhausted-retry failure in a fresh error so the original instance keeps its
 * own message, class and `cause` chain for logs and error classification.
 */
function withRetryAttempts(error: unknown, retryAttempts: number): unknown {
  if (!(error instanceof Error)) return error;
  const message = `${error.message}（已重试 ${retryAttempts} 次后仍失败）`;
  const wrapped =
    error instanceof ProviderStreamError
      ? Object.assign(
          new ProviderStreamError(error.code, message, error.retryable, error.timeoutPhase, error),
          { cause: error },
        )
      : new Error(message, { cause: error });
  wrapped.name = error.name;
  Object.assign(wrapped, { retryAttempts });
  for (const key of [
    "code",
    "retryable",
    "status",
    "providerCode",
    "timeoutPhase",
    "failureKind",
    "retryAfterMs",
  ]) {
    const value = (error as unknown as Record<string, unknown>)[key];
    if (value !== undefined) Object.assign(wrapped, { [key]: value });
  }
  return wrapped;
}

export interface AgentToolResult {
  awaitingUser?: boolean;
  ok: boolean;
  /**
   * Dispatcher-declared trust of the produced observation. The effective trust is
   * always the more untrusted of this and the tool's static outputTrust, so a tool
   * cannot launder page or file text into the prompt by declaring trusted-status.
   */
  observationTrust?: ToolOutputTrust;
  durationMs?: number;
  observation?: string;
  error?: { code: string; message: string };
  artifactIds?: string[];
  modelArtifactIds?: string[];
}

export interface AgentToolDispatcher {
  dispatch(call: ToolCall): Promise<AgentToolResult>;
  canDispatchBatch?(calls: readonly ToolCall[]): Promise<boolean>;
  dispatchBatch?(calls: readonly ToolCall[]): Promise<AgentToolResult[]>;
}

export type AgentCheckpoint =
  | { type: "model-request"; estimatedPromptTokens: number; contextWindow: number }
  | { type: "steering"; message: CanonicalMessage }
  | { type: "assistant-stream"; message: CanonicalMessage }
  | {
      type: "assistant";
      message: CanonicalMessage;
      usage?: Usage;
      estimatedPromptTokens: number;
      durationMs: number;
    }
  | { type: "empty-response"; usage?: Usage; estimatedPromptTokens: number; durationMs: number }
  | { type: "notice"; message: CanonicalMessage }
  | { type: "tool-planned"; call: ToolCall }
  | {
      type: "tool-result";
      call: ToolCall;
      message: CanonicalMessage;
      result: AgentToolResult;
      durationMs?: number;
    };

interface Usage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
}

export interface ContextOverflowRecoveryContext {
  fixedInputTokens: number;
}

export interface ContextOverflowRecovery {
  calibrationFactor: number;
  messages: CanonicalMessage[];
}

export interface RunAgentOptions {
  runId: string;
  sessionId?: string;
  messages: CanonicalMessage[];
  tools: ToolDefinition[];
  /**
   * Full executable tool catalog (direct + deferred tools). When provided, `tools` is
   * sent to the model provider while `allTools` is used to look up frozen definitions
   * and policy metadata for resolved deferred tool calls (e.g. via `call_tool`).
   */
  allTools?: ToolDefinition[];
  provider: ModelProvider;
  reasoningEffort?: ReasoningEffort;
  dispatcher: AgentToolDispatcher;
  prepareMessages?(
    messages: CanonicalMessage[],
    context: {
      signal: AbortSignal;
      sessionId: string;
      currentMessageId?: CanonicalMessage["id"];
    },
  ): Promise<ModelMessage[]>;
  getAgentStatus?(context: {
    iteration: number;
    toolCalls: number;
  }): Promise<AgentStatusProjectionInput | undefined>;
  getContextCalibrationFactor?(): number;
  recoverModelInput?(
    error: unknown,
    messages: CanonicalMessage[],
    context: {
      signal: AbortSignal;
      sessionId: string;
      currentMessageId?: CanonicalMessage["id"];
    },
  ): Promise<CanonicalMessage[] | undefined>;
  onContextOverflow?(
    estimatedPromptTokens: number,
    error: unknown,
    context: ContextOverflowRecoveryContext,
  ): number | ContextOverflowRecovery | Promise<number | ContextOverflowRecovery>;
  checkpoint(checkpoint: AgentCheckpoint): Promise<void>;
  resolveToolCall?(call: {
    name: string;
    arguments: Record<string, unknown>;
  }): Promise<{ name: string; arguments: Record<string, unknown> }>;
  afterToolRound?(context: { signal: AbortSignal }): Promise<
    | CanonicalMessage[]
    | {
        messages?: CanonicalMessage[];
        tools?: ToolDefinition[];
        allTools?: ToolDefinition[];
        transientMessages?: CanonicalMessage[];
      }
    | undefined
  >;
  verifyAuthority?(): Promise<boolean>;
  steering?: SteeringQueue;
  signal?: AbortSignal;
  maxTurns?: number;
  /** Optional wall-clock budget in ms; reserves the final ~12% (min 45s) for a delivery-only turn. */
  timeBudgetMs?: number;
  /** Enables the bounded (max 1x) pre-finish constraint/causal verification gate for multi-step browser runs (default true). */
  preFinishGuard?: boolean;
  maxOutputLimitRecoveries?: number;
  hasQueuedInstructions?(): boolean | Promise<boolean>;
  maxToolCalls?: number;
  parallelToolNames?: ReadonlySet<string>;
  maxParallelTools?: number;
  transientMessages?: CanonicalMessage[];
  /**
   * Retries are only attempted before the model has produced visible progress.
   * Replaying a partially streamed turn could duplicate text or tool side effects,
   * so a progressed attempt always fails through to the caller.
   */
  retry?: ModelRetryOptions;
  /** Persist provider usage observed before a stream failed or was interrupted. */
  onInterruptedUsage?(
    usage: Usage,
    durationMs: number,
    estimatedPromptTokens: number,
  ): Promise<void> | void;
}

export interface ModelRetryOptions {
  /** Number of additional attempts for retryable provider failures. */
  maxRetries?: number;
  /** Maximum time spent retrying one model turn. */
  retryBudgetMs?: number;
  /** Time allowed before the provider returns its first valid stream event. */
  responseStartTimeoutMs?: number;
  /** Number of retries permitted while waiting for the first valid stream event. */
  responseStartTimeoutRetries?: number;
  /** Time allowed before the first text/reasoning/tool progress. */
  firstOutputTimeoutMs?: number;
  /** Time allowed between progress events after output has started. */
  streamIdleTimeoutMs?: number;
  /** Number of retries permitted for a pre-output timeout. */
  preOutputTimeoutRetries?: number;
  /**
   * Additional attempts allowed when the request never reached the provider (DNS or
   * connection failure). A wrong API base fails identically every time, so this stays
   * far below `maxRetries` instead of burning the whole backoff schedule.
   */
  transportFailureRetries?: number;
  /**
   * Additional attempts allowed for transient network transport failures after at least
   * one model turn has already succeeded in this run (proving the API endpoint is valid).
   * DNS failures still stay capped at `transportFailureRetries`.
   */
  establishedTransportFailureRetries?: number;
  /** Fixed delay, or a function returning a delay, before the next attempt. */
  retryDelayMs?: number | ((attempt: number, error: unknown) => number);
  onRetry?: (
    error: unknown,
    delayMs: number,
    attempt: number,
    maxRetries: number,
  ) => void | Promise<void>;
}

export interface RunAgentResult {
  status: "completed" | "empty-response" | "incomplete-response" | "turn-limit" | "tool-limit";
  messages: CanonicalMessage[];
  turns: number;
  toolCalls: number;
  incompleteReason?: string;
  independentWait?: boolean;
  awaitingUser?: boolean;
}

interface CollectedRound {
  content: string;
  reasoning: string;
  reasoningSignature?: string;
  calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  usage?: Usage;
  finishReason: string;
  finishMessage?: string;
  toolCallsPresent: boolean;
  durationMs: number;
}

function completionKind(reason: string): "completed" | "tool_calls" | "incomplete" {
  if (isNormalModelCompletion(reason)) return "completed";
  if (isToolCallModelCompletion(reason)) return "tool_calls";
  return "incomplete";
}

function normalizeModelUsage(usage: Usage | undefined): ModelUsage | undefined {
  if (usage === undefined) return undefined;
  const cacheRead =
    usage.cacheReadTokens !== null &&
    usage.cacheReadTokens !== undefined &&
    usage.inputTokens !== null &&
    usage.cacheReadTokens <= usage.inputTokens
      ? usage.cacheReadTokens
      : null;
  return {
    inputTotal: usage.inputTokens,
    inputUncached:
      cacheRead === null || usage.inputTokens === null ? null : usage.inputTokens - cacheRead,
    cacheRead,
    cacheWrite: usage.cacheWriteTokens ?? null,
    outputTotal: usage.outputTokens,
    reasoning: usage.reasoningTokens ?? null,
    source: "provider",
  };
}

function incompleteNotice(
  conversationId: CanonicalMessage["conversationId"],
  reason: string,
): CanonicalMessage {
  const messages: Record<string, string> = {
    truncated: "模型输出达到长度上限，已保留部分答复；工具调用未执行。",
    filtered: "模型输出受到内容策略限制，已保留部分答复；工具调用未执行。",
    reasoning_only: "模型只返回了思考内容，未产生最终答复。",
    invalid_tool_batch: "模型返回了不完整或与结束原因冲突的工具调用；工具未执行。",
    malformed_function_call: "模型生成的工具调用格式异常，自动重试后仍未恢复；请重试或切换模型。",
    unknown_finish: "模型没有提供可确认的正常结束原因，已保留部分答复；工具调用未执行。",
    empty_response: "模型未返回正文或可执行工具调用。请重试或检查当前模型配置。",
    no_progress: "相同工具调用持续失败，本次运行已停止。请检查目标状态后再继续。",
    reload_loop:
      "检测到多次重复加载同一页面但未推进任务，本次运行已自动停止。请检查页面是否受阻或调整操作路径。",
    noop_loop:
      "检测到连续多轮重复空转（相同工具调用与页面状态无变化），已自动中止。请调整操作策略后再继续。",
  };
  const now = Date.now();
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId,
    role: "system",
    kind: "notice",
    noticeLevel: "warn",
    content: messages[reason] ?? "模型本轮未完整结束，已保留部分答复；工具调用未执行。",
    createdAt: now,
    updatedAt: now,
  });
}

export function projectToolMessages(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  // Any assistant call without a matching tool result — or any tool result whose parent assistant
  // call was stripped (e.g. on an incomplete/aborted turn) — is unserializable on strict
  // OpenAI-compatible servers. Keep both sides strictly paired.
  const answeredCallIds = new Set(
    messages.flatMap((message) =>
      message.role === "tool" && message.toolResult ? [message.toolResult.toolCallId] : [],
    ),
  );
  const survivingCallIds = new Set<string>();
  const normalized = messages.flatMap((message) => {
    if (message.role === "assistant" && message.incompleteReason) {
      const { unexecutedToolCalls: _unexecuted, toolCalls: _toolCalls, ...safe } = message;
      return [{ ...safe, toolCallIds: [] }];
    }
    if (message.role === "assistant" && message.toolCalls?.length) {
      const answered = message.toolCalls.filter((call) => answeredCallIds.has(call.id));
      for (const call of answered) survivingCallIds.add(call.id);
      if (answered.length !== message.toolCalls.length) {
        const { toolCalls: _toolCalls, ...rest } = message;
        if (answered.length > 0) {
          return [{ ...rest, toolCalls: answered, toolCallIds: [] }];
        }
        if (!rest.content.trim() && !rest.reasoning?.trim()) {
          return [];
        }
        return [{ ...rest, toolCallIds: [] }];
      }
      return [message];
    }
    return [message];
  });
  const toolQueuesByCallId = new Map<string, Array<{ message: CanonicalMessage; order: number }>>();
  const paired = normalized.flatMap((message, order) => {
    const result = message.toolResult;
    if (message.role !== "tool" || result === undefined) return [message];
    if (!survivingCallIds.has(result.toolCallId)) return [];
    const projected = projectToolOutput({
      tool: result.name,
      trust: result.outputTrust,
      observation: result.result,
      ...(result.observationTrust === undefined ? {} : { observedTrust: result.observationTrust }),
    });
    const projectedMessage: CanonicalMessage = {
      ...message,
      content: projected,
      toolResult: { ...result, result: projected },
    };
    const queue = toolQueuesByCallId.get(result.toolCallId);
    if (queue) {
      queue.push({ message: projectedMessage, order });
    } else {
      toolQueuesByCallId.set(result.toolCallId, [{ message: projectedMessage, order }]);
    }
    return [projectedMessage];
  });

  // Enforce the wire-protocol adjacency invariant: every assistant message with `toolCalls`
  // must be immediately followed by all matching `role: "tool"` messages (preserving their
  // original relative order). Any non-tool messages that landed in between (e.g. async
  // background-tab notifications or mid-tool user steers) are naturally deferred to right
  // after the completed tool-result batch.
  const ordered: CanonicalMessage[] = [];
  for (const message of paired) {
    if (message.role === "tool" && message.toolResult !== undefined) {
      continue;
    }
    ordered.push(message);
    if (message.role === "assistant" && message.toolCalls?.length) {
      const matchingTools: Array<{ message: CanonicalMessage; order: number }> = [];
      for (const call of message.toolCalls) {
        const nextTool = toolQueuesByCallId.get(call.id)?.shift();
        if (nextTool) matchingTools.push(nextTool);
      }
      matchingTools.sort((left, right) => left.order - right.order);
      for (const entry of matchingTools) {
        ordered.push(entry.message);
      }
    }
  }
  return ordered;
}

function createMessage(
  conversationId: CanonicalMessage["conversationId"],
  role: CanonicalMessage["role"],
  content: string,
  toolCallIds: CanonicalMessage["toolCallIds"] = [],
  reasoning?: string,
  artifactIds: CanonicalMessage["artifactIds"] = [],
  toolCalls?: CanonicalMessage["toolCalls"],
  toolResult?: CanonicalMessage["toolResult"],
  modelArtifactIds: CanonicalMessage["modelArtifactIds"] = [],
  identity?: {
    id: CanonicalMessage["id"];
    createdAt: number;
    status: CanonicalMessage["status"];
  },
  reasoningSignature?: string,
): CanonicalMessage {
  const now = Date.now();
  return CanonicalMessageSchema.parse({
    id: identity?.id ?? MessageIdSchema.parse(createId("message")),
    conversationId,
    role,
    ...(role === "assistant" ? { collapsed: false } : {}),
    content,
    toolCallIds,
    artifactIds,
    modelArtifactIds,
    ...(reasoning ? { reasoning } : {}),
    ...(reasoning && reasoningSignature ? { reasoningSignature } : {}),
    ...(toolCalls ? { toolCalls } : {}),
    ...(toolResult ? { toolResult } : {}),
    status: identity?.status ?? "complete",
    createdAt: identity?.createdAt ?? now,
    updatedAt: now,
  });
}

async function collectRound(
  provider: ModelProvider,
  request: Parameters<ModelProvider["stream"]>[0],
  signal: AbortSignal,
  onProgress?: (progress: Pick<CollectedRound, "content" | "reasoning" | "calls">) => Promise<void>,
  onResponseStarted?: () => void,
  onGenerationProgress?: (kind?: "text" | "reasoning" | "tool") => void,
  onUsageObserved?: (usage: Usage) => void,
): Promise<CollectedRound> {
  const startedAt = Date.now();
  let content = "";
  let reasoning = "";
  let reasoningSignature = "";
  let usage: Usage | undefined;
  let finishReason: string | undefined;
  let finishMessage: string | undefined;
  let toolCallsPresent = false;
  const calls: CollectedRound["calls"] = [];
  for await (const event of provider.stream(request, signal, undefined, onResponseStarted)) {
    let changed = false;
    let progressKind: "text" | "reasoning" | "tool" | undefined;
    switch (event.type) {
      case "text":
        content += event.delta;
        changed = event.delta.length > 0;
        if (changed) progressKind = "text";
        break;
      case "reasoning":
        reasoning += event.delta;
        changed = event.delta.length > 0;
        if (changed) progressKind = "reasoning";
        break;
      case "reasoning-signature":
        reasoningSignature += event.delta;
        break;
      case "tool-call-progress":
        toolCallsPresent = true;
        onGenerationProgress?.("tool");
        break;
      case "tool-call":
        if (calls.length >= 128) {
          throw new Error("The model returned too many tool calls in one turn");
        }
        calls.push(event);
        changed = true;
        progressKind = "tool";
        break;
      case "usage":
        if (!signal.aborted) {
          usage = event;
          onUsageObserved?.(event);
        }
        break;
      case "finish":
        finishReason = event.reason;
        if (event.message) finishMessage = event.message;
        toolCallsPresent ||= event.toolCallsPresent === true;
        break;
    }
    if (changed) {
      if (content.length > 0 || reasoning.length > 0 || calls.length > 0) {
        onGenerationProgress?.(progressKind);
      }
      await onProgress?.({ content, reasoning, calls: [...calls] });
    }
  }
  if (!finishReason) throw new Error("The model stream ended without a finish event");
  return {
    content,
    reasoning,
    ...(reasoningSignature ? { reasoningSignature } : {}),
    calls,
    ...(usage ? { usage } : {}),
    finishReason,
    ...(finishMessage ? { finishMessage } : {}),
    toolCallsPresent: toolCallsPresent || calls.length > 0,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

const DEFAULT_MODEL_RETRY: Required<
  Pick<
    ModelRetryOptions,
    | "maxRetries"
    | "retryBudgetMs"
    | "responseStartTimeoutMs"
    | "responseStartTimeoutRetries"
    | "firstOutputTimeoutMs"
    | "streamIdleTimeoutMs"
    | "preOutputTimeoutRetries"
    | "transportFailureRetries"
  >
> = {
  maxRetries: 1,
  retryBudgetMs: 10 * 60 * 1000,
  responseStartTimeoutMs: 180_000,
  responseStartTimeoutRetries: 2,
  firstOutputTimeoutMs: 180_000,
  streamIdleTimeoutMs: 180_000,
  preOutputTimeoutRetries: 1,
  transportFailureRetries: 1,
};

function transportFailureKind(error: unknown): "network" | "dns" | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const kind = (error as { failureKind?: unknown }).failureKind;
  return kind === "network" || kind === "dns" ? kind : undefined;
}

function retryableProviderFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "retryable" in error &&
    (error as { retryable?: unknown }).retryable === true
  );
}

function isMalformedProviderJsonError(error: unknown): boolean {
  if (!retryableProviderFailure(error)) return false;
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : "";
  const providerCode =
    typeof error === "object" && error !== null && "providerCode" in error
      ? String((error as { providerCode?: unknown }).providerCode ?? "")
      : "";
  return providerCode === "malformed_function_call" || /malformed JSON/iu.test(message);
}

export function computeModelRetryDelayMs(attempt: number, error: unknown): number {
  const record =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const message = typeof record.message === "string" ? record.message : "";
  const status = Number(record.status) || Number(/\bHTTP\s+(\d{3})\b/iu.exec(message)?.[1] ?? 0);
  const retryAfterMs = Number(record.retryAfterMs);
  if ((status === 429 || status === 503) && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    return Math.round(retryAfterMs + Math.random() * 1_000);
  }
  const baseDelays = [1_000, 5_000, 30_000, 60_000, 120_000, 180_000];
  const safeAttempt = Math.max(0, Math.min(Math.floor(attempt), baseDelays.length - 1));
  const baseDelay = baseDelays[safeAttempt] ?? baseDelays[0] ?? 1_000;
  const maxJitter = safeAttempt < 2 ? 1_000 : 10_000;
  return Math.round(baseDelay + Math.random() * maxJitter);
}

function abortableDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) modelClearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("The model retry was aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) return onAbort();
    timer = modelSetTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
  });
}

async function collectRoundWithRetry(
  provider: ModelProvider,
  request: Parameters<ModelProvider["stream"]>[0],
  signal: AbortSignal,
  options: ModelRetryOptions | undefined,
  onProgress?: (progress: Pick<CollectedRound, "content" | "reasoning" | "calls">) => Promise<void>,
  onGenerationProgress?: () => void,
  onInterruptedUsage?: (usage: Usage, durationMs: number) => Promise<void> | void,
  hasEstablishedConnection = false,
): Promise<CollectedRound> {
  const retry = { ...DEFAULT_MODEL_RETRY, ...(options ?? {}) };
  const maxRetries = Math.max(0, Math.floor(Number(retry.maxRetries) || 0));
  const retryBudgetMs = Math.max(0, Number(retry.retryBudgetMs) || 0);
  const responseStartTimeoutMs = Math.max(1, Number(retry.responseStartTimeoutMs) || 1);
  const responseStartTimeoutRetries = Math.max(
    0,
    Math.floor(Number(retry.responseStartTimeoutRetries) || 0),
  );
  const firstOutputTimeoutMs = Math.max(1, Number(retry.firstOutputTimeoutMs) || 1);
  const streamIdleTimeoutMs = Math.max(1, Number(retry.streamIdleTimeoutMs) || 1);
  const preOutputTimeoutRetries = Math.max(
    0,
    Math.floor(Number(retry.preOutputTimeoutRetries) || 0),
  );
  const transportFailureRetries = Math.max(
    0,
    Math.floor(Number(retry.transportFailureRetries) || 0),
  );
  const establishedTransportFailureRetries = Math.max(
    transportFailureRetries,
    Math.floor(Number(retry.establishedTransportFailureRetries ?? Math.min(maxRetries, 3)) || 0),
  );
  const startedAt = Date.now();
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const attemptStartedAt = Date.now();
    signal.throwIfAborted();
    const remainingBeforeAttempt = retryBudgetMs - Math.max(0, Date.now() - startedAt);
    if (attempt > 0 && remainingBeforeAttempt <= 0) throw lastError;
    const responseStartBudgetCapped =
      retryBudgetMs > 0 && remainingBeforeAttempt <= responseStartTimeoutMs;
    const attemptResponseStartTimeoutMs =
      retryBudgetMs > 0
        ? Math.max(1, Math.min(responseStartTimeoutMs, remainingBeforeAttempt))
        : responseStartTimeoutMs;
    const attemptController = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let progressed = false;
    let visibleTextProgressed = false;
    let outputOrToolProgressed = false;
    let responseStarted = false;
    let timeoutError: ProviderStreamError | undefined;
    let lastUsage: Usage | undefined;
    let rejectRace: ((error: unknown) => void) | undefined;
    const clearTimer = () => {
      if (timer !== undefined) modelClearTimeout(timer);
      timer = undefined;
    };
    const abortAttempt = () => {
      clearTimer();
      const reason =
        signal.reason ?? new ProviderStreamError("ABORTED", "The model request was aborted");
      attemptController.abort(reason);
      rejectRace?.(reason);
    };
    signal.addEventListener("abort", abortAttempt, { once: true });
    const scheduleTimeout = (
      timeoutMs: number,
      phase: "response_start" | "pre_output" | "stream_idle",
    ) => {
      clearTimer();
      timer = modelSetTimeout(() => {
        timeoutError = new ProviderStreamError(
          "PROVIDER_ERROR",
          phase === "response_start"
            ? `The provider returned no valid stream event within ${Math.round(timeoutMs / 1000)} seconds`
            : phase === "pre_output"
              ? `The model produced no output within ${Math.round(timeoutMs / 1000)} seconds`
              : `The model stream made no progress for ${Math.round(timeoutMs / 1000)} seconds`,
          true,
          phase,
        );
        attemptController.abort(timeoutError);
        rejectRace?.(timeoutError);
      }, timeoutMs);
    };
    const onResponseStarted = () => {
      if (responseStarted) return;
      responseStarted = true;
      scheduleTimeout(firstOutputTimeoutMs, "pre_output");
    };
    scheduleTimeout(attemptResponseStartTimeoutMs, "response_start");

    const roundPromise = collectRound(
      provider,
      request,
      attemptController.signal,
      onProgress,
      onResponseStarted,
      (kind) => {
        progressed = true;
        if (kind === "text") visibleTextProgressed = true;
        if (kind === "text" || kind === "tool") outputOrToolProgressed = true;
        onGenerationProgress?.();
        scheduleTimeout(streamIdleTimeoutMs, "stream_idle");
      },
      (usage) => {
        if (!attemptController.signal.aborted) lastUsage = usage;
      },
    );
    // A provider may not honour AbortSignal. Attach a rejection handler so a
    // timed-out iterator cannot become an unhandled rejection after the retry.
    void roundPromise.catch(() => undefined);
    try {
      const collected = await Promise.race([
        roundPromise,
        new Promise<CollectedRound>((_, reject) => {
          rejectRace = reject;
          if (signal.aborted) abortAttempt();
        }),
      ]);
      // Recover transiently malformed Gemini/provider tool calls (e.g. MALFORMED_FUNCTION_CALL)
      // when no visible text was emitted yet and retry budget remains.
      if (
        collected.finishReason.trim().toLowerCase() === "malformed_function_call" &&
        !visibleTextProgressed &&
        !collected.toolCallsPresent &&
        attempt < Math.min(maxRetries, 2)
      ) {
        throw new ProviderStreamError(
          "PROVIDER_ERROR",
          collected.finishMessage
            ? `Model returned malformed function call: ${collected.finishMessage}`
            : "Model returned malformed function call",
          true,
          undefined,
          { providerCode: "malformed_function_call" },
        );
      }
      return collected;
    } catch (error) {
      lastError = timeoutError ?? error;
      attemptController.abort(lastError);
      if (lastUsage !== undefined) {
        await onInterruptedUsage?.(lastUsage, Math.max(0, Date.now() - attemptStartedAt));
      }
      if (signal.aborted) throw signal.reason ?? lastError;
      const transportKind = transportFailureKind(lastError);
      const phaseRetryLimit =
        timeoutError?.timeoutPhase === "response_start"
          ? responseStartTimeoutRetries
          : timeoutError?.timeoutPhase === "pre_output" ||
              timeoutError?.timeoutPhase === "stream_idle"
            ? preOutputTimeoutRetries
            : transportKind === "network" && hasEstablishedConnection
              ? establishedTransportFailureRetries
              : transportKind !== undefined
                ? transportFailureRetries
                : maxRetries;
      const effectiveRetryLimit = Math.min(maxRetries, phaseRetryLimit);
      const remainingBudget = retryBudgetMs - Math.max(0, Date.now() - startedAt);
      const canRetryBeforeVisibleOutput =
        (timeoutError === undefined || timeoutError.timeoutPhase === "stream_idle") &&
        retryableProviderFailure(lastError) &&
        (!outputOrToolProgressed ||
          (timeoutError === undefined &&
            !visibleTextProgressed &&
            isMalformedProviderJsonError(lastError)));
      if (
        (progressed && !canRetryBeforeVisibleOutput) ||
        !retryableProviderFailure(lastError) ||
        attempt >= effectiveRetryLimit
      ) {
        // Never rewrite the shared error object: the same instance may already be in a
        // log and in the UI, where a second pass would append the suffix twice.
        throw attempt > 0 ? withRetryAttempts(lastError, attempt) : lastError;
      }
      if (
        remainingBudget <= 0 ||
        (timeoutError?.timeoutPhase === "response_start" && responseStartBudgetCapped)
      ) {
        throw lastError;
      }
      const configuredDelay =
        typeof retry.retryDelayMs === "function"
          ? retry.retryDelayMs(attempt, lastError)
          : retry.retryDelayMs;
      const providerRetryAfterMs = Number(
        typeof lastError === "object" && lastError !== null
          ? (lastError as { retryAfterMs?: unknown }).retryAfterMs
          : undefined,
      );
      if (Number.isFinite(providerRetryAfterMs) && providerRetryAfterMs >= remainingBudget) {
        throw lastError;
      }
      const calculatedDelay = Number(
        configuredDelay ?? computeModelRetryDelayMs(attempt, lastError),
      );
      const delayMs = Math.max(0, Number.isFinite(calculatedDelay) ? calculatedDelay : 0);
      if (delayMs >= remainingBudget) throw lastError;
      await retry.onRetry?.(lastError, delayMs, attempt + 1, effectiveRetryLimit);
      await abortableDelay(delayMs, signal);
    } finally {
      clearTimer();
      signal.removeEventListener("abort", abortAttempt);
    }
  }
  throw lastError ?? new ProviderStreamError("PROVIDER_ERROR", "Model retry exhausted");
}

const UNKNOWN_TOOL_CAPABILITY = {
  scope: "local",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "never",
  permissions: [],
} as const;
const UNKNOWN_TOOL_DIGEST = "0".repeat(64);
const MAX_CONSECUTIVE_UNKNOWN_TOOL_TURNS = 3;

function tokenizeToolName(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(Boolean);
}

function suggestSimilarTools(requestedName: string, tools: readonly ToolDefinition[]): string[] {
  const needle = requestedName.trim().toLowerCase();
  if (!needle) return [];
  const needleTokens = new Set(tokenizeToolName(needle));
  const scored = tools
    .map((tool) => {
      const name = tool.name.toLowerCase();
      const tokens = tokenizeToolName(name);
      let overlap = 0;
      for (const token of tokens) {
        if (needleTokens.has(token)) overlap += 1;
      }
      const prefixMatch = name.startsWith(needle) || needle.startsWith(name) ? 2 : 0;
      const substringMatch = name.includes(needle) || needle.includes(name) ? 1 : 0;
      const score = overlap * 3 + prefixMatch + substringMatch;
      return { name: tool.name, score };
    })
    .filter((entry) => entry.score > 0)
    .sort(
      (a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name),
    );
  return scored.slice(0, 3).map((entry) => entry.name);
}

function buildUnknownToolMessage(requestedName: string, tools: readonly ToolDefinition[]): string {
  const suggestions = suggestSimilarTools(requestedName, tools);
  const hasSearchTools = tools.some((tool) => tool.name === "search_tools");
  const suggestionText = suggestions.length > 0 ? `相近可用工具：${suggestions.join("、")}。` : "";
  const searchHint = hasSearchTools ? "也可先调用 search_tools 查找可用工具。" : "";
  return `工具 "${requestedName}" 未注册或当前不可用，请仅调用已提供的工具名称。${suggestionText}${searchHint}`;
}

const OBSERVATION_ONLY_TOOLS = new Set([
  "take_screenshot",
  "page_snapshot",
  "get_page_text",
  "get_page_html",
  "network_log",
  "wait",
  "wait_for",
  "search_tools",
  "update_agent_status",
  "browser_tabs_list",
]);
const SAME_PATH_NAV_WARN_THRESHOLD = 4;
const SAME_PATH_NAV_STOP_THRESHOLD = 6;
const OBSERVATION_SPIN_WARN_THRESHOLD = 5;
const OBSERVATION_SPIN_REPEAT_WARN_THRESHOLD = 9;

function normalizeRemoteUrlPath(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
      return undefined;
    }
    const pathname = parsed.pathname.replace(/\/+$/u, "");
    return `${parsed.origin.toLowerCase()}${pathname}`;
  } catch {
    return undefined;
  }
}

function normalizeRemoteUrlForReloadLoop(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
      return undefined;
    }
    const pathname = parsed.pathname.replace(/\/+$/u, "");
    const entries = [...parsed.searchParams.entries()].sort(([ak, av], [bk, bv]) =>
      ak === bk ? av.localeCompare(bv) : ak.localeCompare(bk),
    );
    const canonicalSearch = entries.length > 0 ? `?${new URLSearchParams(entries).toString()}` : "";
    return `${parsed.origin.toLowerCase()}${pathname}${canonicalSearch}`;
  } catch {
    return undefined;
  }
}

function extractSnapshotUrlPath(observation: string | undefined): string | undefined {
  if (!observation?.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(observation) as Record<string, unknown>;
    return normalizeRemoteUrlPath(parsed.url);
  } catch {
    return undefined;
  }
}

function extractSnapshotReloadKey(observation: string | undefined): string | undefined {
  if (!observation?.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(observation) as Record<string, unknown>;
    return normalizeRemoteUrlForReloadLoop(parsed.url);
  } catch {
    return undefined;
  }
}

export async function runAgent(options: RunAgentOptions): Promise<RunAgentResult> {
  const transcript = [...options.messages];
  let activeTools = options.tools;
  let executableTools = options.allTools ?? options.tools;
  let activeTransientMessages = options.transientMessages ?? [];
  let providerContextRecoveryAttempted = false;
  let learnedCalibrationFactor = 1;
  const readCalibrationFactor = () =>
    Math.max(learnedCalibrationFactor, options.getContextCalibrationFactor?.() ?? 1);
  const conversationId = transcript[0]?.conversationId;
  if (!conversationId) throw new Error("Agent run requires a conversation");
  const sessionId = options.sessionId?.trim() || conversationId;
  const signal = options.signal ?? new AbortController().signal;
  const maxTurns = options.maxTurns ?? 20;
  const maxToolCalls = options.maxToolCalls ?? 300;
  const runStartedAt = Date.now();
  const timeBudgetMs =
    typeof options.timeBudgetMs === "number" &&
    Number.isFinite(options.timeBudgetMs) &&
    options.timeBudgetMs > 0
      ? options.timeBudgetMs
      : undefined;
  const deliveryReserveMs =
    timeBudgetMs === undefined
      ? undefined
      : Math.max(Math.round(timeBudgetMs * 0.15), Math.min(65_000, Math.round(timeBudgetMs * 0.4)));
  const deliveryAtMs =
    timeBudgetMs !== undefined && deliveryReserveMs !== undefined
      ? Math.max(0, timeBudgetMs - deliveryReserveMs)
      : undefined;
  let toolCalls = 0;
  let hasSucceededModelTurn = false;
  let browserInteractionCalls = 0;
  let browserMutationCalls = 0;
  let lastMutationIssue: MutationCausalIssue | undefined;
  let lastPageLoadingSignal: PageLoadingSignal | undefined;
  const usedPreFinishAuditReasons = new Set<PreFinishAuditResult["reason"]>();
  let latestStatusInput: AgentStatusProjectionInput | undefined;
  let envBlockHost = "";
  let consecutiveEnvBlockSnapshots = 0;
  let envBlockWarned = false;
  let outputLimitRecoveries = 0;
  let reasoningOnlyRecoveries = 0;
  let emptyResponseRecoveries = 0;
  let monitorHandoffUserId: string | undefined;
  let outputRecovery: ModelMessage | undefined;
  let repeatedFailureKey = "";
  let repeatedFailureCount = 0;
  const recentNoopTurnSignatures: string[] = [];
  const META_ONLY_TOOLS = new Set(["update_agent_status", "search_tools"]);
  let consecutiveMetaOnlyTurns = 0;
  let consecutiveObservationOnlyTurns = 0;
  let lastObservedPagePath: string | undefined;
  let lastObservedReloadKey: string | undefined;
  const visitedNavKeys = new Set<string>();
  const samePathNavCounts = new Map<string, number>();
  let toolErrorStreakKey = "";
  let toolErrorStreakCount = 0;
  const seenSuccessKeys = new Set<string>();
  let consecutiveUnknownToolTurns = 0;
  let lastAnnouncedPageContextSignature: string | undefined;
  let lastTodoSignature: string | undefined;
  let turnsSinceTodoReminder = AGENT_STATUS_TODO_REMINDER_INTERVAL;
  let userTurnsSinceTodoChange = 0;
  let lastSummaryIdSeen = transcript.findLast(
    (message) => message.contextSummary !== undefined,
  )?.id;
  const resetStatusAnnouncementStateOnCompaction = () => {
    const currentSummaryId = transcript.findLast(
      (message) => message.contextSummary !== undefined,
    )?.id;
    if (currentSummaryId !== lastSummaryIdSeen) {
      lastSummaryIdSeen = currentSummaryId;
      lastAnnouncedPageContextSignature = undefined;
      turnsSinceTodoReminder = AGENT_STATUS_TODO_REMINDER_INTERVAL;
    }
  };
  const verifyAuthority = async () => {
    if (options.verifyAuthority && !(await options.verifyAuthority())) {
      throw new Error("Agent run authority is no longer valid");
    }
  };

  for (let turns = 1; turns <= maxTurns; turns += 1) {
    providerContextRecoveryAttempted = false;
    let countedFailureKeyThisTurn = "";
    let countedErrorStreakKeyThisTurn = "";
    signal.throwIfAborted();
    await verifyAuthority();
    if (options.steering?.hasPending()) {
      outputRecovery = undefined;
      monitorHandoffUserId = undefined;
      consecutiveObservationOnlyTurns = 0;
      usedPreFinishAuditReasons.clear();
      lastMutationIssue = undefined;
      lastPageLoadingSignal = undefined;
      consecutiveEnvBlockSnapshots = 0;
      envBlockWarned = false;
      visitedNavKeys.clear();
      samePathNavCounts.clear();
    }
    for (const steer of options.steering?.drain() ?? []) {
      const message = CanonicalMessageSchema.parse({
        ...createMessage(
          conversationId,
          "user",
          steer.message,
          [],
          undefined,
          steer.artifactIds,
          undefined,
          undefined,
          steer.artifactIds,
        ),
        promptEnvelope: steer.promptEnvelope,
      });
      transcript.push(message);
      userTurnsSinceTodoChange += 1;
      await options.checkpoint({ type: "steering", message });
    }
    resetStatusAnnouncementStateOnCompaction();
    ensureTranscriptCurrentDateRollover(transcript, conversationId);
    const projectTranscript = (fixedInputTokens = 0, completeHistory = false) =>
      projectModelContext(transcript, {
        fixedInputTokens,
        completeHistory,
        contextWindow: resolveProviderContextWindow(options.provider.profile),
        calibrationFactor: readCalibrationFactor(),
        outputReserveTokens: resolveProviderMaxOutputTokens(
          resolveProviderContextWindow(options.provider.profile),
          options.provider.profile.maxOutputTokens,
        ),
      });
    let projectedMessages = projectTranscript(0, options.onContextOverflow !== undefined);
    const deliveryOnlyTurn =
      turns > 1 &&
      ((deliveryAtMs !== undefined && Date.now() - runStartedAt >= deliveryAtMs) ||
        (maxTurns >= 10 && turns === maxTurns));
    const turnTools = deliveryOnlyTurn ? [] : activeTools;
    const deliveryNoticeMessage = deliveryOnlyTurn
      ? createMessage(
          conversationId,
          "user",
          '<duoflow_control source="budget-delivery" trust="runtime">时间或轮次预算即将耗尽，本轮为最终交付轮（已暂停所有工具调用）。请立即基于目前已核实的页面事实与工具结果，直接输出完整、准确的最终回答（如任务指定了 JSON/格式要求请严格遵守）；未完成或缺失的部分请如实说明，切勿编造。</duoflow_control>',
        )
      : undefined;
    const isProgressCheckpointTurn =
      !deliveryOnlyTurn &&
      browserInteractionCalls >= 12 &&
      (turns === 18 || turns === 36 || turns === 54);
    const progressCheckpointMessage = isProgressCheckpointTurn
      ? createMessage(
          conversationId,
          "user",
          `<duoflow_control source="progress-checkpoint" trust="runtime">长链路进度检查点（第 ${turns} 轮）：较早的页面快照与长文本将按 epoch 自动折叠。请先收敛思路——把已核实的关键事实/数据、剩余未满足的原子约束以及已排除的无效路径简明沉淀到 \`update_agent_status\`（或在下一步聚焦推进剩余约束，避免重复翻页与偏离主路径）。</duoflow_control>`,
        )
      : undefined;
    const transientMessages = [
      ...activeTransientMessages,
      ...(progressCheckpointMessage ? [progressCheckpointMessage] : []),
      ...(deliveryNoticeMessage ? [deliveryNoticeMessage] : []),
    ];
    let modelMessages = [...projectedMessages, ...transientMessages];
    const currentMessageId = [...projectedMessages]
      .reverse()
      .find(
        (message) =>
          message.role === "user" &&
          message.kind !== "background-tab-outcome" &&
          message.contextSummary === undefined,
      )?.id;
    const context = {
      signal,
      sessionId,
      ...(currentMessageId === undefined ? {} : { currentMessageId }),
    };
    let turnStatusCommitted = false;
    let turnPageContextSignature: string | undefined;
    let turnTodoSignature: string | undefined;
    let turnTodoIncluded = false;
    const prepareRequest = async (messages: CanonicalMessage[]): Promise<ModelMessage[]> => {
      const statusInput = await options.getAgentStatus?.({ iteration: turns, toolCalls });
      latestStatusInput = statusInput;
      const statusMessage =
        statusInput === undefined
          ? undefined
          : (() => {
              const snapshot = buildAgentStatusSnapshot(statusInput);
              if (Object.keys(snapshot).length === 0) return undefined;
              const pageSignature = computePageContextSignature(snapshot.pageContext);
              const todoSignature = computeTodoSignature(snapshot.todo);
              const includePageContext =
                pageSignature !== undefined && pageSignature !== lastAnnouncedPageContextSignature;
              let includeTodo = false;
              if (todoSignature !== undefined) {
                if (todoSignature !== lastTodoSignature) {
                  includeTodo = true;
                } else if (
                  userTurnsSinceTodoChange < AGENT_STATUS_TODO_STALE_USER_TURNS &&
                  turnsSinceTodoReminder >= AGENT_STATUS_TODO_REMINDER_INTERVAL
                ) {
                  includeTodo = true;
                }
              }
              turnPageContextSignature = pageSignature;
              turnTodoSignature = todoSignature;
              turnTodoIncluded = includeTodo;
              return createModelAgentStatusMessage(conversationId, snapshot, undefined, {
                includePageContext,
                includeTodo,
              });
            })();
      const statusIndex = Math.min(projectedMessages.length, messages.length);
      const ephemeralIds = new Set<string>([
        ...(statusMessage ? [statusMessage.id] : []),
        ...transientMessages.map((message) => message.id),
      ]);
      const requestMessages =
        statusMessage === undefined
          ? messages
          : [...messages.slice(0, statusIndex), statusMessage, ...messages.slice(statusIndex)];
      const safeMessages = projectToolMessages(requestMessages);
      const prepared: ModelMessage[] = options.prepareMessages
        ? await options.prepareMessages(safeMessages, context)
        : safeMessages.map((message) => ({ ...message, sourceMessageId: message.id }));
      const linked = prepared.map((message) =>
        message.ephemeral === true ||
        (message.sourceMessageId !== undefined && ephemeralIds.has(message.sourceMessageId))
          ? { ...message, ephemeral: true }
          : message,
      );
      return outputRecovery ? [...linked, { ...outputRecovery, ephemeral: true }] : linked;
    };
    const commitTurnStatusAnnouncement = () => {
      if (turnStatusCommitted) return;
      turnStatusCommitted = true;
      if (turnPageContextSignature !== undefined) {
        lastAnnouncedPageContextSignature = turnPageContextSignature;
      }
      if (turnTodoSignature === undefined) {
        lastTodoSignature = undefined;
        turnsSinceTodoReminder = 0;
        userTurnsSinceTodoChange = 0;
      } else if (turnTodoSignature !== lastTodoSignature) {
        lastTodoSignature = turnTodoSignature;
        turnsSinceTodoReminder = 0;
        userTurnsSinceTodoChange = 0;
      } else if (turnTodoIncluded) {
        turnsSinceTodoReminder = 0;
      } else {
        turnsSinceTodoReminder += 1;
      }
    };
    let requestMessages = await prepareRequest(modelMessages);
    let estimatedPromptTokens = estimateModelRequestTokens({
      messages: requestMessages,
      tools: turnTools,
    });
    const assistantIdentity = {
      id: MessageIdSchema.parse(createId("message")),
      createdAt: Date.now(),
    };
    let emittedProgress = false;
    // Streaming checkpoints drive the live UI for growing assistant output. Deltas can arrive
    // far faster than any UI can render, and each checkpoint lands as a message write, a run
    // event and a full-snapshot broadcast. Coalesce them with a leading-edge throttle: within
    // the window further checkpoints are skipped, and the round's final "assistant" checkpoint
    // reuses the same message id with the complete content, always superseding whatever
    // intermediate checkpoints were skipped.
    const STREAM_CHECKPOINT_INTERVAL_MS = 120;
    let lastStreamCheckpointAt = Number.NEGATIVE_INFINITY;
    const streamCheckpointMessage = (
      progress: Pick<CollectedRound, "content" | "reasoning" | "calls">,
    ) =>
      createMessage(
        conversationId,
        "assistant",
        progress.content,
        [],
        progress.reasoning,
        [],
        progress.calls.length > 0
          ? progress.calls.map(({ id, name, arguments: callArguments }) => ({
              id,
              name,
              arguments: callArguments,
            }))
          : undefined,
        undefined,
        [],
        { ...assistantIdentity, status: "streaming" },
      );
    const checkpointProgress = async (
      progress: Pick<CollectedRound, "content" | "reasoning" | "calls">,
    ) => {
      const now = Date.now();
      if (
        lastStreamCheckpointAt > 0 &&
        now - lastStreamCheckpointAt < STREAM_CHECKPOINT_INTERVAL_MS
      ) {
        return;
      }
      if (!progress.content.trim() && !progress.reasoning.trim() && progress.calls.length === 0) {
        return;
      }
      emittedProgress = true;
      lastStreamCheckpointAt = now;
      await options.checkpoint({
        type: "assistant-stream",
        message: streamCheckpointMessage(progress),
      });
    };
    const contextWindow = resolveProviderContextWindow(options.provider.profile);
    const outputReserve = resolveProviderMaxOutputTokens(
      contextWindow,
      options.provider.profile.maxOutputTokens,
    );
    const hardInputLimit = resolveProviderContextInputLimit(contextWindow, outputReserve);
    const compactionThreshold = resolveProviderContextCompactionThreshold(
      contextWindow,
      outputReserve,
      {
        compactThresholdTokens: options.provider.profile.compactThresholdTokens,
        compactThresholdRatio: options.provider.profile.compactThresholdRatio,
      },
    );
    const factor = readCalibrationFactor;
    const recoverContext = async (error: unknown) => {
      const previousFactor = factor();
      const historicalIds = new Set(
        projectedMessages
          .filter(
            (message) =>
              message.role !== "system" &&
              message.contextSummary === undefined &&
              message.id !== currentMessageId &&
              message.promptEnvelope?.meta?.ephemeral !== true,
          )
          .map((message) => message.id),
      );
      const fixedInputTokens = estimateModelRequestTokens({
        messages: requestMessages.filter(
          (message) =>
            message.sourceMessageId === undefined || !historicalIds.has(message.sourceMessageId),
        ),
        tools: activeTools,
      });
      const recovery = await options.onContextOverflow?.(estimatedPromptTokens, error, {
        fixedInputTokens,
      });
      if (recovery === undefined) throw error;
      const nextFactor = typeof recovery === "number" ? recovery : recovery.calibrationFactor;
      if (!Number.isFinite(nextFactor) || nextFactor < 1 || nextFactor > 32) throw error;
      learnedCalibrationFactor = Math.max(learnedCalibrationFactor, nextFactor);
      if (typeof recovery === "number" && nextFactor <= previousFactor) throw error;
      if (typeof recovery !== "number") {
        if (recovery.messages.some((message) => message.conversationId !== conversationId))
          throw new Error("Context recovery changed conversation ownership");
        transcript.splice(0, transcript.length, ...recovery.messages);
        resetStatusAnnouncementStateOnCompaction();
      }
      const projectedTokens = estimateModelRequestTokens({
        messages: projectedMessages,
        tools: [],
      });
      const completeHistory =
        typeof recovery !== "number" &&
        !recovery.messages.some((message) => message.contextSummary !== undefined);
      projectedMessages = projectTranscript(
        Math.max(0, estimatedPromptTokens - projectedTokens),
        completeHistory,
      );
      modelMessages = [...projectedMessages, ...transientMessages];
      requestMessages = await prepareRequest(modelMessages);
      estimatedPromptTokens = estimateModelRequestTokens({
        messages: requestMessages,
        tools: turnTools,
      });
      if (estimatedPromptTokens * factor() > hardInputLimit)
        throw new ProviderStreamError(
          "PROVIDER_ERROR",
          "The recovered complete model input still exceeds the hard context budget",
          false,
          undefined,
          { providerCode: "context_window_fixed_overflow" },
        );
    };
    const STEERING_INTERRUPT_REASON = Symbol("steering-interrupt");
    const sendPreparedRound = async () => {
      signal.throwIfAborted();
      if (options.verifyAuthority && !(await options.verifyAuthority()))
        throw new Error("Agent authority is no longer valid before the model request");
      if (estimatedPromptTokens * factor() > hardInputLimit)
        throw new ProviderStreamError(
          "PROVIDER_ERROR",
          "The complete model input exceeds the hard context budget",
          false,
          undefined,
          { providerCode: "context_window_fixed_overflow" },
        );
      await options.checkpoint({ type: "model-request", estimatedPromptTokens, contextWindow });
      commitTurnStatusAnnouncement();
      const roundController = new AbortController();
      const onOuterAbort = () => roundController.abort(signal.reason);
      if (signal.aborted) {
        roundController.abort(signal.reason);
      } else {
        signal.addEventListener("abort", onOuterAbort, { once: true });
      }
      const unsubscribeInterrupt = options.steering?.onInterrupt(() => {
        if (!roundController.signal.aborted) {
          roundController.abort(STEERING_INTERRUPT_REASON);
        }
      });
      try {
        return await collectRoundWithRetry(
          options.provider,
          {
            sessionId,
            messages: requestMessages,
            tools: turnTools,
            maxOutputTokens: outputReserve,
            ...(options.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: options.reasoningEffort }),
          },
          roundController.signal,
          options.retry,
          checkpointProgress,
          () => {
            emittedProgress = true;
          },
          options.onInterruptedUsage === undefined
            ? undefined
            : (usage, durationMs) =>
                options.onInterruptedUsage?.(usage, durationMs, estimatedPromptTokens),
          hasSucceededModelTurn,
        );
      } catch (error) {
        if (
          roundController.signal.aborted &&
          roundController.signal.reason === STEERING_INTERRUPT_REASON &&
          !signal.aborted
        ) {
          throw STEERING_INTERRUPT_REASON;
        }
        throw error;
      } finally {
        signal.removeEventListener("abort", onOuterAbort);
        unsubscribeInterrupt?.();
      }
    };
    if (options.onContextOverflow && estimatedPromptTokens * factor() >= compactionThreshold) {
      try {
        await recoverContext(
          new ProviderStreamError(
            "PROVIDER_ERROR",
            "Maximum context length exceeded by the soft compaction threshold",
            false,
            undefined,
            { providerCode: "context_window_preflight_overflow" },
          ),
        );
      } catch (error) {
        signal.throwIfAborted();
        // The active upstream attempts one logical compaction per boundary.
        // A failed attempt does not prohibit a request still within the hard cap.
        if (estimatedPromptTokens * factor() > hardInputLimit) throw error;
      }
    }
    let round: CollectedRound;
    try {
      round = await sendPreparedRound();
    } catch (error) {
      if (
        error === STEERING_INTERRUPT_REASON &&
        !signal.aborted &&
        options.steering?.hasPending()
      ) {
        continue;
      }
      // Recovery is a new model request too: no text, reasoning or tool fragment
      // may be replayed by context/image repair after generation has begun.
      if (emittedProgress) throw error;
      if (isContextWindowExceededError(error)) {
        if (!options.onContextOverflow || providerContextRecoveryAttempted) throw error;
        providerContextRecoveryAttempted = true;
        await recoverContext(error);
        round = await sendPreparedRound();
      } else {
        const recovered = await options.recoverModelInput?.(error, modelMessages, context);
        if (recovered === undefined) throw error;
        const updates = new Map(recovered.map((message) => [message.id, message]));
        for (let index = 0; index < transcript.length; index += 1) {
          const message = transcript[index];
          if (message === undefined) continue;
          const update = updates.get(message.id);
          if (update !== undefined) transcript[index] = update;
        }
        requestMessages = await prepareRequest(recovered);
        estimatedPromptTokens = estimateModelRequestTokens({
          messages: requestMessages,
          tools: turnTools,
        });
        emittedProgress = false;
        round = await sendPreparedRound();
      }
    }
    await verifyAuthority();
    hasSucceededModelTurn = true;
    outputRecovery = undefined;
    const finishKind = completionKind(round.finishReason);
    const invalidToolBatch =
      (round.toolCallsPresent && finishKind !== "tool_calls") ||
      (finishKind === "tool_calls" && (!round.toolCallsPresent || round.calls.length === 0)) ||
      (round.calls.length > 0 && !round.toolCallsPresent);
    const reasoningOnly =
      finishKind !== "incomplete" &&
      !round.content.trim() &&
      round.reasoning.trim() &&
      !round.toolCallsPresent;
    const blankResponse =
      finishKind !== "incomplete" &&
      !round.content.trim() &&
      !round.reasoning.trim() &&
      !round.toolCallsPresent;
    const incompleteReason =
      finishKind === "incomplete" || invalidToolBatch || reasoningOnly || blankResponse
        ? reasoningOnly
          ? "reasoning_only"
          : blankResponse
            ? "empty_response"
            : finishKind === "incomplete"
              ? ["length", "truncated", "max_tokens", "max_output_tokens"].includes(
                  round.finishReason.trim().toLowerCase(),
                )
                ? "truncated"
                : [
                      "content_filter",
                      "filtered",
                      "safety",
                      "recitation",
                      "blocklist",
                      "prohibited_content",
                    ].includes(round.finishReason.trim().toLowerCase())
                  ? "filtered"
                  : round.finishReason.trim().toLowerCase() === "malformed_function_call"
                    ? "malformed_function_call"
                    : "unknown_finish"
              : "invalid_tool_batch"
        : undefined;
    const unknownToolErrors = new Map<ToolCall["id"], string>();
    const plannedCalls = await Promise.all(
      (incompleteReason === undefined ? round.calls : []).map(async (proposed) => {
        const resolved = options.resolveToolCall
          ? await options.resolveToolCall(proposed)
          : proposed;
        // Resolve only name/arguments. Capability and digest ALWAYS come from the real,
        // frozen target definition; callers cannot supply or downgrade policy metadata.
        const definition =
          activeTools.find((tool) => tool.name === resolved.name) ??
          executableTools.find((tool) => tool.name === resolved.name);
        const now = Date.now();
        if (!definition) {
          const unknownName = resolved.name.trim() || "unknown_tool";
          const call = ToolCallSchema.parse({
            id: ToolCallIdSchema.parse(createId("tool")),
            runId: options.runId,
            name: unknownName,
            arguments: resolved.arguments,
            capability: UNKNOWN_TOOL_CAPABILITY,
            definitionDigest: UNKNOWN_TOOL_DIGEST,
            status: "planned",
            idempotencyKey: proposed.id,
            createdAt: now,
            updatedAt: now,
          });
          unknownToolErrors.set(call.id, buildUnknownToolMessage(unknownName, activeTools));
          return call;
        }
        // Keep the original proxy call (e.g. `call_tool`) on `proposed` when the resolved
        // target is not in `activeTools`, so replayed assistant messages always match the
        // tool definitions exposed to the model on subsequent turns.
        if (
          resolved.name === proposed.name ||
          activeTools.some((tool) => tool.name === resolved.name)
        ) {
          proposed.name = resolved.name;
          proposed.arguments = resolved.arguments;
        }
        return ToolCallSchema.parse({
          id: ToolCallIdSchema.parse(createId("tool")),
          runId: options.runId,
          name: definition.name,
          arguments: resolved.arguments,
          capability: definition.capability,
          definitionDigest: await toolDefinitionDigest(definition),
          status: "planned",
          idempotencyKey: proposed.id,
          createdAt: now,
          updatedAt: now,
        });
      }),
    );
    if (
      !round.content.trim() &&
      !round.reasoning.trim() &&
      round.calls.length === 0 &&
      incompleteReason !== "truncated"
    ) {
      if (incompleteReason !== undefined && incompleteReason !== "empty_response") {
        const message = CanonicalMessageSchema.parse({
          ...createMessage(
            conversationId,
            "assistant",
            "",
            [],
            undefined,
            [],
            undefined,
            undefined,
            [],
            { ...assistantIdentity, status: "complete" },
          ),
          runOutcome: "error",
          incompleteReason,
          ...(round.calls.length === 0
            ? {}
            : {
                unexecutedToolCalls: round.calls
                  .slice(0, 128)
                  .map(({ id, name, arguments: args }) => ({
                    id,
                    name,
                    arguments: args,
                    executed: false as const,
                  })),
              }),
          ...(normalizeModelUsage(round.usage) === undefined
            ? {}
            : { usage: normalizeModelUsage(round.usage) }),
        });
        transcript.push(message);
        await options.checkpoint({
          type: "assistant",
          message,
          ...(round.usage ? { usage: round.usage } : {}),
          estimatedPromptTokens,
          durationMs: round.durationMs,
        });
        await options.checkpoint({
          type: "notice",
          message: incompleteNotice(conversationId, incompleteReason),
        });
        return {
          status: "incomplete-response",
          messages: transcript,
          turns,
          toolCalls,
          incompleteReason,
        };
      }
      if (
        (incompleteReason === undefined || incompleteReason === "empty_response") &&
        toolCalls > 0 &&
        emptyResponseRecoveries < 1 &&
        turns < maxTurns &&
        !options.steering?.hasPending() &&
        !(await options.hasQueuedInstructions?.())
      ) {
        await verifyAuthority();
        signal.throwIfAborted();
        emptyResponseRecoveries += 1;
        outputRecovery = {
          role: "user",
          content:
            '<duoflow_control source="empty-response-recovery">上一轮模型返回了空响应。请基于现有工具结果继续执行下一步工具调用，或直接输出完整的最终答复。</duoflow_control>',
        };
        continue;
      }
      await options.checkpoint({
        type: "empty-response",
        ...(round.usage ? { usage: round.usage } : {}),
        estimatedPromptTokens,
        durationMs: round.durationMs,
      });
      if (incompleteReason !== undefined && incompleteReason !== "empty_response") {
        await options.checkpoint({
          type: "notice",
          message: incompleteNotice(conversationId, incompleteReason),
        });
      }
      return {
        status: incompleteReason === undefined ? "empty-response" : "incomplete-response",
        messages: transcript,
        turns,
        toolCalls,
        ...(incompleteReason === undefined ? {} : { incompleteReason }),
      };
    }
    // A model round that would exceed the tool budget never runs, so its tool calls must never
    // reach the transcript either: a published call without a result breaks the next request.
    const toolLimitReached =
      incompleteReason === undefined && toolCalls + plannedCalls.length > maxToolCalls;
    const publishedCalls = incompleteReason === undefined && !toolLimitReached;
    const assistant = createMessage(
      conversationId,
      "assistant",
      round.content,
      publishedCalls ? plannedCalls.map((call) => call.id) : [],
      round.reasoning,
      [],
      publishedCalls && round.calls.length
        ? round.calls.map(({ id, name, arguments: callArguments }) => ({
            id,
            name,
            arguments: callArguments,
            status: "planned" as const,
          }))
        : undefined,
      undefined,
      [],
      { ...assistantIdentity, status: "complete" },
      round.reasoningSignature,
    );
    const normalizedUsage = normalizeModelUsage(round.usage);
    const finalAssistant = CanonicalMessageSchema.parse({
      ...assistant,
      ...(incompleteReason === undefined
        ? toolLimitReached
          ? {
              runOutcome: "limit",
              unexecutedToolCalls: round.calls
                .slice(0, 128)
                .map(({ id, name, arguments: args }) => ({
                  id,
                  name,
                  arguments: args,
                  executed: false as const,
                })),
            }
          : {}
        : {
            runOutcome: "error",
            incompleteReason,
            ...(round.calls.length === 0
              ? {}
              : {
                  unexecutedToolCalls: round.calls
                    .slice(0, 128)
                    .map(({ id, name, arguments: args }) => ({
                      id,
                      name,
                      arguments: args,
                      executed: false as const,
                    })),
                }),
          }),
      ...(normalizedUsage === undefined ? {} : { usage: normalizedUsage }),
    });
    transcript.push(finalAssistant);
    await options.checkpoint({
      type: "assistant",
      message: finalAssistant,
      ...(round.usage ? { usage: round.usage } : {}),
      estimatedPromptTokens,
      durationMs: round.durationMs,
    });

    if (
      incompleteReason === "truncated" &&
      outputLimitRecoveries < Math.min(2, Math.max(0, options.maxOutputLimitRecoveries ?? 2)) &&
      turns < maxTurns &&
      !options.steering?.hasPending() &&
      !(await options.hasQueuedInstructions?.())
    ) {
      await verifyAuthority();
      signal.throwIfAborted();
      outputLimitRecoveries++;
      outputRecovery = {
        role: "user",
        content: `<duoflow_control source="output-limit-recovery">上一轮输出长度预算耗尽，全部工具调用均未执行。恢复 ${outputLimitRecoveries}/2：请重新生成完整且更短的工具参数，禁止拼接半截 JSON；长文件分段 write/append 或使用已有 fileRef。文本可接续已显示内容。继续遵循原用户指令和授权，截断不构成新授权。</duoflow_control>`,
      };
      await options.checkpoint({
        type: "notice",
        message: CanonicalMessageSchema.parse({
          ...createMessage(
            conversationId,
            "system",
            `模型达到输出上限；部分回复已保留，工具未执行。尝试分段恢复 ${outputLimitRecoveries}/2。`,
          ),
          kind: "notice",
          noticeLevel: "warn",
        }),
      });
      continue;
    }
    if (
      incompleteReason === "reasoning_only" &&
      toolCalls > 0 &&
      reasoningOnlyRecoveries < 1 &&
      turns < maxTurns &&
      !options.steering?.hasPending() &&
      !(await options.hasQueuedInstructions?.())
    ) {
      await verifyAuthority();
      signal.throwIfAborted();
      reasoningOnlyRecoveries += 1;
      outputRecovery = {
        role: "user",
        content: `<duoflow_control source="reasoning-only-recovery">上一轮只输出了思考过程，没有发出工具调用或正文答复。请立即直接发出下一步工具调用，或直接向用户说明当前结果/阻断原因。</duoflow_control>`,
      };
      continue;
    }
    if (incompleteReason !== undefined) {
      await options.checkpoint({
        type: "notice",
        message: incompleteNotice(conversationId, incompleteReason),
      });
      return {
        status: "incomplete-response",
        messages: transcript,
        turns,
        toolCalls,
        incompleteReason,
      };
    }

    if (plannedCalls.length === 0) {
      consecutiveUnknownToolTurns = 0;
      if (options.steering?.hasPending()) continue;
      if (
        options.preFinishGuard !== false &&
        !deliveryOnlyTurn &&
        usedPreFinishAuditReasons.size < 2 &&
        turns < maxTurns &&
        browserInteractionCalls > 0 &&
        !(await options.hasQueuedInstructions?.())
      ) {
        const latestUserInstruction =
          [...transcript]
            .reverse()
            .find(
              (message) =>
                message.role === "user" &&
                message.kind !== "background-tab-outcome" &&
                message.contextSummary === undefined &&
                message.promptEnvelope === undefined &&
                !message.content.trim().startsWith("<duoflow_control") &&
                !message.content.trim().startsWith("<wa_control"),
            )?.content ?? "";
        const preFinishAudit = evaluatePreFinishAudit({
          userInstruction: latestUserInstruction,
          assistantDraft: finalAssistant.content,
          browserInteractionCalls,
          browserMutationCalls,
          lastMutationIssue,
          lastPageLoadingSignal,
          statusInput: latestStatusInput,
          excludedReasons: usedPreFinishAuditReasons,
        });
        if (preFinishAudit) {
          await verifyAuthority();
          signal.throwIfAborted();
          usedPreFinishAuditReasons.add(preFinishAudit.reason);
          outputRecovery = {
            role: "user",
            content: preFinishAudit.controlMessage,
          };
          continue;
        }
      }
      return {
        status: "completed",
        messages: transcript,
        turns,
        toolCalls,
        ...(monitorHandoffUserId === currentMessageId ? { independentWait: true } : {}),
      };
    }
    if (plannedCalls.every((call) => unknownToolErrors.has(call.id))) {
      consecutiveUnknownToolTurns += 1;
    } else {
      consecutiveUnknownToolTurns = 0;
    }
    if (toolCalls + plannedCalls.length > maxToolCalls) {
      return { status: "tool-limit", messages: transcript, turns, toolCalls };
    }

    let callIndex = 0;
    let awaitingUser = false;
    let noProgressWarning = false;
    let stagnationWarning: string | undefined;
    let pagePathChangedThisTurn = false;
    let samePathNavHitStop = false;
    while (callIndex < plannedCalls.length) {
      const firstCall = plannedCalls[callIndex];
      if (!firstCall) break;
      const maxParallelTools = Math.min(8, Math.max(1, options.maxParallelTools ?? 3));
      const candidateBatch: ToolCall[] = [firstCall];
      if (
        !unknownToolErrors.has(firstCall.id) &&
        options.parallelToolNames?.has(firstCall.name) &&
        options.dispatcher.dispatchBatch !== undefined
      ) {
        for (
          let next = callIndex + 1;
          next < plannedCalls.length && candidateBatch.length < maxParallelTools;
          next += 1
        ) {
          const call = plannedCalls[next];
          if (!call || unknownToolErrors.has(call.id) || !options.parallelToolNames.has(call.name))
            break;
          candidateBatch.push(call);
        }
      }
      const useBatch =
        candidateBatch.length > 1 &&
        (await options.dispatcher.canDispatchBatch?.(candidateBatch)) !== false;
      const batch = useBatch ? candidateBatch : [firstCall];

      for (const call of batch) {
        await verifyAuthority();
        await options.checkpoint({ type: "tool-planned", call });
      }

      const steeredBeforeDispatch = !awaitingUser && Boolean(options.steering?.hasPending());
      const unknownToolMessage = unknownToolErrors.get(firstCall.id);
      const results: AgentToolResult[] | undefined = awaitingUser
        ? batch.map(() => ({
            ok: false,
            error: { code: "AWAITING_USER", message: "正在等待用户提交；此调用未派发" },
          }))
        : steeredBeforeDispatch
          ? batch.map(() => ({
              ok: false,
              error: {
                code: "USER_STEERED",
                message: "用户已发送新的插话指令；此工具调用已跳过，请立即按最新用户插话调整方向。",
              },
            }))
          : unknownToolMessage !== undefined
            ? [
                {
                  ok: false,
                  error: {
                    code: "UNKNOWN_TOOL",
                    message: unknownToolMessage,
                  },
                },
              ]
            : useBatch
              ? await options.dispatcher.dispatchBatch?.(batch)
              : [await options.dispatcher.dispatch(firstCall)];
      if (results === undefined || results.length !== batch.length) {
        throw new Error("Tool dispatcher returned an invalid batch result count");
      }

      let noProgressStop = false;
      const turnNoopParts: string[] = [];
      for (const [index, call] of batch.entries()) {
        const result = results[index];
        if (result === undefined) throw new Error("Tool dispatcher omitted a batch result");
        signal.throwIfAborted();
        await verifyAuthority();
        toolCalls += 1;
        const definition =
          activeTools.find((tool) => tool.name === call.name) ??
          executableTools.find((tool) => tool.name === call.name);
        if (!definition && !unknownToolErrors.has(call.id)) {
          throw new Error(`Planned tool definition disappeared: ${call.name}`);
        }
        if (!result.ok) monitorHandoffUserId = undefined;
        if (
          call.name === "monitor" &&
          ["pause", "cancel", "remove"].includes(
            String((call.arguments as { action?: unknown }).action),
          )
        )
          monitorHandoffUserId = undefined;
        if (
          call.name === "monitor" &&
          ["create", "resume"].includes(String((call.arguments as { action?: unknown }).action)) &&
          result.ok &&
          !options.steering?.hasPending()
        ) {
          try {
            const receipt = JSON.parse(result.observation ?? "{}");
            if (receipt.ok === true && receipt.monitor?.enabled === true)
              monitorHandoffUserId = currentMessageId;
          } catch {
            /* An invalid receipt never establishes handoff. */
          }
        }
        const resultContent =
          result.observation ??
          (result.ok ? "Tool completed" : (result.error?.message ?? "Tool failed"));
        const message = createMessage(
          conversationId,
          "tool",
          resultContent,
          [call.id],
          undefined,
          (result.artifactIds ?? []).map((id) => ArtifactIdSchema.parse(id)),
          undefined,
          {
            toolCallId: call.idempotencyKey,
            name: call.name,
            result: resultContent,
            outputTrust: definition?.runtime.outputTrust ?? "trusted-status",
            ...(result.observationTrust === undefined
              ? {}
              : { observationTrust: result.observationTrust }),
            status: result.ok ? "completed" : "failed",
            ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
          },
          (result.modelArtifactIds ?? []).map((id) => ArtifactIdSchema.parse(id)),
        );
        transcript.push(message);
        await options.checkpoint({
          type: "tool-result",
          call,
          message,
          result,
          ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
        });
        if (result.ok) {
          if (BROWSER_INTERACTION_TOOLS.has(call.name)) {
            browserInteractionCalls += 1;
          }
          if (BROWSER_MUTATION_TOOLS.has(call.name)) {
            browserMutationCalls += 1;
            lastMutationIssue = extractMutationCausalIssue(call.name, result.observation);
          }
        }
        if (
          result.ok &&
          result.awaitingUser === true &&
          ["ask_user", "render_ui"].includes(call.name)
        )
          awaitingUser = true;
        if (
          !awaitingUser &&
          !steeredBeforeDispatch &&
          !result.ok &&
          !/^(wait|wait_for)$/.test(call.name)
        ) {
          const fingerprint = JSON.stringify({
            name: call.name,
            arguments: call.arguments,
            errorCode: result.error?.code ?? "",
            errorMessage: result.error?.message ?? "",
          }).slice(0, 8192);
          if (fingerprint !== countedFailureKeyThisTurn) {
            repeatedFailureCount =
              fingerprint === repeatedFailureKey ? repeatedFailureCount + 1 : 1;
            repeatedFailureKey = fingerprint;
            countedFailureKeyThisTurn = fingerprint;
            if (repeatedFailureCount === 3) {
              noProgressWarning = true;
            } else if (repeatedFailureCount > 3) {
              noProgressStop = true;
            }
          }
          const streakKey = `${call.name}:${result.error?.code ?? "error"}`;
          if (streakKey !== countedErrorStreakKeyThisTurn) {
            toolErrorStreakCount = streakKey === toolErrorStreakKey ? toolErrorStreakCount + 1 : 1;
            toolErrorStreakKey = streakKey;
            countedErrorStreakKeyThisTurn = streakKey;
            if (toolErrorStreakCount === 3) {
              stagnationWarning =
                "同一工具已连续 3 轮出现同类错误。请先核对参数或目标状态，下一步必须切换方案，不要继续重复同类失败调用。";
            } else if (toolErrorStreakCount >= 5) {
              noProgressStop = true;
            }
          }
        } else if (result.ok) {
          if (
            !/^(wait|wait_for)$/u.test(call.name) &&
            !META_ONLY_TOOLS.has(call.name) &&
            !awaitingUser &&
            !steeredBeforeDispatch
          ) {
            turnNoopParts.push(
              JSON.stringify({
                name: call.name,
                effect: definition?.capability.effect ?? "read",
                arguments: call.arguments,
                observation: String(result.observation ?? "").slice(0, 2048),
              }),
            );
          }
          const isFocusOnlyCall =
            call.name === "browser_tab_update" &&
            typeof call.arguments === "object" &&
            call.arguments !== null &&
            (call.arguments as { action?: unknown }).action === "activate";
          const successKey = JSON.stringify({
            name: call.name,
            arguments: call.arguments,
            observation: String(result.observation ?? "").slice(0, 1024),
          });
          const isRepeatedIdenticalSuccess = seenSuccessKeys.has(successKey);
          if (seenSuccessKeys.size < 256) seenSuccessKeys.add(successKey);
          if (!isFocusOnlyCall) {
            repeatedFailureKey = "";
            repeatedFailureCount = 0;
            countedFailureKeyThisTurn = "";
          }
          if (!META_ONLY_TOOLS.has(call.name) && !isFocusOnlyCall && !isRepeatedIdenticalSuccess) {
            toolErrorStreakKey = "";
            toolErrorStreakCount = 0;
            countedErrorStreakKeyThisTurn = "";
          }
          const hasEmbeddedSnapshot =
            call.name === "page_snapshot" ||
            ((call.name === "navigate" ||
              call.name === "go_back" ||
              call.name === "go_forward" ||
              call.name === "page_batch_actions") &&
              typeof result.observation === "string" &&
              result.observation.includes('"snapshot":{'));
          if (hasEmbeddedSnapshot || call.name === "get_page_text") {
            lastPageLoadingSignal = detectPendingLoadingSignal(call.name, result.observation);
          } else if (call.name === "take_screenshot") {
            lastPageLoadingSignal = undefined;
          } else if (
            call.name === "navigate" ||
            call.name === "go_back" ||
            call.name === "go_forward"
          ) {
            lastPageLoadingSignal = detectPendingLoadingSignal(call.name, result.observation);
          } else if (BROWSER_MUTATION_TOOLS.has(call.name)) {
            const mutationLoadingSignal = detectPendingLoadingSignal(call.name, result.observation);
            if (mutationLoadingSignal) {
              lastPageLoadingSignal = mutationLoadingSignal;
            }
          }
          if (hasEmbeddedSnapshot) {
            const blockSignal = detectEnvironmentBlockSignal(result.observation);
            if (blockSignal) {
              const hostKey = blockSignal.host ?? "__unknown__";
              if (hostKey === envBlockHost) {
                consecutiveEnvBlockSnapshots += 1;
              } else {
                envBlockHost = hostKey;
                consecutiveEnvBlockSnapshots = 1;
                envBlockWarned = false;
              }
              if (consecutiveEnvBlockSnapshots >= 2 && !envBlockWarned) {
                envBlockWarned = true;
                stagnationWarning = `${blockSignal.reason}（连续 ${consecutiveEnvBlockSnapshots} 次快照未恢复）。请勿继续刷新、重试或试图绕过验证，立即停止并向用户清晰说明该外部访问阻断或请求人工接管。`;
              }
            } else {
              consecutiveEnvBlockSnapshots = 0;
              envBlockHost = "";
              envBlockWarned = false;
            }
          }
          if (call.name === "page_snapshot") {
            const snapPath = extractSnapshotUrlPath(result.observation);
            const snapReloadKey = extractSnapshotReloadKey(result.observation);
            if (snapReloadKey) {
              if (!visitedNavKeys.has(snapReloadKey)) {
                visitedNavKeys.add(snapReloadKey);
                samePathNavCounts.clear();
              }
              lastObservedReloadKey = snapReloadKey;
            }
            if (snapPath && snapPath !== lastObservedPagePath) {
              lastObservedPagePath = snapPath;
              pagePathChangedThisTurn = true;
            }
          } else if (call.name === "navigate") {
            const navPath = normalizeRemoteUrlPath(call.arguments.url);
            const navReloadKey = normalizeRemoteUrlForReloadLoop(call.arguments.url);
            if (navPath && navPath !== lastObservedPagePath) {
              lastObservedPagePath = navPath;
              pagePathChangedThisTurn = true;
            }
            if (navReloadKey) {
              if (navReloadKey !== lastObservedReloadKey) {
                lastObservedReloadKey = navReloadKey;
                pagePathChangedThisTurn = true;
              }
              if (!visitedNavKeys.has(navReloadKey)) {
                visitedNavKeys.add(navReloadKey);
                samePathNavCounts.clear();
              }
              const nextCount = (samePathNavCounts.get(navReloadKey) ?? 0) + 1;
              samePathNavCounts.set(navReloadKey, nextCount);
              if (nextCount === SAME_PATH_NAV_WARN_THRESHOLD) {
                stagnationWarning =
                  "你已多次重新加载或返回同一页面但未推进到下一步。若页面反复报错、清空表单或出现人机验证（CAPTCHA）/反爬拦截，请立即停止重复重试，直接向用户说明阻断原因或请求人工接管。";
              } else if (nextCount >= SAME_PATH_NAV_STOP_THRESHOLD) {
                samePathNavHitStop = true;
              }
            }
          } else if (call.name === "browser_tab_update" && call.arguments.action === "reload") {
            const reloadKey = lastObservedReloadKey ?? lastObservedPagePath;
            if (reloadKey) {
              const nextCount = (samePathNavCounts.get(reloadKey) ?? 0) + 1;
              samePathNavCounts.set(reloadKey, nextCount);
              if (nextCount === SAME_PATH_NAV_WARN_THRESHOLD) {
                stagnationWarning =
                  "你已多次刷新同一页面但未推进到下一步。若页面反复报错、清空表单或出现人机验证（CAPTCHA）/反爬拦截，请立即停止重复重试，直接向用户说明阻断原因或请求人工接管。";
              } else if (nextCount >= SAME_PATH_NAV_STOP_THRESHOLD) {
                samePathNavHitStop = true;
              }
            }
          }
        }
      }
      if (noProgressStop || samePathNavHitStop) {
        await options.checkpoint({
          type: "notice",
          message: incompleteNotice(
            conversationId,
            samePathNavHitStop && !noProgressStop ? "reload_loop" : "no_progress",
          ),
        });
        return {
          status: "incomplete-response",
          messages: transcript,
          turns,
          toolCalls,
          incompleteReason: "no_progress",
        };
      }
      if (turnNoopParts.length > 0 && turnNoopParts.length === batch.length) {
        const hasWriteAction = turnNoopParts.some((part) => !part.includes('"effect":"read"'));
        recentNoopTurnSignatures.push(`${hasWriteAction ? "W:" : "R:"}${turnNoopParts.join("|")}`);
        if (recentNoopTurnSignatures.length > 8) recentNoopTurnSignatures.shift();
        const n = recentNoopTurnSignatures.length;
        // Require an interleaved write + unchanged read/observation cycle (period-2, e.g.
        // click -> page_snapshot -> click -> page_snapshot -> click -> page_snapshot) so
        // repeated clicks on a real counter that return a generic receipt are never falsely halted.
        const period2WriteCycle =
          n >= 6 &&
          ((recentNoopTurnSignatures[n - 1]?.startsWith("W:") === true &&
            recentNoopTurnSignatures[n - 2]?.startsWith("R:") === true) ||
            (recentNoopTurnSignatures[n - 1]?.startsWith("R:") === true &&
              recentNoopTurnSignatures[n - 2]?.startsWith("W:") === true)) &&
          recentNoopTurnSignatures[n - 1] === recentNoopTurnSignatures[n - 3] &&
          recentNoopTurnSignatures[n - 3] === recentNoopTurnSignatures[n - 5] &&
          recentNoopTurnSignatures[n - 2] === recentNoopTurnSignatures[n - 4] &&
          recentNoopTurnSignatures[n - 4] === recentNoopTurnSignatures[n - 6];
        if (period2WriteCycle) {
          await options.checkpoint({
            type: "notice",
            message: incompleteNotice(conversationId, "noop_loop"),
          });
          return {
            status: "incomplete-response",
            messages: transcript,
            turns,
            toolCalls,
            incompleteReason: "noop_loop",
          };
        }
      } else {
        recentNoopTurnSignatures.length = 0;
      }
      callIndex += batch.length;
    }
    if (consecutiveUnknownToolTurns >= MAX_CONSECUTIVE_UNKNOWN_TOOL_TURNS) {
      const firstUnknown = plannedCalls.find((call) => unknownToolErrors.has(call.id));
      throw new Error(`Model requested an unknown tool: ${firstUnknown?.name ?? "unknown"}`);
    }
    if (!awaitingUser && plannedCalls.length > 0) {
      if (plannedCalls.every((call) => META_ONLY_TOOLS.has(call.name))) {
        consecutiveMetaOnlyTurns += 1;
        if (consecutiveMetaOnlyTurns === 3) {
          stagnationWarning =
            "已连续 3 轮只调用状态更新或工具检索，没有产生实际任务推进。下一步请直接执行业务工具或向用户给出阶段性结果。";
        } else if (consecutiveMetaOnlyTurns >= 5) {
          await options.checkpoint({
            type: "notice",
            message: incompleteNotice(conversationId, "no_progress"),
          });
          return {
            status: "incomplete-response",
            messages: transcript,
            turns,
            toolCalls,
            incompleteReason: "no_progress",
          };
        }
      } else {
        consecutiveMetaOnlyTurns = 0;
      }
      if (
        !pagePathChangedThisTurn &&
        plannedCalls.every((call) => OBSERVATION_ONLY_TOOLS.has(call.name))
      ) {
        consecutiveObservationOnlyTurns += 1;
        if (
          consecutiveObservationOnlyTurns === OBSERVATION_SPIN_WARN_THRESHOLD ||
          consecutiveObservationOnlyTurns === OBSERVATION_SPIN_REPEAT_WARN_THRESHOLD
        ) {
          stagnationWarning =
            "你已连续多轮在同一页面仅执行观察、截屏、等待或工具检索而未产生实质推进。若页面被反爬或人机验证（CAPTCHA）阻断，请直接停止并向用户说明原因或请求人工接管；否则请立刻执行实质交互操作。";
        }
      } else {
        consecutiveObservationOnlyTurns = 0;
      }
    }
    let deferredNoProgressNudge: CanonicalMessage | undefined;
    if (noProgressWarning && repeatedFailureCount >= 3) {
      const warningText = "相同工具调用连续失败三次。先检查错误和目标状态，下一步必须换方法。";
      const notice = CanonicalMessageSchema.parse({
        ...createMessage(conversationId, "system", warningText),
        kind: "notice",
        noticeLevel: "warn",
      });
      deferredNoProgressNudge = createMessage(
        conversationId,
        "user",
        `<duoflow_control source="no-progress-warning">${warningText}</duoflow_control>`,
      );
      await options.checkpoint({ type: "notice", message: notice });
    } else if (stagnationWarning) {
      const notice = CanonicalMessageSchema.parse({
        ...createMessage(conversationId, "system", stagnationWarning),
        kind: "notice",
        noticeLevel: "warn",
      });
      deferredNoProgressNudge = createMessage(
        conversationId,
        "user",
        `<duoflow_control source="stagnation-guard">${stagnationWarning}</duoflow_control>`,
      );
      await options.checkpoint({ type: "notice", message: notice });
    }
    if (awaitingUser && !options.steering?.hasPending())
      return {
        status: "completed",
        messages: transcript,
        turns,
        toolCalls,
        independentWait: true,
        awaitingUser: true,
      };
    if (options.afterToolRound) {
      await verifyAuthority();
      signal.throwIfAborted();
      const refreshed = await options.afterToolRound({ signal });
      await verifyAuthority();
      signal.throwIfAborted();
      if (Array.isArray(refreshed)) {
        transcript.splice(0, transcript.length, ...refreshed);
      } else if (refreshed) {
        if (refreshed.messages) transcript.splice(0, transcript.length, ...refreshed.messages);
        if (refreshed.tools) activeTools = refreshed.tools;
        if (refreshed.allTools) executableTools = refreshed.allTools;
        else if (refreshed.tools) executableTools = refreshed.tools;
        if (refreshed.transientMessages) activeTransientMessages = refreshed.transientMessages;
      }
    }
    if (deferredNoProgressNudge) {
      transcript.push(deferredNoProgressNudge);
    }
  }

  return { status: "turn-limit", messages: transcript, turns: maxTurns, toolCalls };
}
