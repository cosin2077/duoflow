import type { AgentRun, RunEventType } from "@web-assist/contracts";
import { CircleCheck, CircleX, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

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
  description?: string;
  persistent?: boolean;
  durationMs?: number;
  action?: ToastAction;
  count?: number;
}

export type Toast = PageToast;
export type ToastInput = Omit<PageToast, "id"> & { id?: string };
export type ToastPlacement = "sidepanel" | "page" | "page-panel" | "page-mini" | "settings";
/** P3 can share this routing without changing notification ownership/deduplication. */
export function resolvePageToastPlacement(panelOpen: boolean, miniOpen: boolean): ToastPlacement {
  return panelOpen ? "page-panel" : miniOpen ? "page-mini" : "page";
}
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

function toastDuration(toast: Toast): number {
  // A warning carrying an action is a decision request: it must survive until
  // the user acts, so it stays resident like errors and loading rows.
  if (
    toast.persistent ||
    toast.kind === "error" ||
    toast.kind === "loading" ||
    (toast.kind === "warning" && toast.action)
  )
    return 0;
  return Math.max(
    0,
    toast.durationMs ?? (toast.kind === "success" ? 3000 : toast.kind === "warning" ? 6000 : 4000),
  );
}

function ToastProgress({
  duration,
  remaining,
  paused,
  leaving,
}: {
  duration: number;
  remaining: number;
  paused: boolean;
  leaving: boolean;
}) {
  // The animation delay is its starting point. Keep it fixed while the CSS
  // animation pauses; rebasing it on resume makes the bar jump to a new offset.
  const [elapsed] = useState(() => Math.max(0, duration - remaining));
  return (
    <span className="wa-page-toast-progress" aria-hidden="true">
      <i
        style={
          {
            "--wa-toast-duration": `${duration}ms`,
            "--wa-toast-elapsed": `-${elapsed}ms`,
            animationPlayState: paused || leaving ? "paused" : "running",
          } as CSSProperties
        }
      />
    </span>
  );
}

