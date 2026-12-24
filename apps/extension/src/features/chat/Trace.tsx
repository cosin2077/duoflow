import type {
  CanonicalMessage,
  CanonicalToolCall,
  ConversationActivityState,
} from "@duoflow/contracts";
import {
  AppWindow,
  Bot,
  Brain,
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  FileText,
  Globe,
  LoaderCircle,
  MousePointerClick,
  Search,
  Sparkles,
  Square,
  Terminal,
  Wrench,
} from "lucide-react";
import { Fragment, memo, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { safeErrorMessage } from "../../platform/logging/safe-error";
import type { TraceRoundSegment } from "./message-list-projection";
import {
  firstSentence,
  type ToolSemanticCategory,
  toolDisplayName,
  toolElementLabel,
  toolOutputSourceLabel,
  toolResultSummary,
  toolSemanticCategory,
  toolSummary,
} from "./tool-presentation";

function renderCategoryIcon(category: ToolSemanticCategory, size = 13) {
  switch (category) {
    case "search":
      return <Search aria-hidden="true" size={size} />;
    case "web":
      return <Globe aria-hidden="true" size={size} />;
    case "file":
      return <FileText aria-hidden="true" size={size} />;
    case "page":
      return <MousePointerClick aria-hidden="true" size={size} />;
    case "code":
      return <Terminal aria-hidden="true" size={size} />;
    case "memory":
      return <Brain aria-hidden="true" size={size} />;
    case "tab":
      return <AppWindow aria-hidden="true" size={size} />;
    case "agent":
      return <Bot aria-hidden="true" size={size} />;
    default:
      return <Wrench aria-hidden="true" size={size} />;
  }
}

function summarizeToolCategories(
  toolCalls: readonly CanonicalToolCall[],
  t: ReturnType<typeof useI18n>["t"],
): string {
  const counts = new Map<ToolSemanticCategory, number>();
  for (const call of toolCalls) {
    const cat = toolSemanticCategory(call.targetName ?? call.name);
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  const labels: Record<ToolSemanticCategory, (count: number) => string> = {
    search: (count) => (count === 1 ? t("trace.cat.search.one") : t("trace.cat.search", { count })),
    web: (count) => (count === 1 ? t("trace.cat.web.one") : t("trace.cat.web", { count })),
    file: (count) => (count === 1 ? t("trace.cat.file.one") : t("trace.cat.file", { count })),
    page: (count) => (count === 1 ? t("trace.cat.page.one") : t("trace.cat.page", { count })),
    code: (count) => (count === 1 ? t("trace.cat.code.one") : t("trace.cat.code", { count })),
    memory: (count) => (count === 1 ? t("trace.cat.memory.one") : t("trace.cat.memory", { count })),
    tab: (count) => (count === 1 ? t("trace.cat.tab.one") : t("trace.cat.tab", { count })),
    agent: (count) => (count === 1 ? t("trace.cat.agent.one") : t("trace.cat.agent", { count })),
    tool: (count) => (count === 1 ? t("trace.cat.tool.one") : t("trace.cat.tool", { count })),
  };
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([cat, count]) => labels[cat](count))
    .join(t("trace.catSeparator"));
}

interface TraceProps {
  compact?: boolean;
  reasoning?: string | undefined;
  toolCalls?: CanonicalToolCall[] | undefined;
  toolResults?: CanonicalMessage[] | undefined;
  segments?: readonly TraceRoundSegment[] | undefined;
  runOutcome?: CanonicalMessage["runOutcome"] | undefined;
  incompleteReason?: string | undefined;
  traceError?: string | undefined;
  traceDurationMs?: number | undefined;
  runDurationMs?: number | undefined;
  streaming?: boolean | undefined;
  /** Reasoning is streaming and no answer/tool call has started yet. */
  thinking?: boolean | undefined;
  activity?: ConversationActivityState | undefined;
}

/**
 * Tool failures arrive as JSON envelopes (`{"ok":false,"code":"invalid_arguments","error":"…"}`).
 * The summary line should read the `error` sentence; the envelope itself belongs in the expanded
 * details, which already print the raw result.
 */
function failureSummary(raw: string | undefined, fallback = "工具执行失败"): string {
  if (!raw) return fallback;
  let text = raw.trim();
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const nested =
        record.error && typeof record.error === "object"
          ? (record.error as Record<string, unknown>)
          : undefined;
      const message = record.error ?? nested?.message ?? record.message ?? record.detail;
      if (typeof message === "string" && message.trim()) text = message;
      else if (typeof record.code === "string") text = record.code;
    }
  } catch {
    // Plain text failures are already readable.
  }
  return safeErrorMessage(text, fallback).slice(0, 240);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Remove redundant `<tool_name> 失败（error_code）：` prefixes and humanize common internal tool
 * errors for inline display while keeping the full raw envelope inside the expandable details.
 */
