export interface HumanTakeoverGuard {
  readonly root: HTMLElement;
  setActive(active: boolean): void;
  isPaused(): boolean;
  waitIfPaused(signal?: AbortSignal): Promise<void>;
  previewAction(
    element: Element,
    label: string,
    options?: { durationMs?: number; signal?: AbortSignal },
  ): Promise<boolean>;
  dispose(): void;
}

export interface HumanTakeoverGuardOptions {
  document: Document;
  window?: Window;
  onEmergencyStop?: () => void;
  /** Override trusted-event requirement for deterministic unit tests only. */
  allowUntrustedEventsForTest?: boolean;
  /** Minimum pointer travel in px to treat as deliberate human takeover. */
  moveThresholdPx?: number;
  /** Window in ms for double-Escape emergency stop. */
  doubleEscWindowMs?: number;
}

const GUARD_ROOT_ID = "webassist-human-takeover-guard";
const DUOFLOW_UI_SELECTOR =
  "[data-duoflow-owned], [data-duoflow-root], #webassist-agent-pointer, #duoflow-page-shell-host, #webassist-skill-recording-bar, #webassist-human-takeover-guard, #webassist-coach-overlay";

function isDuoFlowEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  const el = target instanceof Element ? target : target.parentElement;
  return Boolean(el?.closest?.(DUOFLOW_UI_SELECTOR));
}