function ToastItem({
  toast,
  onDismiss,
  paused,
  leaving,
  remaining,
  clockRevision,
}: {
  toast: Toast;
  onDismiss(id: string): void;
  paused: boolean;
  leaving: boolean;
  remaining: number;
  clockRevision: number;
}) {
  const duration = toastDuration(toast);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const previous = useRef(toast);
  const [outgoing, setOutgoing] = useState<string>();
  const [updating, setUpdating] = useState(false);
  useEffect(() => {
    if (previous.current === toast) return;
    setOutgoing(previous.current.title);
    previous.current = toast;
    setActionError(undefined);
    setUpdating(true);
    const timeout = window.setTimeout(() => setUpdating(false), 120);
    return () => window.clearTimeout(timeout);
  }, [toast]);
  return (
    <div
      data-toast-id={toast.id}
      data-toast-key={toast.key}
      className={`wa-page-toast is-${toast.kind}${leaving ? " is-leaving" : ""}`}
      role={toast.kind === "error" || toast.kind === "warning" ? "alert" : "status"}
      // role=alert already asserts its own live region; leaving it inheriting the
      // polite viewport would announce the same message twice in some readers.
      aria-live={toast.kind === "error" || toast.kind === "warning" ? "off" : undefined}
      aria-busy={toast.kind === "loading" ? true : undefined}
    >
      <span className={`wa-page-toast-icon${updating ? " is-updating" : ""}`}>
        <ToastIcon kind={toast.kind} />
      </span>
      <div className={`wa-page-toast-copy${updating ? " is-updating" : ""}`}>
        {updating ? (
          <span className="wa-page-toast-previous" aria-hidden="true">
            {outgoing}
          </span>
        ) : null}
        <strong>
          {actionError ?? toast.title}
          {toast.count && toast.count > 1 ? (
            <span className="wa-page-toast-count">×{toast.count}</span>
          ) : null}
        </strong>
        {toast.description ? <small>{toast.description}</small> : null}
      </div>
      <div className="wa-page-toast-controls">
        {toast.action ? (
          <button
            type="button"
            className="wa-page-toast-action"
            disabled={actionPending}
            onClick={() => {
              setActionPending(true);
              setActionError(undefined);
              void Promise.resolve()
                .then(() => toast.action?.onClick())
                .then(() => onDismiss(toast.id))
                .catch((error: unknown) => {
                  setActionPending(false);
                  setActionError(
                    `操作失败：${error instanceof Error ? error.message : "未知错误"}`.slice(
                      0,
                      240,
                    ),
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
      {duration > 0 ? (
        <ToastProgress
          key={clockRevision}
          duration={duration}
          remaining={remaining}
          paused={paused}
          leaving={leaving}
        />
      ) : null}
    </div>
  );
}

function ToastRow({
  leaving,
  reducedMotion,
  onExited,
  children,
}: {
  leaving: boolean;
  reducedMotion: boolean;
  onExited(): void;
  children: ReactNode;
}) {
  const [collapsing, setCollapsing] = useState(false);
  const exitedRef = useRef(onExited);
  exitedRef.current = onExited;
  useEffect(() => {
    if (!leaving) {
      setCollapsing(false);
      return;
    }
    const collapse = window.setTimeout(() => setCollapsing(true), reducedMotion ? 120 : 140);
    const done = window.setTimeout(() => exitedRef.current(), reducedMotion ? 120 : 300);
    return () => {
      window.clearTimeout(collapse);
      window.clearTimeout(done);
    };
  }, [leaving, reducedMotion]);
  return (
    <div className={`wa-page-toast-row${collapsing ? " is-collapsing" : ""}`}>
      <div className="wa-page-toast-row-inner">
        <div className="wa-page-toast-row-content">{children}</div>
      </div>
    </div>
  );
}

export function ToastViewport({
  toasts,
  onDismiss,
  onClear,
  placement = "page",
  clock: sharedClock,
}: {
  toasts: readonly Toast[];
  onDismiss(id: string): void;
  onClear?: () => void;
  placement?: ToastPlacement;
  /** Keep the same clock when moving this viewport between page surfaces. */
  clock?: WeakMap<Toast, number>;
}) {
  const [localClock] = useState(() => new WeakMap<Toast, number>());
  const clock = sharedClock ?? localClock;
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
  );
  const [rows, setRows] = useState(() => toasts.slice(-toastLimit));
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const dismissedRef = useRef(dismissed);
  const toastsRef = useRef(toasts);
  toastsRef.current = toasts;
  const dismissCallback = useRef(onDismiss);
  dismissCallback.current = onDismiss;
  const [clockRevision, setClockRevision] = useState(0);
  const [collapsed, setCollapsed] = useState(Math.max(0, toasts.length - toastLimit));
  const focusOrigin = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLElement>(null);
  const [anchorStyle, setAnchorStyle] = useState<CSSProperties>();
  const mounted = rows.length > 0 || toasts.length > 0;
  // D4's bottom-right stack shares the launcher's default corner. Keep the
  // launcher reachable without changing its persisted drag position.
  // Coupling note: ".wa-fab-anchor" and its "--wa-toast-fab-shift" variable are
  // the contract with the page launcher (PageAgentFab). Renaming either class
  // silently disables the avoidance, so both sides must move together.
  useLayoutEffect(() => {
    if (placement !== "page" || !mounted) return;
    const viewport = viewportRef.current;
    const root = viewport?.getRootNode() as ParentNode | undefined;
    const launcher = root?.querySelector<HTMLElement>(".wa-fab-anchor");
    if (!viewport || !launcher) return;
    const measure = () => {
      if (!launcher.offsetHeight) return;
      const stack = viewport.getBoundingClientRect();
      const fab = launcher.getBoundingClientRect();
      const previousShift =
        Number.parseFloat(launcher.style.getPropertyValue("--wa-toast-fab-shift")) || 0;
      const baseTop = launcher.offsetTop;
      const overlaps =
        stack.left < fab.right &&
        stack.right > fab.left &&
        stack.top < baseTop + fab.height &&
        stack.bottom > baseTop;
      const shift = overlaps ? Math.min(0, Math.max(16, stack.top - 12 - fab.height) - baseTop) : 0;
      if (Math.abs(shift - previousShift) > 0.1)
        launcher.style.setProperty("--wa-toast-fab-shift", `${shift}px`);
    };
    measure();
    const size = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    size?.observe(viewport);
    const position = new MutationObserver(measure);
    position.observe(launcher, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", measure);
    return () => {
      size?.disconnect();
      position.disconnect();
      window.removeEventListener("resize", measure);
      launcher.style.removeProperty("--wa-toast-fab-shift");
    };
  }, [placement, mounted]);
  useLayoutEffect(() => {
    if ((placement !== "page-mini" && placement !== "page-panel") || !mounted) {
      setAnchorStyle(undefined);
      return;
    }
    const viewport = viewportRef.current;
    const root = viewport?.getRootNode() as ParentNode | undefined;
    const anchor = viewport?.parentElement;
    const scope =
      placement === "page-mini"
        ? root?.querySelector(".mini-composer")
        : anchor?.closest(".wa-chat-composer-slot");
    if (!scope || !anchor) return;
    // R8 #1: the expanded answer card lives above the input bar, so the stack must clear the
    // whole HUD footprint. Measure the card's real geometry here (ResizeObserver on both
    // surfaces) instead of reading a CSS variable written by the HUD — a variable written
    // after mount never re-triggers this measure and the first paint keeps the stale anchor.
    const miniCard =
      placement === "page-mini" ? (root?.querySelector(".mini-answer") ?? null) : null;
    const measure = () => {
      const target = placement === "page-mini" ? scope : scope.querySelector(".wa-composer-card");
      const rect = target?.getBoundingClientRect();
      if (!rect?.width || !rect.height) {
        setAnchorStyle(undefined);
        return;
      }
      if (placement === "page-mini") {
        const cardRect = miniCard?.getBoundingClientRect();
        const cardVisible =
          cardRect !== undefined && cardRect !== null && cardRect.width > 0 && cardRect.height > 0;
        const hudTop = cardVisible && cardRect ? Math.min(rect.top, cardRect.top) : rect.top;
        return setAnchorStyle((current) => {
          const next = { bottom: window.innerHeight - hudTop + 8 };
          return current?.bottom === next.bottom ? current : next;
        });
      }
      const next: CSSProperties = (() => {
        const panel = scope.closest<HTMLElement>(".wa-page-panel");
        const bounds = panel?.getBoundingClientRect();
        const scaleX = panel && bounds ? bounds.width / panel.offsetWidth || 1 : 1;
        const scaleY = panel && bounds ? bounds.height / panel.offsetHeight || 1 : 1;
        return {
          left: (rect.left - anchor.getBoundingClientRect().left) / scaleX,
          width: rect.width / scaleX,
          right: "auto",
          bottom: (anchor.getBoundingClientRect().top - rect.top) / scaleY + 4,
        };
      })();
      setAnchorStyle((current) =>
        current?.left === next.left &&
        current?.width === next.width &&
        current?.bottom === next.bottom
          ? current
          : next,
      );
    };
    measure();
    const size = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    size?.observe(scope);
    if (miniCard) size?.observe(miniCard);
    const position = new MutationObserver(measure);
    position.observe(scope, {
      attributes: true,
      attributeFilter: ["style", "hidden"],
      childList: true,
      subtree: true,
    });
    window.addEventListener("resize", measure);
    return () => {
      size?.disconnect();
      position.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [placement, mounted]);
  const visible = toasts.filter((toast) => !dismissed.has(toast.id)).slice(-toastLimit);
  const desiredIds = new Set(visible.map((toast) => toast.id));
  const overflowing = rows.some((row) => !desiredIds.has(row.id));
  // biome-ignore lint/correctness/useExhaustiveDependencies: concurrent exits can change row identity without changing count; refill from current state after each commit.
  useEffect(() => {
    const desired = toasts.filter((toast) => !dismissed.has(toast.id)).slice(-toastLimit);
    setRows((current) => {
      const next = current.map((row) => toasts.find((toast) => toast.id === row.id) ?? row);
      for (const toast of desired) {
        if (next.length >= toastLimit) break;
        if (!next.some((row) => row.id === toast.id)) next.push(toast);
      }
      if (next.every((row) => desired.some((toast) => toast.id === row.id))) {
        next.sort(
          (a, b) =>
            desired.findIndex((toast) => toast.id === a.id) -
            desired.findIndex((toast) => toast.id === b.id),
        );
      }
      return next.length === current.length && next.every((row, index) => row === current[index])
        ? current
        : next;
    });
    // Fold the countdown restart key into this dispatch so a changed toast set
    // costs one commit instead of a second pass of its own.
    if (desired.some((toast) => toastDuration(toast) > 0))
      setClockRevision((current) => current + 1);
  }, [toasts, dismissed, rows]);
  useEffect(() => {
    if (!overflowing)
      setCollapsed(
        Math.max(0, toasts.filter((toast) => !dismissed.has(toast.id)).length - toastLimit),
      );
  }, [toasts, overflowing, dismissed]);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", update);
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const change = () => setReducedMotion(media?.matches ?? false);
    media?.addEventListener("change", change);
    return () => {
      document.removeEventListener("visibilitychange", update);
      media?.removeEventListener("change", change);
    };
  }, []);
  const dismiss = useCallback((id: string) => {
    if (dismissedRef.current.has(id)) return;
    const next = new Set(dismissedRef.current).add(id);
    dismissedRef.current = next;
    setDismissed(next);
    dismissCallback.current(id);
  }, []);
  const paused = hidden || hovered || focused;
  // Hidden overflow rows share the same lifetime as visible rows. The data is
  // removed immediately; row snapshots alone remain for the complete exit.
  useEffect(() => {
    const entries = toasts.filter((toast) => !dismissed.has(toast.id) && toastDuration(toast) > 0);
    for (const toast of entries) {
      if (!clock.has(toast)) clock.set(toast, toastDuration(toast));
    }
    if (paused) return;
    const started = performance.now();
    const timers = entries.map((toast) => ({
      toast,
      remaining: clock.get(toast) ?? toastDuration(toast),
      timer: window.setTimeout(() => dismiss(toast.id), clock.get(toast) ?? toastDuration(toast)),
    }));
    return () => {
      const elapsed = performance.now() - started;
      for (const entry of timers) {
        window.clearTimeout(entry.timer);
        clock.set(entry.toast, Math.max(0, entry.remaining - elapsed));
      }
    };
  }, [toasts, dismissed, paused, clock, dismiss]);
  const finish = (id: string) => {
    const viewport = viewportRef.current;
    const root = viewport?.getRootNode();
    const scope = root instanceof ShadowRoot ? root : document;
    const active = scope.activeElement;
    const activeToast =
      active instanceof Element ? active.closest<HTMLElement>("[data-toast-id]") : null;
    // Never move focus unless the disappearing row actually owns it.
    if (activeToast?.dataset.toastId === id) {
      const neighbor = [
        ...(viewport?.querySelectorAll<HTMLButtonElement>(
          ".wa-page-toast:not(.is-leaving) .wa-page-toast-close",
        ) ?? []),
      ][0];
      const fallback = [
        ...scope.querySelectorAll<HTMLElement>(
          "#wa-agent-composer:not(:disabled), .wa-chat-composer textarea:not(:disabled), .wa-fab:not(:disabled), button:not(:disabled)",
        ),
      ].find((element) => !viewport?.contains(element));
      (
        neighbor ??
        (focusOrigin.current?.isConnected && focusOrigin.current !== document.body
          ? focusOrigin.current
          : fallback)
      )?.focus();
    }
    // The exit is complete, so stop suppressing this id. Callers may reuse a
    // stable id (e.g. settings:invalid) for a later event; keeping the id here
    // would hide that new toast forever. Only drop it when the data layer has
    // already removed it — a still-listed toast must stay suppressed, since
    // self-healing while leaving would render it twice.
    const stillListed = toastsRef.current.some((toast) => toast.id === id);
    if (!stillListed && dismissedRef.current.has(id)) {
      const next = new Set(dismissedRef.current);
      next.delete(id);
      dismissedRef.current = next;
      setDismissed(next);
    }
    setRows((current) => current.filter((row) => row.id !== id));
  };
  const clearAll = () => {
    if (onClear) onClear();
    else for (const toast of toasts) onDismiss(toast.id);
  };
  if (!rows.length && !toasts.length) return null;
  return (
    <section
      ref={viewportRef}
      className={`wa-page-toasts wa-toast-placement-${placement}`}
      style={anchorStyle}
      aria-label="通知"
      aria-live="polite"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          focusOrigin.current =
            event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
        setFocused(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== "Escape") return;
        const latest = [...rows]
          .reverse()
          .find((toast) => !dismissed.has(toast.id) && desiredIds.has(toast.id));
        if (latest) {
          event.preventDefault();
          event.stopPropagation();
          dismiss(latest.id);
        }
      }}
    >
      <ToastSummary
        count={collapsed}
        hiddenToasts={toasts.filter((toast) => !dismissed.has(toast.id)).slice(0, -toastLimit)}
        reducedMotion={reducedMotion}
        onClear={clearAll}
        onDismiss={dismiss}
      />
      {rows.map((toast) => {
        const leaving = dismissed.has(toast.id) || !desiredIds.has(toast.id);
        return (
          <ToastRow
            key={toast.id}
            leaving={leaving}
            reducedMotion={reducedMotion}
            onExited={() => finish(toast.id)}
          >
            <ToastItem
              toast={toast}
              onDismiss={dismiss}
              paused={hidden || hovered || focused}
              leaving={leaving}
              remaining={clock.get(toast) ?? toastDuration(toast)}
              clockRevision={clockRevision}
            />
          </ToastRow>
        );
      })}
    </section>
  );
}

export const PageToastViewport = ToastViewport;

function ToastSummary({
  count,
  hiddenToasts,
  reducedMotion,
  onClear,
  onDismiss,
}: {
  count: number;
  hiddenToasts: readonly Toast[];
  reducedMotion: boolean;
  onClear(): void;
  onDismiss(id: string): void;
}) {
  const [shownCount, setShownCount] = useState(count);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (count > 0) setShownCount(count);
    else setExpanded(false);
  }, [count]);
  if (!shownCount) return null;
  return (
    <ToastRow leaving={count === 0} reducedMotion={reducedMotion} onExited={() => setShownCount(0)}>
      <div className={`wa-page-toast-more${count === 0 ? " is-leaving" : ""}`}>
        <div className="wa-page-toast-more-bar">
          <span>还有 {shownCount} 条通知</span>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "收起" : "查看"}
          </button>
          <button type="button" onClick={onClear}>
            全部清除
          </button>
        </div>
        {expanded && hiddenToasts.length > 0 ? (
          <ul className="wa-page-toast-older" aria-label="较早的通知">
            {hiddenToasts.map((toast) => (
              <li key={toast.id}>
                <span>{toast.title}</span>
                <button
                  type="button"
                  aria-label={`关闭通知：${toast.title}`}
                  onClick={() => onDismiss(toast.id)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ToastRow>
  );
}