function conciseFailureReason(
  raw: string | undefined,
  rawToolName?: string,
  locale = "zh-CN",
  fallback = "工具执行失败",
): string {
  const base = failureSummary(raw, fallback);
  let text = base;
  if (rawToolName) {
    const escaped = escapeRegExp(rawToolName);
    const prefixRe = new RegExp(
      `^${escaped}\\s*(?:失败|出错|错误|failed|error)\\s*(?:[（(][^）)]+[）)])?\\s*[:：]\\s*`,
      "iu",
    );
    const stripped = text.replace(prefixRe, "").trim();
    if (stripped) text = stripped;
  }
  const isZh = locale.toLowerCase().startsWith("zh");
  const normalized = text.trim();
  if (/^FileSystem cursor 无效$/iu.test(normalized)) {
    return isZh ? "文件读取游标无效" : "Invalid file read cursor";
  }
  if (/^workspace cursor 与当前站点不匹配$/iu.test(normalized)) {
    return isZh ? "工作区游标与当前站点不匹配" : "Workspace cursor does not match current site";
  }
  if (/^list cursor 与当前查询不匹配$/iu.test(normalized)) {
    return isZh ? "列表游标与当前查询不匹配" : "List cursor does not match query";
  }
  if (/^search cursor 与当前查询不匹配$/iu.test(normalized)) {
    return isZh ? "搜索游标与当前查询不匹配" : "Search cursor does not match query";
  }
  if (/^search cursor 位置无效$/iu.test(normalized)) {
    return isZh ? "搜索游标位置无效" : "Invalid search cursor position";
  }
  return normalized || base;
}

function areToolCallsEqual(
  a: readonly CanonicalToolCall[] | undefined,
  b: readonly CanonicalToolCall[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.status !== right.status ||
      left.durationMs !== right.durationMs ||
      left.name !== right.name
    ) {
      return false;
    }
  }
  return true;
}

function areToolResultsEqual(
  a: readonly CanonicalMessage[] | undefined,
  b: readonly CanonicalMessage[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.updatedAt !== right.updatedAt ||
      left.status !== right.status ||
      left.toolResult?.status !== right.toolResult?.status ||
      left.toolResult?.result !== right.toolResult?.result
    ) {
      return false;
    }
  }
  return true;
}

function areSegmentsEqual(
  a: readonly TraceRoundSegment[] | undefined,
  b: readonly TraceRoundSegment[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.reasoning !== right.reasoning ||
      left.traceDurationMs !== right.traceDurationMs ||
      left.streaming !== right.streaming ||
      left.thinking !== right.thinking ||
      !areToolCallsEqual(left.toolCalls, right.toolCalls) ||
      !areToolResultsEqual(left.toolResults, right.toolResults)
    ) {
      return false;
    }
  }
  return true;
}

function areTracePropsEqual(prev: TraceProps, next: TraceProps): boolean {
  return (
    prev.compact === next.compact &&
    prev.reasoning === next.reasoning &&
    prev.runOutcome === next.runOutcome &&
    prev.incompleteReason === next.incompleteReason &&
    prev.traceError === next.traceError &&
    prev.traceDurationMs === next.traceDurationMs &&
    prev.runDurationMs === next.runDurationMs &&
    prev.streaming === next.streaming &&
    prev.thinking === next.thinking &&
    prev.activity?.phase === next.activity?.phase &&
    prev.activity?.detail === next.activity?.detail &&
    prev.activity?.startedAt === next.activity?.startedAt &&
    areToolCallsEqual(prev.toolCalls, next.toolCalls) &&
    areToolResultsEqual(prev.toolResults, next.toolResults) &&
    areSegmentsEqual(prev.segments, next.segments)
  );
}

function formatTraceJson(raw: unknown): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return raw;
      }
    }
    return raw;
  }
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw ?? "");
  }
}