function prefersReducedMotion(win: Window | null | undefined): boolean {
  try {
    return Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

function guardStyleText(): string {
  return `
:host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483645!important;pointer-events:none!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important}
.ghost-box{position:fixed!important;box-sizing:border-box!important;border:2px dashed #6366f1!important;border-radius:8px!important;background:rgba(99,102,241,.08)!important;box-shadow:0 0 0 3px rgba(56,189,248,.18),0 8px 24px rgba(15,23,42,.18)!important;pointer-events:none!important;opacity:0!important;transition:opacity 120ms ease!important}
.ghost-box.is-shown{opacity:1!important}
.ghost-label{position:absolute!important;left:0!important;top:-30px!important;display:inline-flex!important;align-items:center!important;gap:6px!important;max-width:260px!important;padding:3px 10px!important;border:1px solid rgba(129,140,248,.45)!important;border-radius:999px!important;background:rgba(15,23,42,.94)!important;color:#f8fafc!important;font-size:11.5px!important;font-weight:600!important;line-height:16px!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;box-shadow:0 4px 12px rgba(15,23,42,.28)!important}
.ghost-bar{position:absolute!important;left:2px!important;right:2px!important;bottom:-6px!important;height:3px!important;border-radius:999px!important;background:rgba(148,163,184,.28)!important;overflow:hidden!important}
.ghost-bar-fill{width:100%!important;height:100%!important;border-radius:999px!important;background:linear-gradient(90deg,#38bdf8,#6366f1)!important;transform-origin:left center!important;transform:scaleX(0)!important}
.pill-wrap{position:fixed!important;left:50%!important;bottom:22px!important;transform:translateX(-50%)!important;pointer-events:auto!important;display:none!important}
.pill-wrap.is-shown{display:block!important}
.pill{display:flex!important;align-items:center!important;gap:10px!important;padding:7px 10px 7px 14px!important;border:1px solid rgba(251,191,36,.42)!important;border-radius:999px!important;background:rgba(15,23,42,.95)!important;color:#f8fafc!important;box-shadow:0 12px 32px rgba(15,23,42,.36),0 0 0 1px rgba(255,255,255,.08)!important;font-size:12.5px!important;line-height:18px!important;white-space:nowrap!important;user-select:none!important}
.dot{width:8px!important;height:8px!important;border-radius:50%!important;background:#f59e0b!important;box-shadow:0 0 0 3px rgba(245,158,11,.24)!important;flex:none!important}
.pill-text{font-weight:500!important;color:#f1f5f9!important}
.pill-hint{font-size:11px!important;color:#94a3b8!important}
.pill-actions{display:inline-flex!important;align-items:center!important;gap:6px!important}
button{display:inline-flex!important;align-items:center!important;justify-content:center!important;height:26px!important;padding:0 11px!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:999px!important;background:rgba(255,255,255,.09)!important;color:#f8fafc!important;font:500 11.5px/1 sans-serif!important;cursor:pointer!important;transition:background 120ms ease,border-color 120ms ease!important}
button:hover{background:rgba(255,255,255,.18)!important}
button:focus-visible{outline:2px solid #93c5fd!important;outline-offset:2px!important}
.btn-resume{border-color:rgba(129,140,248,.6)!important;background:linear-gradient(135deg,#6366f1,#4f46e5)!important;color:#fff!important}
.btn-resume:hover{background:linear-gradient(135deg,#818cf8,#6366f1)!important}
.btn-stop{border-color:rgba(248,113,113,.45)!important;color:#fecaca!important}
.btn-stop:hover{background:rgba(239,68,68,.22)!important;color:#fff!important}
.toast{position:fixed!important;left:50%!important;top:18px!important;transform:translateX(-50%)!important;display:none!important;align-items:center!important;gap:8px!important;padding:8px 16px!important;border:1px solid rgba(248,113,113,.45)!important;border-radius:999px!important;background:rgba(15,23,42,.95)!important;color:#fecaca!important;box-shadow:0 10px 28px rgba(15,23,42,.32)!important;font-size:12.5px!important;font-weight:600!important;pointer-events:none!important}
.toast.is-shown{display:inline-flex!important}
  `.trim();
}

export function createHumanTakeoverGuard(options: HumanTakeoverGuardOptions): HumanTakeoverGuard {
  const doc = options.document;
  const win = options.window ?? doc.defaultView ?? window;
  const moveThresholdPx = options.moveThresholdPx ?? 48;
  const doubleEscWindowMs = options.doubleEscWindowMs ?? 600;
  const allowUntrusted = options.allowUntrustedEventsForTest === true;

  let active = false;
  let paused = false;
  let disposed = false;
  let graceUntil = 0;
  let lastEscAt = 0;
  let moveAnchor: { x: number; y: number } | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let activePreviewCancel: (() => void) | undefined;
  const pauseWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();

  const root = doc.createElement("div");
  root.id = GUARD_ROOT_ID;
  root.dataset.duoflowOwned = "duoflow";
  root.dataset.waOwned = "duoflow";
  root.dataset.duoflowSurface = "human-takeover-guard";

  const shadow = root.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = guardStyleText();

  const ghostBox = doc.createElement("div");
  ghostBox.className = "ghost-box";
  const ghostLabel = doc.createElement("div");
  ghostLabel.className = "ghost-label";
  const ghostBar = doc.createElement("div");
  ghostBar.className = "ghost-bar";
  const ghostBarFill = doc.createElement("div");
  ghostBarFill.className = "ghost-bar-fill";
  ghostBar.appendChild(ghostBarFill);
  ghostBox.append(ghostLabel, ghostBar);

  const pillWrap = doc.createElement("div");
  pillWrap.className = "pill-wrap";
  const pill = doc.createElement("div");
  pill.className = "pill";
  pill.setAttribute("role", "status");
  pill.setAttribute("aria-live", "polite");

  const dot = doc.createElement("span");
  dot.className = "dot";
  dot.setAttribute("aria-hidden", "true");

  const pillText = doc.createElement("span");
  pillText.className = "pill-text";
  pillText.textContent = "你已接管页面，自动操作已暂停";

  const pillHint = doc.createElement("span");
  pillHint.className = "pill-hint";
  pillHint.textContent = "双击 Esc 急停";

  const pillActions = doc.createElement("div");
  pillActions.className = "pill-actions";

  const resumeBtn = doc.createElement("button");
  resumeBtn.type = "button";
  resumeBtn.className = "btn-resume";
  resumeBtn.textContent = "继续执行";
  resumeBtn.setAttribute("aria-label", "继续执行自动任务");

  const stopBtn = doc.createElement("button");
  stopBtn.type = "button";
  stopBtn.className = "btn-stop";
  stopBtn.textContent = "停止";
  stopBtn.setAttribute("aria-label", "停止当前自动任务");

  pillActions.append(resumeBtn, stopBtn);
  pill.append(dot, pillText, pillHint, pillActions);
  pillWrap.appendChild(pill);

  const toast = doc.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "alert");

  shadow.append(style, ghostBox, pillWrap, toast);

  const ensureMounted = () => {
    if (disposed || root.isConnected) return;
    (doc.documentElement ?? doc.body)?.appendChild(root);
  };

  const showToast = (message: string) => {
    ensureMounted();
    toast.textContent = message;
    toast.classList.add("is-shown");
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = undefined;
      toast.classList.remove("is-shown");
    }, 2_200);
  };

  const hideGhost = () => {
    ghostBox.classList.remove("is-shown");
    ghostBarFill.style.transition = "none";
    ghostBarFill.style.transform = "scaleX(0)";
  };

  const cancelActivePreview = () => {
    const cancel = activePreviewCancel;
    activePreviewCancel = undefined;
    cancel?.();
    hideGhost();
  };

  const releasePause = (mode: "resume" | "abort") => {
    paused = false;
    moveAnchor = undefined;
    pillWrap.classList.remove("is-shown");
    if (mode === "resume") {
      graceUntil = Date.now() + 1_500;
      for (const waiter of pauseWaiters) waiter.resolve();
    } else {
      const error = new DOMException("用户已急停当前页面任务", "AbortError");
      for (const waiter of pauseWaiters) waiter.reject(error);
    }
    pauseWaiters.clear();
  };

  const triggerPause = () => {
    if (disposed || !active || paused) return;
    if (doc.visibilityState === "hidden") return;
    ensureMounted();
    paused = true;
    cancelActivePreview();
    pillWrap.classList.add("is-shown");
  };

  const triggerEmergencyStop = () => {
    if (disposed) return;
    lastEscAt = 0;
    cancelActivePreview();
    releasePause("abort");
    active = false;
    showToast("已急停当前任务");
    try {
      options.onEmergencyStop?.();
    } catch {
      /* Emergency stop callback must never throw into DOM event loop. */
    }
  };

  resumeBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    releasePause("resume");
  });
  stopBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    triggerEmergencyStop();
  });

  const isEligibleHumanEvent = (event: Event): boolean => {
    if (disposed || !active) return false;
    if (doc.visibilityState === "hidden") return false;
    if (!allowUntrusted && !event.isTrusted) return false;
    if (isDuoFlowEventTarget(event.target)) return false;
    return true;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (disposed || !active || doc.visibilityState === "hidden") return;
    if (!allowUntrusted && !event.isTrusted) return;
    // Cancel any active pre-action ghost preview on the very first Escape
    if (activePreviewCancel) {
      cancelActivePreview();
    }
    const now = Date.now();
    if (lastEscAt > 0 && now - lastEscAt <= doubleEscWindowMs) {
      lastEscAt = 0;
      triggerEmergencyStop();
      return;
    }
    lastEscAt = now;
  };

  const onPointerMove = (event: MouseEvent) => {
    if (!isEligibleHumanEvent(event) || paused || Date.now() < graceUntil) return;
    if (!moveAnchor) {
      moveAnchor = { x: event.clientX, y: event.clientY };
      return;
    }
    const dx = event.clientX - moveAnchor.x;
    const dy = event.clientY - moveAnchor.y;
    if (Math.hypot(dx, dy) >= moveThresholdPx) {
      triggerPause();
    }
  };

  const onDirectHumanInput = (event: Event) => {
    if (!isEligibleHumanEvent(event) || paused || Date.now() < graceUntil) return;
    triggerPause();
  };

  win.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  win.addEventListener("mousemove", onPointerMove, { capture: true, passive: true });
  win.addEventListener("pointerdown", onDirectHumanInput, true);
  win.addEventListener("wheel", onDirectHumanInput, { capture: true, passive: true });

  return {
    root,
    setActive(nextActive) {
      if (disposed) return;
      active = nextActive;
      if (!nextActive) {
        lastEscAt = 0;
        moveAnchor = undefined;
        cancelActivePreview();
        if (paused) releasePause("resume");
      } else {
        moveAnchor = undefined;
      }
    },
    isPaused() {
      return paused;
    },
    async waitIfPaused(signal) {
      if (disposed || !paused || doc.visibilityState === "hidden") return;
      if (signal?.aborted) {
        throw new DOMException("Operation aborted", "AbortError");
      }
      await new Promise<void>((resolve, reject) => {
        const entry = {
          resolve: () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          },
          reject: (error: Error) => {
            signal?.removeEventListener("abort", onAbort);
            reject(error);
          },
        };
        const onAbort = () => {
          pauseWaiters.delete(entry);
          reject(new DOMException("Operation aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        pauseWaiters.add(entry);
      });
    },
    async previewAction(element, label, previewOptions) {
      if (disposed || !active || doc.visibilityState === "hidden") return true;
      if (paused) {
        await this.waitIfPaused(previewOptions?.signal);
      }
      const durationMs = prefersReducedMotion(win) ? 0 : (previewOptions?.durationMs ?? 600);
      if (durationMs <= 0) return true;
      if (previewOptions?.signal?.aborted) return false;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return true;

      ensureMounted();
      cancelActivePreview();

      const pad = 4;
      const left = Math.max(2, rect.left - pad);
      const top = Math.max(2, rect.top - pad);
      ghostBox.style.left = `${Math.round(left)}px`;
      ghostBox.style.top = `${Math.round(top)}px`;
      ghostBox.style.width = `${Math.max(12, Math.round(rect.width + pad * 2))}px`;
      ghostBox.style.height = `${Math.max(12, Math.round(rect.height + pad * 2))}px`;
      ghostLabel.textContent = `即将${label}`;
      ghostLabel.style.top = top < 36 ? `${Math.round(rect.height + pad * 2 + 8)}px` : "-30px";
      ghostBarFill.style.transition = "none";
      ghostBarFill.style.transform = "scaleX(0)";
      ghostBox.classList.add("is-shown");
      // Force layout before animating progress bar
      void ghostBarFill.getBoundingClientRect();
      ghostBarFill.style.transition = `transform ${durationMs}ms linear`;
      ghostBarFill.style.transform = "scaleX(1)";

      return await new Promise<boolean>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (proceed: boolean) => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          previewOptions?.signal?.removeEventListener("abort", onAbort);
          if (activePreviewCancel === cancel) activePreviewCancel = undefined;
          hideGhost();
          resolve(proceed);
        };
        const cancel = () => finish(false);
        const onAbort = () => finish(false);
        activePreviewCancel = cancel;
        previewOptions?.signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => finish(true), durationMs);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      active = false;
      cancelActivePreview();
      releasePause("abort");
      if (toastTimer !== undefined) clearTimeout(toastTimer);
      win.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("pointermove", onPointerMove, true);
      win.removeEventListener("mousemove", onPointerMove, true);
      win.removeEventListener("pointerdown", onDirectHumanInput, true);
      win.removeEventListener("wheel", onDirectHumanInput, true);
      root.remove();
    },
  };
}
