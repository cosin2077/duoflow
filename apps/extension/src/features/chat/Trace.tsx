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
  streaming?: boolean | undefined;
  activity?: ConversationActivityState | undefined;
}

export function Trace({
  reasoning,
  toolCalls = [],
  toolResults = [],
  streaming = false,
  activity,
}: TraceProps) {
  const [collapsed, setCollapsed] = useState(!streaming);
  const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(new Set());
  const bodyId = useId();
  const normalizedReasoning = reasoning?.trim() ?? "";
  useEffect(() => setCollapsed(!streaming), [streaming]);
  if (!streaming && !normalizedReasoning && toolCalls.length === 0) return null;
  const resultByCallId = new Map(
    toolResults.flatMap((message) =>
      message.toolResult ? [[message.toolResult.toolCallId, message.toolResult] as const] : [],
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
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the nested button owns keyboard access while the upstream header remains pointer-clickable. */}
      <div
        className="wa-execution-trace-head"
        onClick={toggleTrace}
      >
        <span className="wa-execution-trace-status">
          {streaming
            ? activity?.phase === "streaming"
              ? "◉ 生成中…"
              : "◉ 正在处理"
            : "✓ 完成"}
        </span>
        <span className="wa-execution-trace-meta">{streaming ? "" : `${toolCalls.length} tools`}</span>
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
          const result = resultByCallId.get(call.id);
          const open = openSteps.has(call.id);
          const source = result ? toolOutputSourceLabel(result.outputTrust) : "";
          return (
            <div className={`wa-execution-trace-step${open ? " is-open" : ""}`} key={call.id}>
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
                <span className="wa-execution-trace-time" />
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
