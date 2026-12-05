import type { SkillRecordingSession } from "../features/skill-recording/types";
import type { SkillRecordingState } from "./skill-recording";

export const SKILL_RECORDING_FINISH_EVENT = "__wa_srf";

export interface SkillRecordingFinishDetail {
  conversationId: string;
  recordingId: string;
  goal: string;
  stepCount: number;
}

export type SkillRecordingBarState = SkillRecordingState | SkillRecordingSession;

export interface SkillRecordingBar {
  readonly root: HTMLElement;
  update(state: SkillRecordingBarState | null): void;
  setLocale?(locale: "zh-CN" | "en"): void;
  dispose(): void;
}

const BAR_ROOT_ID = "webassist-skill-recording-bar";

function barCopy(locale: "zh-CN" | "en") {
  if (locale === "en") {
    return {
      recording: "Teaching",
      paused: "Paused",
      steps: (count: number) => `${count} ${count === 1 ? "step" : "steps"}`,
      pause: "Pause",
      resume: "Resume",
      pauseAria: "Pause teaching",
      resumeAria: "Resume teaching",
      finish: "Finish",
      cancelAria: "Cancel teaching",
      dragTitle: "Drag to reposition",
    };
  }
  return {
    recording: "演示录制中",
    paused: "录制已暂停",
    steps: (count: number) => `已记录 ${count} 步`,
    pause: "暂停",
    resume: "继续",
    pauseAria: "暂停录制",
    resumeAria: "继续录制",
    finish: "完成录制",
    cancelAria: "取消演示录制",
    dragTitle: "拖动调整位置",
  };
}

function barStyleText(): string {
  return `
:host{all:initial!important;display:block!important;position:fixed!important;left:50%!important;bottom:20px!important;transform:translateX(-50%)!important;z-index:2147483644!important;box-sizing:border-box!important;max-width:calc(100vw - 16px)!important;pointer-events:auto!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important}
:host([data-positioned="1"]){left:var(--wa-rec-left)!important;top:var(--wa-rec-top)!important;bottom:auto!important;transform:none!important}
:host([hidden]){display:none!important}
.bar{display:flex!important;align-items:center!important;gap:8px!important;box-sizing:border-box!important;width:max-content!important;max-width:min(560px,calc(100vw - 16px))!important;overflow:hidden!important;padding:6px 8px 6px 10px!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:999px!important;background:rgba(15,23,42,.92)!important;backdrop-filter:blur(12px)!important;color:#f8fafc!important;box-shadow:0 10px 30px rgba(15,23,42,.32),0 1px 3px rgba(15,23,42,.2)!important;font-size:12px!important;line-height:18px!important;white-space:nowrap!important;user-select:none!important;touch-action:none!important;cursor:grab!important;transition:box-shadow 180ms ease,border-color 180ms ease!important}
.bar:active{cursor:grabbing!important}
.bar.pulse{border-color:rgba(129,140,248,.75)!important;box-shadow:0 0 0 4px rgba(99,102,241,.28),0 10px 30px rgba(15,23,42,.32)!important}
.grip{flex:0 0 auto!important;color:rgba(148,163,184,.7)!important;font-size:11px!important;letter-spacing:-1px!important;padding-right:2px!important}
.dot{flex:0 0 auto!important;width:8px!important;height:8px!important;border-radius:50%!important;background:#ef4444!important;box-shadow:0 0 0 3px rgba(239,68,68,.24)!important;animation:wa-rec-pulse 1.2s ease-in-out infinite!important}
.bar[data-status="paused"] .dot{background:#f59e0b!important;box-shadow:0 0 0 3px rgba(245,158,11,.2)!important;animation:none!important}
.label{flex:1 1 auto!important;min-width:0!important;overflow:hidden!important;text-overflow:ellipsis!important;font-weight:500!important;color:#f1f5f9!important}
.actions{display:inline-flex!important;align-items:center!important;gap:6px!important;flex:0 0 auto!important;cursor:default!important}
button{display:inline-flex!important;align-items:center!important;justify-content:center!important;height:26px!important;padding:0 10px!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:999px!important;background:rgba(255,255,255,.08)!important;color:#f8fafc!important;font:500 11.5px/1 sans-serif!important;cursor:pointer!important;transition:background 120ms ease,border-color 120ms ease!important}
button:hover:not(:disabled){background:rgba(255,255,255,.16)!important}
button:disabled{opacity:.45!important;cursor:not-allowed!important}
button:focus-visible{outline:2px solid #93c5fd!important;outline-offset:2px!important}
.finish{border-color:rgba(129,140,248,.55)!important;background:linear-gradient(135deg,#6366f1,#4f46e5)!important;color:#fff!important}
.finish:hover:not(:disabled){background:linear-gradient(135deg,#818cf8,#6366f1)!important}
.cancel{width:26px!important;padding:0!important;border-color:transparent!important;background:transparent!important;color:#94a3b8!important;font-size:15px!important}
.cancel:hover{background:rgba(255,255,255,.12)!important;color:#fff!important}
@keyframes wa-rec-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.55;transform:scale(.88)}}
@media (prefers-reduced-motion:reduce){.dot{animation:none!important}}
  `.trim();
}