type RawCallStatus =
  | "completed"
  | "failed"
  | "uncertain"
  | "running"
  | "cancelled"
  | "pending"
  | "approval"
  | "planning"
  | "unknown";

type EffectiveCallStatus = RawCallStatus | "retried" | "recovered";

interface EvaluatedToolCall {
  rawStatus: RawCallStatus;
  status: EffectiveCallStatus;
  statusLabel: string;
  failureReason: string;
  fullFailureReason: string;
}

export const Trace = memo(function Trace({
  compact = false,
  reasoning,
  toolCalls = [],
  toolResults = [],
  segments,
  runOutcome,
  incompleteReason,
  traceError,
  traceDurationMs,
  runDurationMs,
  streaming = false,
  thinking = false,
  activity,
}: TraceProps) {
  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const reasoningTail = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(compact || !streaming);
  const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(new Set());
  const bodyId = useId();
  const normalizedReasoning = reasoning?.trim() ?? "";

  const effectiveSegments: readonly TraceRoundSegment[] =
    segments && segments.length > 0
      ? segments
      : normalizedReasoning || toolCalls.length > 0 || thinking
        ? [
            {
              id: "default",
              reasoning: normalizedReasoning || undefined,
              toolCalls,
              toolResults,
              traceDurationMs,
              streaming,
              thinking,
            },
          ]
        : [];

  const activeThinkingSegment = [...effectiveSegments].reverse().find((seg) => seg.thinking);
  const activeReasoningKey = activeThinkingSegment
    ? effectiveSegments.length === 1 && activeThinkingSegment.id === "default"
      ? "reasoning"
      : `reasoning:${activeThinkingSegment.id}`
    : "reasoning";
  const activeReasoningText = activeThinkingSegment?.reasoning?.trim() ?? normalizedReasoning;

  useEffect(() => setCollapsed(compact || !streaming), [compact, streaming]);
  const reasoningOpen = !collapsed && openSteps.has(activeReasoningKey);
  useEffect(() => {
    const node = reasoningTail.current;
    if (thinking && reasoningOpen && activeReasoningText && node)
      node.scrollTop = node.scrollHeight;
  }, [thinking, reasoningOpen, activeReasoningText]);

  if (
    !streaming &&
    !runOutcome &&
    !incompleteReason &&
    !traceError &&
    !normalizedReasoning &&
    toolCalls.length === 0 &&
    effectiveSegments.length === 0
  ) {
    return null;
  }

  const resultByCallId = new Map(
    toolResults.flatMap((message) =>
      message.toolResult ? [[message.toolResult.toolCallId, message] as const] : [],
    ),
  );
  const rawFailureForCall = (call: CanonicalToolCall) => {
    const message = resultByCallId.get(call.id);
    const result = message?.toolResult;
    if (result?.status === "completed" && message?.status !== "error") return "";
    if (
      result?.status !== "failed" &&
      message?.status !== "error" &&
      call.status !== "failed" &&
      call.status !== "uncertain"
    ) {
      return "";
    }
    if (call.status === "uncertain" && result === undefined) {
      return "执行结果未确认，请核验后再操作";
    }
    return failureSummary(result?.result || message?.content);
  };

  const incompleteReasonLabel = incompleteReason
    ? ({
        empty_response: "模型未返回内容",
        reasoning_only: "模型只返回了思考内容，未产生最终答复",
        unknown_finish: "模型没有提供可确认的正常结束原因",
        truncated: "模型输出达到长度上限",
        filtered: "模型输出受到内容策略限制",
        no_progress: "相同工具调用持续失败",
      }[incompleteReason] ?? `模型响应不完整：${incompleteReason}`)
    : undefined;
  const hasRunLevelFailure = Boolean(
    traceError || runOutcome === "error" || runOutcome === "limit" || incompleteReason,
  );
  const runFailureReason =
    traceError ||
    incompleteReasonLabel ||
    (runOutcome === "aborted"
      ? "用户已停止"
      : runOutcome === "limit"
        ? "达到执行上限"
        : runOutcome === "error"
          ? "执行出错，请查看错误消息"
          : undefined);

  // Pass 1: classify each tool call's raw execution status.
  const rawStatuses: RawCallStatus[] = toolCalls.map((call) => {
    const resultMessage = resultByCallId.get(call.id);
    const result = resultMessage?.toolResult;
    const terminalWithoutResult = !streaming && runOutcome !== undefined && !resultMessage;
    if (
      (result?.status === "completed" && resultMessage?.status !== "error") ||
      call.status === "committed"
    ) {
      return "completed";
    }
    if (
      result?.status === "failed" ||
      resultMessage?.status === "error" ||
      call.status === "failed"
    ) {
      return "failed";
    }
    if (result !== undefined) return "completed";
    if (
      (call.status === "uncertain" && result === undefined) ||
      // A stopped run never resolves the call it was holding, so keep showing the
      // step instead of leaving it "running"/"pending" forever.
      (terminalWithoutResult && (call.status === "dispatched" || call.status === "acknowledged"))
    ) {
      return "uncertain";
    }
    if (call.status === "dispatched" || call.status === "acknowledged") return "running";
    if (call.status === "planned" || call.status === "approved") {
      return terminalWithoutResult ? "cancelled" : "pending";
    }
    if (streaming) {
      return activity?.phase === "approval"
        ? "approval"
        : activity?.phase === "tool"
          ? "running"
          : "planning";
    }
    return "unknown";
  });

  // Pass 2: distinguish transient/recovered step errors from blocking failures.
  const evaluatedById = new Map<string, EvaluatedToolCall>();
  const retriedCalls: CanonicalToolCall[] = [];
  const recoveredCalls: CanonicalToolCall[] = [];
  const blockingFailedCalls: CanonicalToolCall[] = [];
  const uncertainCalls: CanonicalToolCall[] = [];
  let recoveredWithLaterSuccessCount = 0;

  for (let i = 0; i < toolCalls.length; i += 1) {
    const call = toolCalls[i];
    if (!call) continue;
    const rawStatus = rawStatuses[i] ?? "unknown";
    const rawName = call.targetName ?? call.name;
    let status: EffectiveCallStatus = rawStatus;
    let recoveredLabel: string | undefined;

    if (rawStatus === "failed") {
      let hasLaterSameToolSuccess = false;
      let hasLaterAnySuccess = false;
      for (let j = i + 1; j < toolCalls.length; j += 1) {
        if (rawStatuses[j] === "completed") {
          hasLaterAnySuccess = true;
          const laterName = toolCalls[j]?.targetName ?? toolCalls[j]?.name;
          if (laterName === rawName) {
            hasLaterSameToolSuccess = true;
            break;
          }
        }
      }
      if (hasLaterSameToolSuccess) {
        status = "retried";
        recoveredLabel = t("trace.stepRetried");
        retriedCalls.push(call);
        recoveredCalls.push(call);
        recoveredWithLaterSuccessCount += 1;
      } else if (!hasRunLevelFailure && hasLaterAnySuccess) {
        status = "recovered";
        recoveredLabel = t("trace.stepRecovered");
        recoveredCalls.push(call);
        recoveredWithLaterSuccessCount += 1;
      } else if (!hasRunLevelFailure && (streaming || runOutcome === "success")) {
        status = "recovered";
        recoveredLabel = t("trace.stepIssue");
        recoveredCalls.push(call);
      } else {
        blockingFailedCalls.push(call);
      }
    } else if (rawStatus === "uncertain") {
      uncertainCalls.push(call);
    }

    const fullRawReason = rawFailureForCall(call);
    const conciseReason = fullRawReason
      ? conciseFailureReason(fullRawReason, rawName, locale)
      : rawStatus === "uncertain"
        ? "执行结果未确认，请核验后再操作"
        : rawStatus === "cancelled"
          ? runOutcome === "aborted"
            ? "任务已停止，这一步没有执行"
            : "这一步没有执行"
          : "";
    const statusLabel =
      recoveredLabel ??
      (status === "failed"
        ? t("trace.stepFailed")
        : status === "completed"
          ? t("trace.stepDone")
          : status === "uncertain"
            ? t("trace.uncertain")
            : status === "cancelled"
              ? t("trace.stepAborted")
              : status === "running"
                ? t("trace.stepRunning")
                : status === "approval"
                  ? t("trace.stepWaitingApproval")
                  : status === "planning"
                    ? t("trace.processing")
                    : status === "pending"
                      ? t("trace.stepQueued")
                      : "");

    evaluatedById.set(call.id, {
      rawStatus,
      status,
      statusLabel,
      failureReason: conciseReason,
      fullFailureReason: fullRawReason || conciseReason,
    });
  }

  const lastToolCall = toolCalls.at(-1);
  const terminalStatus =
    runOutcome === "aborted"
      ? t("trace.stopped")
      : runOutcome === "limit"
        ? t("trace.limitReached")
        : incompleteReason
          ? t("trace.incomplete")
          : traceError || runOutcome === "error"
            ? t("trace.failed")
            : blockingFailedCalls.length > 0
              ? t("trace.partialFailed")
              : uncertainCalls.length > 0
                ? t("trace.uncertain")
                : `${t("trace.completed")}${runDurationMs === undefined ? "" : ` · ${(runDurationMs / 1000).toFixed(1)}s`}`;
  const failed = hasRunLevelFailure || (!streaming && blockingFailedCalls.length > 0);
  const firstBlockingCall = blockingFailedCalls[0] ?? uncertainCalls[0];
  const blockingFailureReason =
    runFailureReason ||
    (!streaming && firstBlockingCall
      ? (evaluatedById.get(firstBlockingCall.id)?.failureReason ?? "")
      : "");

  const recoveredNote =
    recoveredCalls.length === 0
      ? ""
      : retriedCalls.length === recoveredCalls.length
        ? t("trace.retriedCount", { count: recoveredCalls.length })
        : !streaming && recoveredWithLaterSuccessCount === recoveredCalls.length
          ? t("trace.recoveredCount", { count: recoveredCalls.length })
          : t("trace.issueCount", { count: recoveredCalls.length });

  const latestReasoningText = activeThinkingSegment?.reasoning?.trim() || normalizedReasoning;
  const activeSummary = streaming
    ? activity?.phase === "tool" && activity.detail
      ? activity.detail
      : latestReasoningText
        ? `${isZh ? "思考：" : "Thinking: "}${firstSentence(latestReasoningText)}`
        : t("trace.waitingModel")
    : undefined;
  const traceSummary = activeSummary
    ? activeSummary
    : blockingFailureReason
      ? `${firstBlockingCall ? toolSummary(firstBlockingCall, undefined, locale).trim() : normalizedReasoning ? (isZh ? "思考过程" : "Reasoning") : isZh ? "生成回答" : "Response"}${isZh ? "：" : ": "}${blockingFailureReason}`
      : lastToolCall
        ? toolSummary(lastToolCall, undefined, locale)
        : normalizedReasoning
          ? `${isZh ? "思考：" : "Thinking: "}${firstSentence(normalizedReasoning)}`
          : isZh
            ? "生成回答"
            : "Response";
  const traceMeta = [
    ...(toolCalls.length ? [`${toolCalls.length} 次调用`] : []),
    ...(blockingFailedCalls.length ? [`${blockingFailedCalls.length} 次失败`] : []),
    ...(recoveredNote ? [recoveredNote] : []),
    ...(traceDurationMs === undefined ? [] : [`${(traceDurationMs / 1000).toFixed(1)}s`]),
  ].join(" · ");
  const durationDetails = [
    ...(runDurationMs === undefined ? [] : [`整次 ${(runDurationMs / 1000).toFixed(1)}s`]),
    ...(traceDurationMs === undefined ? [] : [`本轮 ${(traceDurationMs / 1000).toFixed(1)}s`]),
  ].join(" · ");
  const toggleStep = (id: string) => {
    setOpenSteps((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleTrace = () => setCollapsed((current) => !current);
  const readingTools = new Set([
    "page_snapshot",
    "get_page_text",
    "get_page_html",
    "page_source_read",
  ]);
  const thoughtLabel = normalizedReasoning
    ? thinking
      ? t("trace.thinking")
      : traceDurationMs === undefined
        ? t("trace.thinking")
        : t("trace.thoughtFor", {
            seconds: Math.max(0.1, Number((traceDurationMs / 1000).toFixed(1))),
          })
    : undefined;
  const allReading = toolCalls.length > 0 && toolCalls.every((call) => readingTools.has(call.name));
  const primaryCategory: ToolSemanticCategory | undefined = toolCalls.length
    ? toolSemanticCategory(
        (lastToolCall ?? toolCalls[0])?.targetName ?? (lastToolCall ?? toolCalls[0])?.name ?? "",
      )
    : undefined;
  const allSameCategory =
    toolCalls.length > 0 &&
    primaryCategory !== undefined &&
    toolCalls.every(
      (call) => toolSemanticCategory(call.targetName ?? call.name) === primaryCategory,
    );

  let compactMain = "";
  let compactSub = "";
  const compactHasError = Boolean(blockingFailureReason && runOutcome !== "aborted");
  if (blockingFailureReason) {
    compactMain =
      runOutcome === "aborted"
        ? t("trace.stopped")
        : `${terminalStatus} · ${blockingFailureReason}`;
  } else if (streaming && thinking) {
    compactMain = t("trace.thinking");
    if (toolCalls.length > 1) {
      compactSub = t("trace.stepsCount", { count: toolCalls.length });
    }
  } else if (toolCalls.length > 0) {
    if (streaming && lastToolCall) {
      compactMain = allReading
        ? t("trace.readingPage")
        : toolSummary(lastToolCall, undefined, locale);
      if (toolCalls.length > 1) {
        compactSub = t("trace.stepsCount", { count: toolCalls.length });
      }
    } else if (toolCalls.length === 1) {
      const singleLabel = allReading
        ? t("trace.readPage")
        : lastToolCall
          ? toolSummary(lastToolCall, undefined, locale)
          : t("trace.runningTool");
      if (thoughtLabel) {
        compactMain = thoughtLabel;
        compactSub = singleLabel;
      } else {
        compactMain = singleLabel;
      }
    } else if (thoughtLabel) {
      compactMain = thoughtLabel;
      compactSub =
        toolCalls.length === 1
          ? t("trace.actionCountSingle", { summary: summarizeToolCategories(toolCalls, t) })
          : t("trace.actionsWithSummary", {
              count: toolCalls.length,
              summary: summarizeToolCategories(toolCalls, t),
            });
    } else if (allReading) {
      compactMain = t("trace.readPage");
      compactSub = t("trace.stepsCount", { count: toolCalls.length });
    } else if (allSameCategory && primaryCategory === "search") {
      compactMain = t("trace.searchedCount", { count: toolCalls.length });
      compactSub = lastToolCall
        ? toolSummary(lastToolCall, undefined, locale).replace(/^搜索/u, "")
        : "";
    } else if (allSameCategory && primaryCategory === "file") {
      compactMain = t("trace.filesCount", { count: toolCalls.length });
      compactSub = lastToolCall ? toolSummary(lastToolCall, undefined, locale) : "";
    } else {
      compactMain = t("trace.executedCount", { count: toolCalls.length });
      compactSub = summarizeToolCategories(toolCalls, t);
    }
  } else if (thoughtLabel) {
    compactMain = thoughtLabel;
  } else {
    compactMain = activeSummary ?? terminalStatus;
  }

  const compactDone =
    !thinking &&
    !blockingFailureReason &&
    runOutcome !== "aborted" &&
    (toolCalls.length
      ? !streaming &&
        toolCalls.every((call) => {
          const st = evaluatedById.get(call.id)?.status;
          return st === "completed" || st === "retried" || st === "recovered";
        })
      : Boolean(normalizedReasoning) || !streaming);

  const showRecoveredInlineNote = !blockingFailureReason && Boolean(recoveredNote);

  return (
    <div
      className={`wa-execution-trace${compact ? " is-inline" : ""}${collapsed ? " is-collapsed" : ""}`}
    >
      {compact ? (
        <button
          type="button"
          className={`wa-trace-inline-head${compactHasError ? " is-error" : ""}`}
          aria-label={collapsed ? "展开执行过程" : "收起执行过程"}
          aria-controls={bodyId}
          aria-expanded={!collapsed}
          onClick={toggleTrace}
        >
          <span className="wa-trace-inline-lead" aria-hidden="true">
            {blockingFailureReason ? (
              runOutcome === "aborted" ? (
                <Square aria-hidden="true" size={13} />
              ) : (
                <CircleAlert aria-hidden="true" size={13} className="wa-trace-error-icon" />
              )
            ) : compactDone ? (
              normalizedReasoning ? (
                <Sparkles aria-hidden="true" size={13} className="wa-trace-spark" />
              ) : allSameCategory && primaryCategory ? (
                renderCategoryIcon(primaryCategory, 13)
              ) : (
                <Check aria-hidden="true" size={13} />
              )
            ) : streaming || thinking ? (
              <LoaderCircle aria-hidden="true" size={13} className="wa-trace-spinner" />
            ) : activity?.phase === "approval" ? (
              <Clock aria-hidden="true" size={13} />
            ) : (
              <Square aria-hidden="true" size={13} />
            )}
          </span>
          <span className="wa-trace-inline-label">
            <span className="wa-trace-inline-main">{compactMain}</span>
            {compactSub ? (
              <span className="wa-trace-inline-sub">
                {"\u00A0"}·{"\u00A0"}
                {compactSub}
              </span>
            ) : null}
            {showRecoveredInlineNote ? (
              <span className="wa-trace-inline-note is-recovered">
                {"\u00A0"}·{"\u00A0"}
                {recoveredNote}
              </span>
            ) : null}
          </span>
          <ChevronDown aria-hidden="true" size={13} className="wa-trace-inline-chevron" />
        </button>
      ) : (
        <>
          {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the nested button owns keyboard access while the header remains pointer-clickable. */}
          <div className="wa-execution-trace-head" onClick={toggleTrace}>
            <span
              className={`wa-execution-trace-status${streaming ? " is-active" : ""}${failed ? " is-failed" : ""}`}
            >
              {thinking
                ? t("trace.thinking")
                : streaming
                  ? activity?.phase === "streaming"
                    ? t("trace.generating")
                    : activity?.phase === "approval"
                      ? t("trace.waitingApproval")
                      : activity?.phase === "tool"
                        ? t("trace.runningTool")
                        : t("trace.processing")
                  : terminalStatus}
            </span>
            <span className="wa-execution-trace-summary" title={traceSummary}>
              {traceSummary}
            </span>
            <span className="wa-execution-trace-meta" title={durationDetails || undefined}>
              {streaming ? "" : traceMeta}
            </span>
            <button
              type="button"
              className="wa-execution-trace-toggle"
              data-tip="展开/收起执行过程"
              aria-label={collapsed ? "展开执行过程" : "收起执行过程"}
              aria-controls={bodyId}
              aria-expanded={!collapsed}
              onClick={(event) => {
                event.stopPropagation();
                toggleTrace();
              }}
            >
              {collapsed ? "▸" : "▾"}
            </button>
          </div>
        </>
      )}
      <div id={bodyId} className="wa-execution-trace-body" hidden={collapsed}>
        {collapsed && streaming ? null : (
          <>
            {effectiveSegments.map((segment, segIndex) => {
              const segReasoning = segment.reasoning?.trim() ?? "";
              const reasoningKey =
                effectiveSegments.length === 1 && segment.id === "default"
                  ? "reasoning"
                  : `reasoning:${segment.id}`;
              const isSegReasoningOpen = openSteps.has(reasoningKey);
              const isSegThinking = Boolean(segment.thinking);
              const segDurationText =
                isSegThinking && effectiveSegments.length > 1
                  ? t("trace.thinking")
                  : segment.traceDurationMs !== undefined
                    ? `${Math.max(0.1, Number((segment.traceDurationMs / 1000).toFixed(1)))}s`
                    : undefined;

              return (
                <Fragment key={segment.id || `seg-${segIndex}`}>
                  {segReasoning ? (
                    <div
                      className={`wa-execution-trace-step is-reasoning${isSegReasoningOpen ? " is-open" : ""}${isSegThinking ? " is-thinking" : ""}`}
                      data-round-index={segIndex}
                    >
                      <button
                        type="button"
                        className="wa-execution-trace-step-toggle"
                        aria-label={`${isSegReasoningOpen ? "收起" : "展开"}思考详情`}
                        aria-expanded={isSegReasoningOpen}
                        onClick={() => toggleStep(reasoningKey)}
                      >
                        <span className="wa-execution-trace-icon" aria-hidden="true">
                          <Sparkles />
                        </span>
                        <span className="wa-execution-trace-summary" title={segReasoning}>
                          {isSegReasoningOpen
                            ? isZh
                              ? "思考过程"
                              : "Reasoning"
                            : firstSentence(segReasoning)}
                        </span>
                        {segDurationText ? (
                          <span className="wa-execution-trace-time">{segDurationText}</span>
                        ) : null}
                      </button>
                      <div
                        ref={isSegThinking ? reasoningTail : undefined}
                        className={`wa-execution-trace-detail${isSegThinking ? " is-live" : ""}`}
                        // While thinking, show the reasoning live (userscript parity); collapsible after.
                        // The streamed text itself stays collapsed unless the user opens it: models often
                        // reason in another language, and an open pane pushed the answer down (WA-024).
                        hidden={!isSegReasoningOpen}
                        aria-live={isSegThinking ? "polite" : undefined}
                      >
                        {segReasoning}
                      </div>
                    </div>
                  ) : null}
                  {segment.toolCalls.map((call) => {
                    const resultMessage = resultByCallId.get(call.id);
                    const result = resultMessage?.toolResult;
                    const open = openSteps.has(call.id);
                    const source = result ? toolOutputSourceLabel(result.outputTrust) : "";
                    const evaluated = evaluatedById.get(call.id);
                    const callStatus = evaluated?.status ?? "unknown";
                    const failureReason = evaluated?.failureReason ?? "";
                    const fullFailureReason = evaluated?.fullFailureReason ?? failureReason;
                    const callStatusLabel = evaluated?.statusLabel ?? "";
                    const durationMs = result?.durationMs ?? call.durationMs;
                    const rawName = call.targetName ?? call.name;
                    const localizedName = toolDisplayName(rawName, locale);
                    const summaryText = toolSummary(call, toolElementLabel(result?.result), locale);
                    const resultSummary =
                      callStatus === "completed"
                        ? toolResultSummary(call, result?.result)
                        : undefined;
                    const showStepSummary = summaryText !== rawName || Boolean(resultSummary);
                    const callStatusText = `${callStatusLabel}${durationMs === undefined ? "" : ` · ${(durationMs / 1000).toFixed(1)}s`}`;
                    const isRecoveredError = callStatus === "retried" || callStatus === "recovered";
                    return (
                      <div
                        className={`wa-execution-trace-step is-tool${open ? " is-open" : ""}`}
                        data-status={callStatus}
                        key={call.id}
                      >
                        <button
                          type="button"
                          className="wa-execution-trace-step-toggle"
                          aria-label={`${open ? "收起" : "展开"}工具 ${rawName} 详情`}
                          aria-expanded={open}
                          onClick={() => toggleStep(call.id)}
                        >
                          <span className="wa-execution-trace-icon" aria-hidden="true">
                            {renderCategoryIcon(toolSemanticCategory(rawName), 13)}
                          </span>
                          <span
                            className="wa-execution-trace-name"
                            title={
                              localizedName !== rawName ? `${rawName} · ${localizedName}` : rawName
                            }
                          >
                            {rawName}
                          </span>
                          {showStepSummary ? (
                            <span className="wa-execution-trace-summary">
                              {summaryText !== rawName ? summaryText : null}
                              {resultSummary ? (
                                <span className="wa-execution-trace-result">
                                  {" "}
                                  → {resultSummary}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          <span className="wa-execution-trace-time">{callStatusText}</span>
                        </button>
                        {failureReason ? (
                          <div
                            className={`wa-execution-trace-error${isRecoveredError ? " is-recovered" : callStatus === "cancelled" ? " is-muted" : ""}`}
                            title={
                              isRecoveredError && fullFailureReason !== failureReason
                                ? fullFailureReason
                                : isRecoveredError
                                  ? failureReason
                                  : undefined
                            }
                          >
                            {isRecoveredError
                              ? failureReason
                              : `${callStatus === "uncertain" ? (isZh ? "结果：" : "Status: ") : isZh ? "原因：" : "Reason: "}${failureReason}`}
                          </div>
                        ) : null}
                        <div className="wa-execution-trace-detail" hidden={!open}>
                          {open ? (
                            <>
                              <div className="wa-execution-trace-label">参数</div>
                              <pre className="wa-execution-trace-code">
                                {formatTraceJson(call.arguments)}
                              </pre>
                              <div className="wa-execution-trace-label">
                                返回结果
                                {source ? <span className="wa-tool-source">{source}</span> : null}
                              </div>
                              <pre className="wa-execution-trace-code">
                                {formatTraceJson(result?.result ?? "")}
                              </pre>
                            </>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </Fragment>
              );
            })}
            {runDurationMs === undefined ? null : (
              <div className="wa-execution-trace-run-duration">
                {isZh ? "整次任务" : "Total"} {(runDurationMs / 1000).toFixed(1)}s
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}, areTracePropsEqual);
