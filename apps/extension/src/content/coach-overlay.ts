export const COACH_STEP_EXECUTE_EVENT = "__wa_coach_exec";

export interface CoachStepExecuteDetail {
  stepNumber: number;
  idx: number;
  label: string;
  note: string;
}

export interface CoachOverlayStep {
  number: number;
  idx: number;
  element: Element;
  label: string;
  note: string;
  allowExecute: boolean;
}

export interface CoachOverlay {
  readonly root: HTMLElement;
  show(steps: readonly CoachOverlayStep[], title?: string): { shown: number };
  clear(): { cleared: boolean };
  dispose(): void;
}

const COACH_ROOT_ID = "webassist-coach-overlay";

function coachStyleText(): string {
  return `
:host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483644!important;pointer-events:none!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important}
.rings{position:fixed!important;inset:0!important;pointer-events:none!important}
.ring{position:fixed!important;box-sizing:border-box!important;border:2.5px solid #6366f1!important;border-radius:8px!important;background:rgba(99,102,241,.07)!important;box-shadow:0 0 0 3px rgba(56,189,248,.22),0 6px 20px rgba(15,23,42,.18)!important;pointer-events:none!important}
.ring-badge{position:absolute!important;left:-11px!important;top:-11px!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;min-width:22px!important;height:22px!important;padding:0 5px!important;border:2px solid #fff!important;border-radius:999px!important;background:linear-gradient(135deg,#6366f1,#4f46e5)!important;color:#fff!important;font-size:11.5px!important;font-weight:700!important;line-height:1!important;box-shadow:0 3px 8px rgba(15,23,42,.3)!important}
.ring-tag{position:absolute!important;left:16px!important;top:-12px!important;max-width:220px!important;padding:2px 8px!important;border-radius:6px!important;background:rgba(15,23,42,.92)!important;color:#f8fafc!important;font-size:11px!important;font-weight:600!important;line-height:16px!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;box-shadow:0 4px 12px rgba(15,23,42,.24)!important}
.card{position:fixed!important;right:18px!important;bottom:20px!important;width:min(340px,calc(100vw - 32px))!important;max-height:min(62vh,460px)!important;display:none!important;flex-direction:column!important;border:1px solid rgba(148,163,184,.26)!important;border-radius:14px!important;background:rgba(15,23,42,.94)!important;color:#f8fafc!important;box-shadow:0 16px 40px rgba(15,23,42,.4)!important;pointer-events:auto!important;overflow:hidden!important}
.card.is-shown{display:flex!important}
.card-header{display:flex!important;align-items:center!important;justify-content:space-between!important;gap:8px!important;padding:10px 12px!important;border-bottom:1px solid rgba(148,163,184,.18)!important}
.card-title{font-size:13px!important;font-weight:600!important;color:#f8fafc!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}
.close-btn{display:inline-flex!important;align-items:center!important;justify-content:center!important;height:24px!important;padding:0 9px!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:999px!important;background:rgba(255,255,255,.08)!important;color:#cbd5e1!important;font:500 11px/1 sans-serif!important;cursor:pointer!important}
.close-btn:hover{background:rgba(255,255,255,.16)!important;color:#fff!important}
.close-btn:focus-visible{outline:2px solid #93c5fd!important;outline-offset:2px!important}
.steps{display:flex!important;flex-direction:column!important;gap:8px!important;padding:10px 12px!important;overflow-y:auto!important}
.step{display:flex!important;flex-direction:column!important;gap:6px!important;padding:8px 10px!important;border:1px solid rgba(148,163,184,.18)!important;border-radius:10px!important;background:rgba(30,41,59,.72)!important}
.step-head{display:flex!important;align-items:center!important;gap:8px!important;cursor:pointer!important}
.step-num{display:inline-flex!important;align-items:center!important;justify-content:center!important;width:20px!important;height:20px!important;border-radius:999px!important;background:#6366f1!important;color:#fff!important;font-size:11px!important;font-weight:700!important;flex:none!important}
.step-label{font-size:12.5px!important;font-weight:600!important;color:#f1f5f9!important;flex:1 1 auto!important}
.step-note{font-size:12px!important;line-height:1.45!important;color:#cbd5e1!important;padding-left:28px!important}
.step-footer{display:flex!important;justify-content:flex-end!important;gap:6px!important;padding-left:28px!important}
.exec-btn{display:inline-flex!important;align-items:center!important;justify-content:center!important;height:24px!important;padding:0 10px!important;border:1px solid rgba(129,140,248,.55)!important;border-radius:999px!important;background:linear-gradient(135deg,#6366f1,#4f46e5)!important;color:#fff!important;font:500 11px/1 sans-serif!important;cursor:pointer!important}
.exec-btn:hover{background:linear-gradient(135deg,#818cf8,#6366f1)!important}
.exec-btn:focus-visible{outline:2px solid #93c5fd!important;outline-offset:2px!important}
.locate-btn{display:inline-flex!important;align-items:center!important;justify-content:center!important;height:24px!important;padding:0 9px!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:999px!important;background:rgba(255,255,255,.07)!important;color:#e2e8f0!important;font:500 11px/1 sans-serif!important;cursor:pointer!important}
.locate-btn:hover{background:rgba(255,255,255,.16)!important}
.locate-btn:focus-visible{outline:2px solid #93c5fd!important;outline-offset:2px!important}
  `.trim();
}

