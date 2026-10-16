import type { AgentRun, RunEventType } from "@web-assist/contracts";
import { CheckCircle2, CircleAlert, Info, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

export interface PageToastAction {
  label: string;
  onClick(): Promise<void> | void;
}

export interface PageToast {
  id: string;
  key?: string;
  kind: "success" | "error" | "warning" | "info";
  title: string;
  persistent?: boolean;
  durationMs?: number;
  action?: PageToastAction;
}

const toastLimit = 4;

export function upsertPageToast(current: readonly PageToast[], toast: PageToast): PageToast[] {
  const key = toast.key?.trim();
  const next = key ? current.filter((item) => item.key !== key) : [...current];
  return [...next, { ...toast, ...(key ? { key } : {}) }].slice(-toastLimit);
}

export function dismissPageToast(current: readonly PageToast[], idOrKey: string): PageToast[] {
  return current.filter((toast) => toast.id !== idOrKey && toast.key !== idOrKey);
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
  const durationMs =
    toast.persistent === true
      ? 0
      : Math.max(
          0,
          toast.durationMs ??
            (toast.kind === "error"
              ? 8_000
              : toast.kind === "warning"
                ? 6_000
                : toast.kind === "success"
                  ? 3_000
                  : 4_000),
        );
  const remaining = useRef(durationMs);
  const startedAt = useRef(0);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const stopTimer = useCallback(() => {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    remaining.current = Math.max(0, remaining.current - (performance.now() - startedAt.current));
  }, []);
  const startTimer = useCallback(() => {
    if (durationMs === 0) return;
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    startedAt.current = performance.now();
    timer.current = window.setTimeout(() => onDismiss(toast.id), remaining.current);
  }, [durationMs, onDismiss, toast.id]);
  useEffect(() => {
    remaining.current = durationMs;
    startTimer();
    return stopTimer;
  }, [durationMs, startTimer, stopTimer]);

  return (
    <div
      className={`wa-page-toast is-${toast.kind}`}
      role="status"
      aria-live={toast.kind === "error" ? "assertive" : "polite"}
      data-toast-key={toast.key}
      onMouseEnter={stopTimer}
      onMouseLeave={startTimer}
    >
      <ToastIcon kind={toast.kind} />
      <strong>{actionError ?? toast.title}</strong>
      {toast.action ? (
        <button
          type="button"
          className="wa-page-toast-action"
          disabled={actionPending}
          onClick={() => {
            setActionPending(true);
            setActionError(undefined);
            void Promise.resolve(toast.action?.onClick())
              .then(() => onDismiss(toast.id))
              .catch((error: unknown) => {
                setActionPending(false);
                setActionError(
                  `操作失败：${error instanceof Error ? error.message : "未知错误"}`.slice(0, 240),
                );
              });
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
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