export function createSkillRecordingBar<
  T extends SkillRecordingBarState = SkillRecordingState,
>(options: {
  document: Document;
  locale?: "zh-CN" | "en";
  onPause(): void;
  onResume(): void;
  onFinish(state: T): void;
  onCancel(): void;
}): SkillRecordingBar {
  const { document } = options;
  let locale: "zh-CN" | "en" = options.locale ?? "zh-CN";
  let current: SkillRecordingBarState | null = null;
  let lastStepCount = -1;
  let pulseTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const root = document.createElement("div");
  root.id = BAR_ROOT_ID;
  root.dataset.duoflowOwned = "duoflow";
  root.dataset.waOwned = "duoflow";
  root.dataset.duoflowSurface = "skill-recording-bar";
  root.hidden = true;

  const shadow = root.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = barStyleText();

  const bar = document.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-live", "polite");

  const grip = document.createElement("span");
  grip.className = "grip";
  grip.textContent = "⋮⋮";
  grip.setAttribute("aria-hidden", "true");

  const dot = document.createElement("span");
  dot.className = "dot";
  dot.setAttribute("aria-hidden", "true");

  const label = document.createElement("span");
  label.className = "label";

  const actions = document.createElement("div");
  actions.className = "actions";

  const toggleButton = document.createElement("button");
  toggleButton.type = "button";
  toggleButton.className = "toggle";

  const finishButton = document.createElement("button");
  finishButton.type = "button";
  finishButton.className = "finish";

  const cancelButton = document.createElement("button");
  cancelButton.type = "button";
  cancelButton.className = "cancel";
  cancelButton.textContent = "×";

  // Draggable pill support (ignores clicks on action buttons) with viewport clamping.
  const VIEWPORT_MARGIN = 8;
  let dragging = false;
  let hasCustomPosition = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let originLeft = 0;
  let originTop = 0;
  let customLeft = 0;
  let customTop = 0;

  const visibleViewport = () => {
    const view = document.defaultView;
    const clientW = document.documentElement?.clientWidth || 0;
    const clientH = document.documentElement?.clientHeight || 0;
    const innerW = view?.innerWidth || 0;
    const innerH = view?.innerHeight || 0;
    const width = clientW > 0 && innerW > 0 ? Math.min(clientW, innerW) : clientW || innerW || 1280;
    const height = clientH > 0 && innerH > 0 ? Math.min(clientH, innerH) : clientH || innerH || 720;
    return { width: Math.max(1, width), height: Math.max(1, height) };
  };

  const applyClampedPosition = (desiredLeft: number, desiredTop: number) => {
    const { width: vw, height: vh } = visibleViewport();
    const rect = root.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    const elWidth = Math.max(rect.width, barRect.width, root.offsetWidth || 0);
    const elHeight = Math.max(rect.height, barRect.height, root.offsetHeight || 0);
    const maxLeft = Math.max(VIEWPORT_MARGIN, vw - elWidth - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, vh - elHeight - VIEWPORT_MARGIN);
    const nextLeft = Math.min(maxLeft, Math.max(VIEWPORT_MARGIN, desiredLeft));
    const nextTop = Math.min(maxTop, Math.max(VIEWPORT_MARGIN, desiredTop));
    customLeft = nextLeft;
    customTop = nextTop;
    hasCustomPosition = true;
    root.dataset.positioned = "1";
    root.style.setProperty("--wa-rec-left", `${nextLeft}px`);
    root.style.setProperty("--wa-rec-top", `${nextTop}px`);
    root.style.setProperty("left", `${nextLeft}px`, "important");
    root.style.setProperty("top", `${nextTop}px`, "important");
    root.style.setProperty("bottom", "auto", "important");
    root.style.setProperty("transform", "none", "important");
  };

  const clampIfPositioned = () => {
    if (disposed || root.hidden || !hasCustomPosition) return;
    applyClampedPosition(customLeft, customTop);
  };

  let activePointerId: number | undefined;

  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) return;
    applyClampedPosition(
      originLeft + (event.clientX - dragStartX),
      originTop + (event.clientY - dragStartY),
    );
  };

  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    if (activePointerId !== undefined) {
      try {
        bar.releasePointerCapture?.(activePointerId);
      } catch {
        // Ignore when pointer capture was not active.
      }
      activePointerId = undefined;
    }
    const view = document.defaultView;
    view?.removeEventListener("pointermove", onPointerMove);
    view?.removeEventListener("pointerup", onPointerUp);
    view?.removeEventListener("pointercancel", onPointerUp);
    view?.removeEventListener("blur", onPointerUp);
  };

  bar.addEventListener("pointerdown", (event: PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button")) return;
    event.preventDefault();
    const rect = root.getBoundingClientRect();
    dragging = true;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    originLeft = rect.left;
    originTop = rect.top;
    if (typeof event.pointerId === "number") {
      activePointerId = event.pointerId;
      try {
        bar.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic events in tests may not support pointer capture.
      }
    }
    const view = document.defaultView;
    view?.addEventListener("pointermove", onPointerMove);
    view?.addEventListener("pointerup", onPointerUp);
    view?.addEventListener("pointercancel", onPointerUp);
    view?.addEventListener("blur", onPointerUp);
  });

  const viewForResize = document.defaultView;
  viewForResize?.addEventListener("resize", clampIfPositioned);
  viewForResize?.visualViewport?.addEventListener("resize", clampIfPositioned);

  toggleButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!current) return;
    if (current.status === "paused") options.onResume();
    else options.onPause();
  });

  const canFinishState = (state: SkillRecordingBarState | null): boolean => {
    if (!state) return false;
    if (state.steps.length > 0) return true;
    if ("videoActive" in state && (state.videoActive || state.videoMode === "tab_capture")) {
      return true;
    }
    if ("telemetryStats" in state && (state.telemetryStats?.pointerEvents ?? 0) > 0) {
      return true;
    }
    return false;
  };

  finishButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!current || !canFinishState(current)) return;
    options.onFinish(current as T);
  });

  cancelButton.addEventListener("click", (event) => {
    event.stopPropagation();
    options.onCancel();
  });

  actions.append(toggleButton, finishButton, cancelButton);
  bar.append(grip, dot, label, actions);
  shadow.append(style, bar);

  const ensureMounted = () => {
    if (!root.isConnected) (document.documentElement ?? document.body)?.append(root);
  };

  const render = () => {
    if (disposed) return;
    const copy = barCopy(locale);
    finishButton.textContent = copy.finish;
    cancelButton.setAttribute("aria-label", copy.cancelAria);
    cancelButton.title = copy.cancelAria;
    bar.title = copy.dragTitle;

    if (!current || (current.status !== "recording" && current.status !== "paused")) {
      root.hidden = true;
      lastStepCount = -1;
      return;
    }
    ensureMounted();
    root.hidden = false;
    bar.dataset.status = current.status;
    const stepCount = current.steps.length;
    finishButton.disabled = !canFinishState(current);
    if (lastStepCount >= 0 && stepCount > lastStepCount) {
      bar.classList.add("pulse");
      if (pulseTimer) clearTimeout(pulseTimer);
      pulseTimer = setTimeout(() => bar.classList.remove("pulse"), 360);
    }
    lastStepCount = stepCount;

    const prefix = current.status === "paused" ? copy.paused : copy.recording;
    const videoTag =
      "videoMode" in current && current.videoMode === "tab_capture"
        ? locale === "en"
          ? " · Video+DOM"
          : " · 视频+DOM"
        : "";
    const goalSuffix = current.goal.trim() ? ` · ${current.goal.trim().slice(0, 24)}` : "";
    label.textContent = `${prefix}${videoTag} · ${copy.steps(stepCount)}${goalSuffix}`;
    toggleButton.textContent = current.status === "paused" ? copy.resume : copy.pause;
    toggleButton.setAttribute(
      "aria-label",
      current.status === "paused" ? copy.resumeAria : copy.pauseAria,
    );
    clampIfPositioned();
  };

  render();

  return {
    root,
    update(state) {
      current = state;
      render();
    },
    setLocale(nextLocale) {
      locale = nextLocale;
      render();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (pulseTimer) clearTimeout(pulseTimer);
      onPointerUp();
      viewForResize?.removeEventListener("resize", clampIfPositioned);
      viewForResize?.visualViewport?.removeEventListener("resize", clampIfPositioned);
      current = null;
      root.remove();
    },
  };
}
