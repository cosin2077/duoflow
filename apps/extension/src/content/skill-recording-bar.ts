import type { SkillRecordingState } from "./skill-recording";

export const SKILL_RECORDING_FINISH_EVENT = "web-assist:skill-recording-finish";

export interface SkillRecordingFinishDetail {
  conversationId: string;
  recordingId: string;
  goal: string;
  stepCount: number;
}

export interface SkillRecordingBar {
  readonly root: HTMLElement;
  update(state: SkillRecordingState | null): void;
  dispose(): void;
}

const BAR_ROOT_ID = "webassist-skill-recording-bar";

function barStyleText(): string {
  return `
:host{position:fixed!important;left:50%!important;bottom:20px!important;transform:translateX(-50%)!important;z-index:2147483644!important;pointer-events:auto!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important}
:host([hidden]){display:none!important}
.bar{display:flex!important;align-items:center!important;gap:8px!important;max-width:min(540px,calc(100vw - 24px))!important;padding:6px 8px 6px 12px!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:999px!important;background:rgba(20,22,34,.9)!important;backdrop-filter:blur(12px)!important;color:#f8fafc!important;box-shadow:0 8px 28px rgba(15,23,42,.28),0 1px 3px rgba(15,23,42,.18)!important;font-size:12px!important;line-height:18px!important;white-space:nowrap!important}
.dot{flex:0 0 auto!important;width:8px!important;height:8px!important;border-radius:50%!important;background:#ef4444!important;box-shadow:0 0 0 3px rgba(239,68,68,.24)!important;animation:wa-rec-pulse 1.2s ease-in-out infinite!important}
.bar[data-status="paused"] .dot{background:#f59e0b!important;box-shadow:0 0 0 3px rgba(245,158,11,.2)!important;animation:none!important}
.label{flex:1 1 auto!important;min-width:0!important;overflow:hidden!important;text-overflow:ellipsis!important;font-weight:500!important;color:#f1f5f9!important}
.actions{display:inline-flex!important;align-items:center!important;gap:6px!important;flex:0 0 auto!important}
button{display:inline-flex!important;align-items:center!important;justify-content:center!important;height:26px!important;padding:0 10px!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:999px!important;background:rgba(255,255,255,.08)!important;color:#f8fafc!important;font:500 11.5px/1 sans-serif!important;cursor:pointer!important;transition:background 120ms ease,border-color 120ms ease!important}
button:hover{background:rgba(255,255,255,.16)!important}
button:focus-visible{outline:2px solid #93c5fd!important;outline-offset:2px!important}
.finish{border-color:rgba(129,140,248,.55)!important;background:linear-gradient(135deg,#6366f1,#4f46e5)!important;color:#fff!important}
.finish:hover{background:linear-gradient(135deg,#818cf8,#6366f1)!important}
.cancel{width:26px!important;padding:0!important;border-color:transparent!important;background:transparent!important;color:#94a3b8!important;font-size:15px!important}
.cancel:hover{background:rgba(255,255,255,.12)!important;color:#fff!important}
@keyframes wa-rec-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.55;transform:scale(.88)}}
@media (prefers-reduced-motion:reduce){.dot{animation:none!important}}
  `.trim();
}

export function createSkillRecordingBar(options: {
  document: Document;
  onPause(): void;
  onResume(): void;
  onFinish(state: SkillRecordingState): void;
  onCancel(): void;
}): SkillRecordingBar {
  const { document } = options;
  let current: SkillRecordingState | null = null;
  let disposed = false;

  const root = document.createElement("div");
  root.id = BAR_ROOT_ID;
  root.dataset.webAssistOwned = "web-assist";
  root.dataset.waOwned = "web-assist";
  root.dataset.webAssistSurface = "skill-recording-bar";
  root.hidden = true;

  const shadow = root.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = barStyleText();

  const bar = document.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-live", "polite");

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
  finishButton.textContent = "完成并生成 Skill";

  const cancelButton = document.createElement("button");
  cancelButton.type = "button";
  cancelButton.className = "cancel";
  cancelButton.textContent = "×";
  cancelButton.setAttribute("aria-label", "取消演示录制");
  cancelButton.title = "取消演示录制";

  toggleButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!current) return;
    if (current.status === "paused") options.onResume();
    else options.onPause();
  });

  finishButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!current) return;
    options.onFinish(current);
  });

  cancelButton.addEventListener("click", (event) => {
    event.stopPropagation();
    options.onCancel();
  });

  actions.append(toggleButton, finishButton, cancelButton);
  bar.append(dot, label, actions);
  shadow.append(style, bar);

  const ensureMounted = () => {
    if (!root.isConnected) (document.documentElement ?? document.body)?.append(root);
  };

  return {
    root,
    update(state) {
      if (disposed) return;
      current = state;
      if (!state || (state.status !== "recording" && state.status !== "paused")) {
        root.hidden = true;
        return;
      }
      ensureMounted();
      root.hidden = false;
      bar.dataset.status = state.status;
      const stepCount = state.steps.length;
      const prefix = state.status === "paused" ? "录制已暂停" : "演示录制中";
      const goalSuffix = state.goal.trim() ? ` · ${state.goal.trim().slice(0, 24)}` : "";
      label.textContent = `${prefix} · 已记录 ${stepCount} 步${goalSuffix}`;
      toggleButton.textContent = state.status === "paused" ? "继续" : "暂停";
      toggleButton.setAttribute("aria-label", state.status === "paused" ? "继续录制" : "暂停录制");
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      current = null;
      root.remove();
    },
  };
}