export function createCoachOverlay(options: { document: Document; window?: Window }): CoachOverlay {
  const doc = options.document;
  const win = options.window ?? doc.defaultView ?? window;
  let activeSteps: CoachOverlayStep[] = [];
  let ringNodes: Array<{ step: CoachOverlayStep; ring: HTMLElement }> = [];
  let rafId: number | undefined;
  let disposed = false;

  const root = doc.createElement("div");
  root.id = COACH_ROOT_ID;
  root.dataset.duoflowOwned = "duoflow";
  root.dataset.waOwned = "duoflow";
  root.dataset.duoflowSurface = "coach-overlay";

  const shadow = root.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = coachStyleText();

  const ringsContainer = doc.createElement("div");
  ringsContainer.className = "rings";

  const card = doc.createElement("div");
  card.className = "card";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", "页面操作指引");

  const header = doc.createElement("div");
  header.className = "card-header";
  const titleEl = doc.createElement("div");
  titleEl.className = "card-title";
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "close-btn";
  closeBtn.textContent = "关闭指引";
  closeBtn.setAttribute("aria-label", "关闭页面操作指引");
  header.append(titleEl, closeBtn);

  const stepsList = doc.createElement("div");
  stepsList.className = "steps";

  card.append(header, stepsList);
  shadow.append(style, ringsContainer, card);

  const syncRingPositions = () => {
    rafId = undefined;
    if (disposed || ringNodes.length === 0) return;
    const vw = win.innerWidth || 1024;
    const vh = win.innerHeight || 768;
    for (const { step, ring } of ringNodes) {
      if (!step.element.isConnected) {
        ring.style.display = "none";
        continue;
      }
      const rect = step.element.getBoundingClientRect();
      const offscreen =
        (rect.width <= 0 && rect.height <= 0) ||
        rect.bottom < 0 ||
        rect.top > vh ||
        rect.right < 0 ||
        rect.left > vw;
      if (offscreen) {
        ring.style.display = "none";
        continue;
      }
      const pad = 4;
      ring.style.display = "block";
      ring.style.left = `${Math.round(rect.left - pad)}px`;
      ring.style.top = `${Math.round(rect.top - pad)}px`;
      ring.style.width = `${Math.max(16, Math.round(rect.width + pad * 2))}px`;
      ring.style.height = `${Math.max(16, Math.round(rect.height + pad * 2))}px`;
    }
  };

  const scheduleSync = () => {
    if (disposed || ringNodes.length === 0 || rafId !== undefined) return;
    if (typeof win.requestAnimationFrame === "function") {
      rafId = win.requestAnimationFrame(syncRingPositions);
    } else {
      syncRingPositions();
    }
  };

  const clear = (): { cleared: boolean } => {
    const hadSteps = activeSteps.length > 0;
    activeSteps = [];
    ringNodes = [];
    if (rafId !== undefined && typeof win.cancelAnimationFrame === "function") {
      win.cancelAnimationFrame(rafId);
      rafId = undefined;
    }
    ringsContainer.replaceChildren();
    stepsList.replaceChildren();
    card.classList.remove("is-shown");
    return { cleared: hadSteps };
  };

  closeBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    clear();
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && activeSteps.length > 0) {
      clear();
    }
  };

  win.addEventListener("scroll", scheduleSync, { capture: true, passive: true });
  win.addEventListener("resize", scheduleSync, { passive: true });
  win.addEventListener("keydown", onKeyDown, true);

  return {
    root,
    show(steps, title) {
      if (disposed) return { shown: 0 };
      clear();
      if (steps.length === 0) return { shown: 0 };
      if (!root.isConnected) {
        (doc.documentElement ?? doc.body)?.appendChild(root);
      }
      activeSteps = [...steps];
      titleEl.textContent = title?.trim() || "页面操作指路";

      for (const step of activeSteps) {
        const ring = doc.createElement("div");
        ring.className = "ring";
        const badge = doc.createElement("span");
        badge.className = "ring-badge";
        badge.textContent = String(step.number);
        const tag = doc.createElement("span");
        tag.className = "ring-tag";
        tag.textContent = step.label;
        ring.append(badge, tag);
        ringsContainer.appendChild(ring);
        ringNodes.push({ step, ring });

        const item = doc.createElement("div");
        item.className = "step";

        const head = doc.createElement("div");
        head.className = "step-head";
        const num = doc.createElement("span");
        num.className = "step-num";
        num.textContent = String(step.number);
        const label = doc.createElement("span");
        label.className = "step-label";
        label.textContent = step.label;
        head.append(num, label);

        const locateStep = () => {
          if (step.element.isConnected && typeof step.element.scrollIntoView === "function") {
            step.element.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
            scheduleSync();
          }
        };
        head.addEventListener("click", locateStep);

        const note = doc.createElement("div");
        note.className = "step-note";
        note.textContent = step.note;

        const footer = doc.createElement("div");
        footer.className = "step-footer";

        const locateBtn = doc.createElement("button");
        locateBtn.type = "button";
        locateBtn.className = "locate-btn";
        locateBtn.textContent = "定位";
        locateBtn.setAttribute("aria-label", `定位第 ${step.number} 步：${step.label}`);
        locateBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          locateStep();
        });
        footer.appendChild(locateBtn);

        if (step.allowExecute) {
          const execBtn = doc.createElement("button");
          execBtn.type = "button";
          execBtn.className = "exec-btn";
          execBtn.textContent = "帮我执行这一步";
          execBtn.setAttribute("aria-label", `帮我执行第 ${step.number} 步：${step.label}`);
          execBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            const detail: CoachStepExecuteDetail = {
              stepNumber: step.number,
              idx: step.idx,
              label: step.label,
              note: step.note,
            };
            win.dispatchEvent(new CustomEvent(COACH_STEP_EXECUTE_EVENT, { detail }));
          });
          footer.appendChild(execBtn);
        }

        item.append(head, note, footer);
        stepsList.appendChild(item);
      }

      card.classList.add("is-shown");
      syncRingPositions();
      return { shown: activeSteps.length };
    },
    clear,
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
      win.removeEventListener("scroll", scheduleSync, true);
      win.removeEventListener("resize", scheduleSync);
      win.removeEventListener("keydown", onKeyDown, true);
      root.remove();
    },
  };
}
