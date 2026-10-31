import type { AgentRun, RunEventType } from "@web-assist/contracts";
import { CircleCheck, CircleX, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

export interface ToastAction {
  label: string;
  onClick(): Promise<void> | void;
}
export type PageToastAction = ToastAction;

export interface PageToast {
  id: string;
  key?: string;
  kind: "success" | "info" | "warning" | "error" | "loading";
  title: string;
  persistent?: boolean;
  durationMs?: number;
  action?: ToastAction;
  count?: number;
}

export type Toast = PageToast;
export type ToastInput = Omit<PageToast, "id"> & { id?: string };
export type ToastPlacement = "sidepanel" | "page" | "settings";
const toastLimit = 3;

export function upsertToast(current: readonly Toast[], input: ToastInput): Toast[] {
  const toast: Toast = { ...input, id: input.id ?? `toast:${crypto.randomUUID()}` };
  const key = toast.key?.trim();
  if (key) {
    const index = current.findIndex((item) => item.key === key);
    if (index >= 0) {
      const next = [...current];
      const existing = next[index];
      if (existing) next[index] = { ...toast, id: existing.id, key };
      return next;
    }
    return [...current, { ...toast, key }];
  }
  const duplicate = [...current]
    .reverse()
    .find((item) => item.kind === toast.kind && item.title === toast.title && !item.key);
  if (duplicate) {
    return [
      ...current.filter((item) => item.id !== duplicate.id),
      { ...toast, id: duplicate.id, count: (duplicate.count ?? 1) + 1 },
    ];
  }
  return [...current, toast];
}

export function dismissToast(current: readonly Toast[], idOrKey: string): Toast[] {
  return current.filter((toast) => toast.id !== idOrKey && toast.key !== idOrKey);
}

export function clearToasts(_current: readonly Toast[]): Toast[] {
  return [];
}

// Compatibility wrappers for existing page/settings call sites.
export const upsertPageToast = upsertToast;
export const dismissPageToast = dismissToast;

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
  if (eventType === "runtime_recovered") return { id, kind: "info", title: "Agent 任务已恢复" };
  if (previous.status === current.status) return undefined;
  if (previous.status === "paused" && activeStatuses.has(current.status))
    return { id, kind: "info", title: "Agent 任务已恢复" };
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

function ToastIcon({ kind }: { kind: Toast["kind"] }) {
  const props = { "aria-hidden": true, size: 16, strokeWidth: 1.75 };
  if (kind === "success") return <CircleCheck {...props} />;
  if (kind === "info") return <Info {...props} />;
  if (kind === "warning") return <TriangleAlert {...props} />;
  if (kind === "loading") return <LoaderCircle {...props} className="wa-toast-spinner" />;
  return <CircleX {...props} />;
}

function ToastItem({
  toast,
  onDismiss,
  paused,
  leaving,
}: {
  toast: Toast;
  onDismiss(id: string): void;
  paused: boolean;
  leaving: boolean;
}) {
  const duration =
    toast.persistent ||
    toast.kind === "error" ||
    toast.kind === "loading" ||
    (toast.kind === "warning" && toast.action)
      ? 0
      : Math.max(
          0,
          toast.durationMs ??
            (toast.kind === "success" ? 3000 : toast.kind === "warning" ? 6000 : 4000),
        );
  const remaining = useRef(duration);
  const started = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const currentTitle = actionError ?? toast.title;
  const [multiline, setMultiline] = useState(false);
  const [updating, setUpdating] = useState(false);
  const titleRef = useRef<HTMLElement>(null);
  const previous = useRef({ kind: toast.kind, title: toast.title });
  const stop = useCallback(() => {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    remaining.current = Math.max(1500, remaining.current - (performance.now() - started.current));
  }, []);
  const start = useCallback(() => {
    if (duration === 0 || paused || timer.current !== undefined) return;
    started.current = performance.now();
    timer.current = window.setTimeout(() => onDismiss(toast.id), remaining.current);
  }, [duration, onDismiss, paused, toast.id]);
  useEffect(() => {
    remaining.current = duration;
    return () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [duration]);
  useEffect(() => {
    if (paused) stop();
    else start();
  }, [paused, start, stop]);
  useEffect(() => {
    const title = titleRef.current;
    if (!title || title.textContent !== currentTitle) return;
    const measure = () => setMultiline(title.clientHeight > 20);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(title);
    return () => observer.disconnect();
  }, [currentTitle]);
  useEffect(() => {
    if (previous.current.kind === toast.kind && previous.current.title === toast.title) return;
    previous.current = { kind: toast.kind, title: toast.title };
    setUpdating(true);
    const timeout = window.setTimeout(() => setUpdating(false), 120);
    return () => window.clearTimeout(timeout);
  }, [toast.kind, toast.title]);
  return (
    <div
      data-toast-id={toast.id}
      className={`wa-page-toast is-${toast.kind}${leaving ? " is-leaving" : ""}${updating ? " is-updating" : ""}${multiline ? " is-multiline" : ""}`}
      role={toast.kind === "error" ? "alert" : "status"}
      aria-live={toast.kind === "error" ? "assertive" : "polite"}
      aria-busy={toast.kind === "loading" ? true : undefined}
      data-toast-key={toast.key}
    >
      <span className="wa-page-toast-icon">
        <ToastIcon kind={toast.kind} />
      </span>
      <div className="wa-page-toast-copy">
        <strong ref={titleRef}>{currentTitle}</strong>
        {toast.count && toast.count > 1 ? (
          <span className="wa-page-toast-count">×{toast.count}</span>
        ) : null}
      </div>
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
        className="wa-page-toast-close"
        aria-label={`关闭通知：${toast.title}`}
        onClick={() => onDismiss(toast.id)}
      >
        <X aria-hidden="true" size={14} />
      </button>
    </div>
  );
}

export function ToastViewport({
  toasts,
  onDismiss,
  onClear,
  placement = "page",
}: {
  toasts: readonly Toast[];
  onDismiss(id: string): void;
  onClear?: () => void;
  placement?: ToastPlacement;
}) {
  const [paused, setPaused] = useState(() => typeof document !== "undefined" && document.hidden);
  const focusOrigin = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLElement>(null);
  const restoreFocus = useCallback(() => {
    const origin = focusOrigin.current;
    if (origin && origin !== document.body && origin.isConnected) {
      origin.focus();
      return;
    }
    const root = viewportRef.current?.getRootNode();
    const scope = root instanceof ShadowRoot ? root : document;
    [
      ...scope.querySelectorAll<HTMLElement>(
        "#wa-agent-composer:not(:disabled), .wa-chat-composer textarea:not(:disabled), .wa-fab:not(:disabled), .wa-settings-header button:not(:disabled), button:not(:disabled)",
      ),
    ]
      .find((element) => !viewportRef.current?.contains(element))
      ?.focus();
  }, []);
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set());
  const dismiss = useCallback(
    (id: string) => {
      if (leavingIds.has(id)) return;
      setLeavingIds((current) => new Set(current).add(id));
      window.setTimeout(() => {
        const active = document.activeElement;
        const activeToast =
          active instanceof Element
            ? active.closest<HTMLElement>(`[data-toast-id="${CSS.escape(id)}"]`)
            : null;
        const rows = [
          ...(activeToast?.parentElement?.parentElement?.parentElement?.querySelectorAll<HTMLElement>(
            ".wa-page-toast-close",
          ) ?? []),
        ];
        const neighbor = rows.find(
          (button) => button.closest("[data-toast-id]")?.getAttribute("data-toast-id") !== id,
        );
        if (neighbor) neighbor.focus();
        else if (activeToast?.contains(active)) restoreFocus();
        onDismiss(id);
      }, 280);
    },
    [leavingIds, onDismiss, restoreFocus],
  );
  const clearAll = useCallback(() => {
    if (onClear) {
      onClear();
      restoreFocus();
      return;
    }
    for (const toast of toasts) dismiss(toast.id);
  }, [dismiss, onClear, restoreFocus, toasts]);
  const visible = toasts.slice(-toastLimit);
  const collapsed = Math.max(0, toasts.length - toastLimit);
  useEffect(() => {
    const update = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    if (!toasts.length) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== "Escape") return;
      const target = event.target;
      if (!(target instanceof Node) || !viewportRef.current?.contains(target)) return;
      if (collapsed > 0) {
        if (!(target instanceof Element) || !target.closest(".wa-page-toast-more")) return;
        clearAll();
        return;
      }
      const targetToast =
        target instanceof Element ? target.closest<HTMLElement>("[data-toast-id]") : null;
      const current =
        toasts.find((toast) => toast.id === targetToast?.dataset.toastId) ??
        toasts[toasts.length - 1];
      if (current) dismiss(current.id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [collapsed, clearAll, dismiss, toasts]);
  if (!toasts.length) return null;
  return (
    <section
      ref={viewportRef}
      className={`wa-page-toasts wa-toast-placement-${placement}`}
      aria-label="通知"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(document.hidden)}
      onFocusCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusOrigin.current =
            event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
        }
        setPaused(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setPaused(document.hidden);
      }}
    >
      {collapsed > 0 ? (
        <div className="wa-page-toast-more">
          <span>还有 {collapsed} 条通知</span>
          <button type="button" onClick={clearAll}>
            全部清除
          </button>
        </div>
      ) : null}
      {visible.map((toast) => (
        <div
          key={toast.id}
          className={`wa-page-toast-row${leavingIds.has(toast.id) ? " is-leaving" : ""}`}
        >
          <div className="wa-page-toast-row-inner">
            <ToastItem
              toast={toast}
              onDismiss={dismiss}
              paused={paused}
              leaving={leavingIds.has(toast.id)}
            />
          </div>
        </div>
      ))}
    </section>
  );
}

export const PageToastViewport = ToastViewport;
