import type {
  CanonicalMessage,
  CanonicalToolCall,
  ConversationActivityState,
} from "@web-assist/contracts";
import { Box, Sparkles } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { firstSentence, toolOutputSourceLabel, toolSummary } from "./tool-presentation";

interface TraceProps {
  reasoning?: string | undefined;
  toolCalls?: CanonicalToolCall[] | undefined;
  toolResults?: CanonicalMessage[] | undefined;
  runOutcome?: CanonicalMessage["runOutcome"] | undefined;
  incompleteReason?: string | undefined;
  streaming?: boolean | undefined;
  activity?: ConversationActivityState | undefined;
}

export function Trace({
  reasoning,
  toolCalls = [],
  toolResults = [],
  runOutcome,
  incompleteReason,
  streaming = false,
  activity,
}: TraceProps) {
  const [collapsed, setCollapsed] = useState(!streaming);
  const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(new Set());
  const bodyId = useId();
  const normalizedReasoning = reasoning?.trim() ?? "";
  const terminalLabel =
    incompleteReason !== undefined
      ? `未完整结束 · ${incompleteReason}`
      : runOutcome === "error"
        ? "执行失败"
        : runOutcome === "aborted"
          ? "已停止"
          : runOutcome === "limit"
            ? "达到执行上限"
            : undefined;
  useEffect(() => setCollapsed(!streaming), [streaming]);
  if (!streaming && !terminalLabel && !normalizedReasoning && toolCalls.length === 0) return null;
  const resultByCallId = new Map(
    toolResults.flatMap((message) =>
      message.toolResult ? [[message.toolResult.toolCallId, message] as const] : [],
    ),
  );
  const toggleStep = (id: string) => {
    setOpenSteps((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleTrace = () => setCollapsed((current) => !current);

  return (
    <div className={`wa-execution-trace${collapsed ? " is-collapsed" : ""}`}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the nested button owns keyboard access while the header remains pointer-clickable. */}
      <div className="wa-execution-trace-head" onClick={toggleTrace}>
        <span className={`wa-execution-trace-status${streaming ? " is-active" : ""}`}>
          {terminalLabel ??
            (streaming
              ? activity?.phase === "streaming"
                ? "◉ 生成中…"
                : activity?.phase === "approval"
                  ? "◉ 等待授权"
                  : activity?.phase === "tool"
                    ? "◉ 执行工具"
                    : "◉ 正在处理"
              : "✓ 完成")}
        </span>
        <span className="wa-execution-trace-meta">
          {streaming ? "" : `${toolCalls.length} tools`}
        </span>
        <button
          type="button"
          className="wa-execution-trace-toggle"
          title="展开/收起执行过程"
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
      <div id={bodyId} className="wa-execution-trace-body" hidden={collapsed}>
        {normalizedReasoning ? (
          <div className={`wa-execution-trace-step${openSteps.has("reasoning") ? " is-open" : ""}`}>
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
              <span className="wa-execution-trace-summary">
                {firstSentence(normalizedReasoning)}
              </span>
            </button>
            <div className="wa-execution-trace-detail" hidden={!openSteps.has("reasoning")}>
              {normalizedReasoning}
            </div>
          </div>
        ) : null}
        {toolCalls.map((call) => {
          const resultMessage = resultByCallId.get(call.id);
          const result = resultMessage?.toolResult;
          const open = openSteps.has(call.id);
          const source = result ? toolOutputSourceLabel(result.outputTrust) : "";
          const callStatus =
            result?.status === "failed" ||
            resultMessage?.status === "error" ||
            call.status === "failed"
              ? "failed"
              : result !== undefined || call.status === "committed"
                ? "completed"
                : call.status === "uncertain"
                  ? "uncertain"
                  : call.status === "dispatched" || call.status === "acknowledged"
                    ? "running"
                    : call.status === "planned" || call.status === "approved"
                      ? "pending"
                      : streaming
                        ? activity?.phase === "approval"
                          ? "approval"
                          : activity?.phase === "tool"
                            ? "running"
                            : "planning"
                        : "unknown";
          const callStatusLabel =
            callStatus === "failed"
              ? "失败"
              : callStatus === "completed"
                ? "完成"
                : callStatus === "uncertain"
                  ? "结果待确认"
                  : callStatus === "running"
                    ? "执行中"
                    : callStatus === "approval"
                      ? "等待授权"
                      : callStatus === "planning"
                        ? "正在规划"
                        : callStatus === "pending"
                          ? "待执行"
                          : "";
          return (
            <div
              className={`wa-execution-trace-step${open ? " is-open" : ""}`}
              data-status={callStatus}
              key={call.id}
            >
              <button
                type="button"
                className="wa-execution-trace-step-toggle"
                aria-label={`${open ? "收起" : "展开"}工具 ${call.name} 详情`}
                aria-expanded={open}
                onClick={() => toggleStep(call.id)}
              >
                <span className="wa-execution-trace-icon" aria-hidden="true">
                  <Box />
                </span>
                <span className="wa-execution-trace-name">{call.name}</span>
                <span className="wa-execution-trace-summary">{toolSummary(call)}</span>
                <span className="wa-execution-trace-time">{callStatusLabel}</span>
              </button>
              <div className="wa-execution-trace-detail" hidden={!open}>
                <div className="wa-execution-trace-label">Input</div>
                <pre className="wa-execution-trace-code">{JSON.stringify(call.arguments)}</pre>
                <div className="wa-execution-trace-label">
                  Output
                  {source ? <span className="wa-tool-source">{source}</span> : null}
                </div>
                <pre className="wa-execution-trace-code">{result?.result ?? ""}</pre>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
