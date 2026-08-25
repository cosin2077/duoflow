import type { AgentRun, RunEventType } from "@web-assist/contracts";
import { CheckCircle2, CircleAlert, Info, X } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";

export interface PageToast {
  id: string;
  kind: "success" | "error" | "warning" | "info";
  title: string;
}

const activeStatuses = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);

export function pageToastForTransition(
  previous: AgentRun,
  current: AgentRun,
  eventType?: RunEventType,
): PageToast | undefined {
  if (previous.revision >= current.revision) return undefined;
  const id = `${current.id}:${current.status}:${current.revision}`;
  if (eventType === "runtime_recovered") {
    return { id, kind: "info", title: "Agent 任务已恢复" };
  }
  if (previous.status === current.status) return undefined;
  if (previous.status === "paused" && activeStatuses.has(current.status)) {
    return { id, kind: "info", title: "Agent 任务已恢复" };
  }
  switch (current.status) {
    case "completed":
      return { id, kind: "success", title: "Agent 任务已完成" };
    case "failed":
      return { id, kind: "error", title: "Agent 任务失败" };
    case "uncertain":
      return { id, kind: "warning", title: "Agent 任务需要确认" };
    default:
      return undefined;
  }
}

function ToastIcon({ kind }: { kind: PageToast["kind"] }) {
  if (kind === "success") return <CheckCircle2 aria-hidden="true" />;
  if (kind === "info") return <Info aria-hidden="true" />;
  return <CircleAlert aria-hidden="true" />;
}

function PageToastItem({ toast, onDismiss }: { toast: PageToast; onDismiss(id: string): void }) {
  const timer = useRef<number | undefined>(undefined);
  const remaining = useRef(3_000);
  const startedAt = useRef(0);
  const stopTimer = useCallback(() => {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    remaining.current = Math.max(0, remaining.current - (performance.now() - startedAt.current));
  }, []);
  const startTimer = useCallback(() => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    startedAt.current = performance.now();
    timer.current = window.setTimeout(() => onDismiss(toast.id), remaining.current);
  }, [onDismiss, toast.id]);
  useEffect(() => {
    remaining.current = 3_000;
    startTimer();
    return stopTimer;
  }, [startTimer, stopTimer]);

  return (
    <div
      className={`wa-page-toast is-${toast.kind}`}
      role="status"
      onMouseEnter={stopTimer}
      onMouseLeave={startTimer}
    >
      <ToastIcon kind={toast.kind} />
      <strong>{toast.title}</strong>
      <button
        type="button"
        aria-label={`关闭通知：${toast.title}`}
        onClick={() => onDismiss(toast.id)}
      >
        <X aria-hidden="true" />
      </button>
    </div>
  );
}

export function PageToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: readonly PageToast[];
  onDismiss(id: string): void;
}) {
  if (toasts.length === 0) return null;
  return (
    <section className="wa-page-toasts" aria-label="页面通知">
      {toasts.map((toast) => (
        <PageToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </section>
  );
}
