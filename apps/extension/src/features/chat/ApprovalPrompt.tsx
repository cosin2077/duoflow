import type { ToolCall } from "@web-assist/contracts";
import { AlertTriangle } from "lucide-react";

export function ApprovalPrompt({
  call,
  error,
  onResolve,
}: {
  call: ToolCall;
  error?: string | undefined;
  onResolve(decision: "approve" | "reject"): void;
}) {
  return (
    <section className="wa-approval-prompt" aria-labelledby={`approval-title-${call.id}`}>
      <AlertTriangle aria-hidden="true" />
      <div>
        <h3 id={`approval-title-${call.id}`}>需要批准的操作</h3>
        <strong>{call.name}</strong>
        <p>
          {call.capability.risk} · {call.capability.effect} · 当前 Run 与站点
        </p>
        <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
        {error ? <p role="alert">{error}</p> : null}
        <div className="wa-approval-actions">
          <button type="button" onClick={() => onResolve("reject")}>
            拒绝
          </button>
          <button type="button" onClick={() => onResolve("approve")}>
            批准并继续
          </button>
        </div>
      </div>
    </section>
  );
}
