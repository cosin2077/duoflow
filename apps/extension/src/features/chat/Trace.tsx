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
import { memo, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { safeErrorMessage } from "../../platform/logging/safe-error";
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
    areToolResultsEqual(prev.toolResults, next.toolResults)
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

export const Trace = memo(function Trace({
  compact = false,
  reasoning,
  toolCalls = [],
  toolResults = [],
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
  useEffect(() => setCollapsed(compact || !streaming), [compact, streaming]);
  const reasoningOpen = !collapsed && openSteps.has("reasoning");
  useEffect(() => {
    const node = reasoningTail.current;
    if (thinking && reasoningOpen && normalizedReasoning && node)
      node.scrollTop = node.scrollHeight;
  }, [thinking, reasoningOpen, normalizedReasoning]);
  if (
    !streaming &&
    !runOutcome &&
    !incompleteReason &&
    !traceError &&
    !normalizedReasoning &&
    toolCalls.length === 0
  ) {
    return null;
  }
  const resultByCallId = new Map(
    toolResults.flatMap((message) =>
      message.toolResult ? [[message.toolResult.toolCallId, message] as const] : [],
    ),
  );
  const failureForCall = (call: CanonicalToolCall) => {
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
  const failedCalls = toolCalls.filter((call) => {
    const message = resultByCallId.get(call.id);
    if (message?.toolResult?.status === "completed" && message.status !== "error") return false;
    return (
      message?.toolResult?.status === "failed" ||
      message?.status === "error" ||
      call.status === "failed"
    );
  });
  const uncertainCalls = toolCalls.filter((call) => {
    const message = resultByCallId.get(call.id);
    const result = message?.toolResult;
    const terminalWithoutResult = !streaming && runOutcome !== undefined && !result;
    return (
      result?.status !== "failed" &&
      result?.status !== "completed" &&
      message?.status !== "error" &&
      (call.status === "uncertain" ||
        (terminalWithoutResult && (call.status === "dispatched" || call.status === "acknowledged")))
    );
  });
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
            : failedCalls.length > 0
              ? t("trace.partialFailed")
              : uncertainCalls.length > 0
                ? t("trace.uncertain")
                : `${t("trace.completed")}${runDurationMs === undefined ? "" : ` · ${(runDurationMs / 1000).toFixed(1)}s`}`;
  const failed =
    Boolean(traceError || runOutcome === "error" || runOutcome === "limit" || incompleteReason) ||
    failedCalls.length > 0;
  const firstFailedCall = failedCalls[0] ?? uncertainCalls[0];
  const traceFailureReason =
    runFailureReason || (firstFailedCall ? failureForCall(firstFailedCall) : "");
  const activeSummary = streaming
    ? activity?.phase === "tool" && activity.detail
      ? activity.detail
      : normalizedReasoning
        ? `${isZh ? "思考：" : "Thinking: "}${firstSentence(normalizedReasoning)}`
        : t("trace.waitingModel")
    : undefined;
  const traceSummary = activeSummary
    ? activeSummary
    : traceFailureReason
      ? `${firstFailedCall ? toolSummary(firstFailedCall, undefined, locale).trim() : normalizedReasoning ? (isZh ? "思考过程" : "Reasoning") : isZh ? "生成回答" : "Response"}${isZh ? "：" : ": "}${traceFailureReason}`
      : lastToolCall
        ? toolSummary(lastToolCall, undefined, locale)
        : normalizedReasoning
          ? `${isZh ? "思考：" : "Thinking: "}${firstSentence(normalizedReasoning)}`
          : isZh
            ? "生成回答"
            : "Response";
  const traceMeta = [
    ...(toolCalls.length ? [`${toolCalls.length} 次调用`] : []),
    ...(failedCalls.length ? [`${failedCalls.length} 次失败`] : []),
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
  if (traceFailureReason) {
    compactMain =
      runOutcome === "aborted" ? t("trace.stopped") : `${terminalStatus} · ${traceFailureReason}`;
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
        ? t("trace.readingPage")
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
      compactMain = t("trace.readingPage");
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
    !traceFailureReason &&
    (toolCalls.length
      ? toolCalls.every(
          (call) =>
            call.status === "committed" ||
            resultByCallId.get(call.id)?.toolResult?.status === "completed",
        )
      : Boolean(normalizedReasoning) || !streaming);

  return (
    <div
      className={`wa-execution-trace${compact ? " is-inline" : ""}${collapsed ? " is-collapsed" : ""}`}
    >
      {compact ? (
        <button
          type="button"
          className={`wa-trace-inline-head${traceFailureReason ? " is-error" : ""}`}
          aria-label={collapsed ? "展开执行过程" : "收起执行过程"}
          aria-controls={bodyId}
          aria-expanded={!collapsed}
          onClick={toggleTrace}
        >
          <span className="wa-trace-inline-lead" aria-hidden="true">
            {traceFailureReason ? (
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
            {compactSub ? <span className="wa-trace-inline-sub"> · {compactSub}</span> : null}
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
            {normalizedReasoning ? (
              <div
                className={`wa-execution-trace-step is-reasoning${openSteps.has("reasoning") ? " is-open" : ""}`}
              >
                <button
                  type="button"
                  className="wa-execution-trace-step-toggle"
                  aria-label={`${openSteps.has("reasoning") ? "收起" : "展开"}思考详情`}
                  aria-expanded={openSteps.has("reasoning")}
                  onClick={() => toggleStep("reasoning")}
                >
                  <span className="wa-execution-trace-icon" aria-hidden="true">
                    <Sparkles />
                  </span>
                  <span className="wa-execution-trace-summary" title={normalizedReasoning}>
                    {openSteps.has("reasoning") ? "思考过程" : firstSentence(normalizedReasoning)}
                  </span>
                  {traceDurationMs !== undefined ? (
                    <span className="wa-execution-trace-time">
                      {`${Math.max(0.1, Number((traceDurationMs / 1000).toFixed(1)))}s`}
                    </span>
                  ) : null}
                </button>
                <div
                  ref={reasoningTail}
                  className={`wa-execution-trace-detail${thinking ? " is-live" : ""}`}
                  // While thinking, show the reasoning live (userscript parity); collapsible after.
                  // The streamed text itself stays collapsed unless the user opens it: models often
                  // reason in another language, and an open pane pushed the answer down (WA-024).
                  hidden={!openSteps.has("reasoning")}
                  aria-live={thinking ? "polite" : undefined}
                >
                  {normalizedReasoning}
                </div>
              </div>
            ) : null}
            {toolCalls.map((call) => {
              const resultMessage = resultByCallId.get(call.id);
              const result = resultMessage?.toolResult;
              const open = openSteps.has(call.id);
              const source = result ? toolOutputSourceLabel(result.outputTrust) : "";
              const terminalWithoutResult =
                !streaming && runOutcome !== undefined && !resultMessage;
              const callStatus =
                (result?.status === "completed" && resultMessage?.status !== "error") ||
                call.status === "committed"
                  ? "completed"
                  : result?.status === "failed" ||
                      resultMessage?.status === "error" ||
                      call.status === "failed"
                    ? "failed"
                    : result !== undefined
                      ? "completed"
                      : (call.status === "uncertain" && result === undefined) ||
                          // A stopped run never resolves the call it was holding, so keep showing the
                          // step instead of leaving it "running"/"pending" forever.
                          (terminalWithoutResult &&
                            (call.status === "dispatched" || call.status === "acknowledged"))
                        ? "uncertain"
                        : call.status === "dispatched" || call.status === "acknowledged"
                          ? "running"
                          : call.status === "planned" || call.status === "approved"
                            ? terminalWithoutResult
                              ? "cancelled"
                              : "pending"
                            : streaming
                              ? activity?.phase === "approval"
                                ? "approval"
                                : activity?.phase === "tool"
                                  ? "running"
                                  : "planning"
                              : "unknown";
              const failureReason =
                failureForCall(call) ||
                (callStatus === "uncertain"
                  ? "执行结果未确认，请核验后再操作"
                  : callStatus === "cancelled"
                    ? runOutcome === "aborted"
                      ? "任务已停止，这一步没有执行"
                      : "这一步没有执行"
                    : "");
              const callStatusLabel =
                callStatus === "failed"
                  ? t("trace.stepFailed")
                  : callStatus === "completed"
                    ? t("trace.stepDone")
                    : callStatus === "uncertain"
                      ? t("trace.uncertain")
                      : callStatus === "cancelled"
                        ? t("trace.stepAborted")
                        : callStatus === "running"
                          ? t("trace.stepRunning")
                          : callStatus === "approval"
                            ? t("trace.stepWaitingApproval")
                            : callStatus === "planning"
                              ? t("trace.processing")
                              : callStatus === "pending"
                                ? t("trace.stepQueued")
                                : "";
              const durationMs = result?.durationMs ?? call.durationMs;
              const rawName = call.targetName ?? call.name;
              const localizedName = toolDisplayName(rawName, locale);
              const summaryText = toolSummary(call, toolElementLabel(result?.result), locale);
              const resultSummary =
                callStatus === "completed" ? toolResultSummary(call, result?.result) : undefined;
              const showStepSummary = summaryText !== rawName || Boolean(resultSummary);
              const callStatusText = `${callStatusLabel}${durationMs === undefined ? "" : ` · ${(durationMs / 1000).toFixed(1)}s`}`;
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
                      title={localizedName !== rawName ? `${rawName} · ${localizedName}` : rawName}
                    >
                      {rawName}
                    </span>
                    {showStepSummary ? (
                      <span className="wa-execution-trace-summary">
                        {summaryText !== rawName ? summaryText : null}
                        {resultSummary ? (
                          <span className="wa-execution-trace-result"> → {resultSummary}</span>
                        ) : null}
                      </span>
                    ) : null}
                    <span className="wa-execution-trace-time">{callStatusText}</span>
                  </button>
                  {failureReason ? (
                    <div className="wa-execution-trace-error">
                      {callStatus === "uncertain" ? "结果：" : "原因："}
                      {failureReason}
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
