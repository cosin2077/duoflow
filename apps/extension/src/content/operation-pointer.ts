import type { OperationPointerActivity } from "../features/agent/operation-pointer-state";
export interface AgentOperationPointer {
  readonly root: HTMLElement;
  readonly reducedMotion: boolean;
  initialize(): boolean;
  setAgentActivity(activity: OperationPointerActivity): void;
  cancelTemporaryClose(): void;
  setEnabled(enabled: boolean): void;
  setPace(pace: "normal" | "demo"): void;
  moveTo(x: number, y: number): boolean;
  highlightElement(element: Element, action?: string): boolean;
  showForElement(element: Element, action?: string): boolean;
  pulse(): void;
  hideSoon(delayMs?: number): void;
  hideNow(): void;
  dispose(): void;
}

export interface OperationPointerOptions {
  onPause?: () => void;
  onHideCommit?: () => Promise<boolean>;
  onActivity?: (data: { kind: string; x: number; y: number }) => void;
  document?: Document;
  window?: Window;
  enabled?: boolean;
  reducedMotion?: boolean;
  pace?: "normal" | "demo";
}

const POINTER_STYLE_ID = "webassist-agent-pointer-style";
const POINTER_ROOT_ID = "webassist-agent-pointer";
const POINTER_POSITION_KEY = "wa_agent_operation_pointer_position_v1";
const POINTER_DEFAULT_POSITION = Object.freeze({ x: 24, y: 24 });

function finitePoint(value: number): boolean {
  return Number.isFinite(value);
}

function clampPosition(x: number, y: number, window: Window): { x: number; y: number } {
  const width = Math.max(
    1,
    Number(window.innerWidth) || Number(window.document.documentElement?.clientWidth) || 1024,
  );
  const height = Math.max(
    1,
    Number(window.innerHeight) || Number(window.document.documentElement?.clientHeight) || 768,
  );
  return {
    x: Math.min(width, Math.max(0, Number(x))),
    y: Math.min(height, Math.max(0, Number(y))),
  };
}

function readPosition(window: Window): { x: number; y: number } | undefined {
  try {
    const raw = window.sessionStorage?.getItem(POINTER_POSITION_KEY);
    if (!raw) return undefined;
    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== "object" ||
      value === null ||
      !("x" in value) ||
      !("y" in value) ||
      !finitePoint(Number(value.x)) ||
      !finitePoint(Number(value.y))
    ) {
      return undefined;
    }
    return clampPosition(Number(value.x), Number(value.y), window);
  } catch {
    return undefined;
  }
}

function savePosition(x: number, y: number, window: Window): void {
  try {
    window.sessionStorage?.setItem(
      POINTER_POSITION_KEY,
      JSON.stringify(clampPosition(x, y, window)),
    );
  } catch {
    // Storage can be unavailable on opaque pages; the visual pointer still works.
  }
}

function styleText(): string {
  return `

.wa-agent-operation-pointer__status{position:absolute!important;display:flex!important;align-items:center!important;gap:6px!important;max-width:260px!important;box-sizing:border-box!important;padding:5px 7px!important;border:1px solid #e2e8f0!important;border-radius:8px!important;background:#fff!important;color:#0f172a!important;font:12px/1.35 system-ui,sans-serif!important;white-space:nowrap!important;pointer-events:auto!important;box-shadow:0 3px 10px #0f172a30!important}
.wa-agent-operation-pointer__status-text{min-width:0!important;overflow:hidden!important;text-overflow:ellipsis!important}
.wa-agent-operation-pointer__agent{display:grid!important;place-items:center!important;flex-shrink:0!important;background:#6366f1!important;color:white!important;font:700 9px/1 system-ui!important;width:20px!important;height:20px!important;border-radius:5px!important}
button{all:initial!important;display:grid!important;place-items:center!important;box-sizing:border-box!important;min-width:28px!important;min-height:28px!important;border-radius:5px!important;color:#475569!important;font:14px/1 system-ui!important;cursor:pointer!important;flex-shrink:0!important}button:hover{background:#eef2ff!important}button:focus-visible{outline:2px solid #6366f1!important}button[hidden]{display:none!important}button:disabled{opacity:.5!important;cursor:default!important}
:host([data-agent-phase=completed]) .wa-agent-operation-pointer__agent{background:#16a34a!important}
:host([data-agent-phase=failed]) .wa-agent-operation-pointer__agent{background:#dc2626!important}
:host([data-agent-phase=aborted]) .wa-agent-operation-pointer__agent,:host([data-agent-phase=stopping]) .wa-agent-operation-pointer__agent{background:#d97706!important}
.wa-agent-operation-pointer__cursor{position:absolute!important;left:0!important;top:0!important;width:44px!important;height:44px!important;transform-origin:3px 3px!important;will-change:transform!important;transition:transform var(--wa-pointer-move-duration,120ms) cubic-bezier(.16,1,.3,1)!important}
.wa-agent-operation-pointer__icon{display:block!important;width:44px!important;height:44px!important;overflow:visible!important;filter:drop-shadow(0 2px 3px rgba(15,23,42,.38))!important}
.wa-agent-operation-pointer__ring{position:absolute!important;left:-13px!important;top:-15px!important;width:36px!important;height:36px!important;border:2px solid #6366f1!important;border-radius:50%!important;opacity:0!important;transform:scale(.2)!important;transform-origin:center!important}
.wa-agent-operation-pointer__highlight{position:absolute!important;inset:0!important;pointer-events:none!important;overflow:visible!important}
.wa-agent-operation-pointer__highlight-rect{position:absolute!important;box-sizing:border-box!important;pointer-events:none!important;border:2px solid rgba(99,102,241,.96)!important;border-radius:6px!important;background:rgba(99,102,241,.10)!important;opacity:0!important;transform:scale(.985)!important;transform-origin:center!important;transition:opacity 160ms cubic-bezier(.16,1,.3,1),transform 180ms cubic-bezier(.16,1,.3,1)!important}
.wa-agent-operation-pointer__highlight.is-active .wa-agent-operation-pointer__highlight-rect{opacity:1!important;transform:scale(1)!important}
.wa-agent-operation-pointer__highlight.is-fading .wa-agent-operation-pointer__highlight-rect{opacity:0!important;transform:scale(.995)!important}
:host(.is-clicking) .wa-agent-operation-pointer__ring{animation:wa-agent-operation-pointer-ripple 360ms cubic-bezier(.16,1,.3,1) forwards!important}
@keyframes wa-agent-operation-pointer-ripple{0%{opacity:.78!important;transform:scale(.2)!important}100%{opacity:0!important;transform:scale(1.9)!important}}
@media (prefers-reduced-motion:reduce){.wa-agent-operation-pointer__cursor{transition:none!important}.wa-agent-operation-pointer__highlight-rect{transition:none!important;transform:none!important}.wa-agent-operation-pointer__highlight.is-active .wa-agent-operation-pointer__highlight-rect{transform:none!important}:host(.is-clicking) .wa-agent-operation-pointer__ring{animation:none!important;opacity:.45!important;transform:scale(1)!important}}
  `.trim();
}

function installStyle(document: Document, parent: ShadowRoot): HTMLStyleElement {
  const existing = parent.getElementById(POINTER_STYLE_ID);
  if (existing instanceof HTMLStyleElement) return existing;
  const style = document.createElement("style");
  style.id = POINTER_STYLE_ID;
  style.dataset.webAssistOwned = "true";
  style.textContent = styleText();
  parent.append(style);
  return style;
}

function createPointerRoot(document: Document): {
  root: HTMLElement;
  cursor: HTMLElement;
  ring: HTMLElement;
  highlight: HTMLElement;
  shadow: ShadowRoot;
  status: HTMLElement;
  statusText: HTMLElement;
  pauseButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  undoButton: HTMLButtonElement;
  svg: SVGSVGElement;
} {
  const root = document.createElement("div");
  root.id = POINTER_ROOT_ID;
  root.dataset.webAssistOwned = "web-assist";
  root.dataset.webAssistPointerRoot = "true";
  root.dataset.webAssistSurface = "operation-pointer";
  for (const [key, value] of Object.entries({
    all: "initial",
    display: "block",
    position: "fixed",
    inset: "0",
    zIndex: "2147483639",
    pointerEvents: "none",
    contain: "layout style paint",
    opacity: "0",
    visibility: "hidden",
  })) {
    const property = key.replace(/[A-Z]/gu, (char) => `-${char.toLowerCase()}`);
    root.style.setProperty(property, value, "important");
  }
  const shadow = root.attachShadow({ mode: "open" });

  const cursor = document.createElement("div");
  cursor.className = "wa-agent-operation-pointer__cursor";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("wa-agent-operation-pointer__icon");
  svg.setAttribute("viewBox", "0 0 40 44");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M 5 3 L 5 34 L 14 25 L 21 39 L 27 36 L 20 22 L 34 22 Z");
  path.setAttribute("fill", "#ffffff");
  path.setAttribute("stroke", "#4f46e5");
  path.setAttribute("stroke-width", "5");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  const ring = document.createElement("span");
  ring.className = "wa-agent-operation-pointer__ring";
  const status = document.createElement("div");
  status.className = "wa-agent-operation-pointer__status";
  const agent = document.createElement("span");
  agent.className = "wa-agent-operation-pointer__agent";
  agent.textContent = "AI";
  agent.setAttribute("aria-hidden", "true");
  const statusText = document.createElement("span");
  statusText.className = "wa-agent-operation-pointer__status-text";
  statusText.setAttribute("role", "status");
  statusText.setAttribute("aria-live", "polite");
  const pauseButton = document.createElement("button");
  pauseButton.type = "button";
  pauseButton.textContent = "Ⅱ";
  pauseButton.setAttribute("aria-label", "暂停 Agent 并由我接管");
  pauseButton.title = "暂停 Agent 并由我接管";
  pauseButton.hidden = true;
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = "×";
  closeButton.setAttribute("aria-label", "隐藏 Agent 操作指针");
  closeButton.title = "隐藏 Agent 操作指针";
  const undoButton = document.createElement("button");
  undoButton.type = "button";
  undoButton.textContent = "撤销";
  undoButton.setAttribute("aria-label", "撤销隐藏操作指针");
  undoButton.hidden = true;
  status.append(agent, statusText, pauseButton, closeButton, undoButton);
  cursor.append(svg, ring);
  const highlight = document.createElement("div");
  highlight.className = "wa-agent-operation-pointer__highlight";
  highlight.dataset.webAssistOwned = "web-assist";
  highlight.dataset.webAssistSurface = "operation-pointer";
  highlight.style.pointerEvents = "none";
  shadow.append(highlight, cursor, status);
  (document.documentElement ?? document.body)?.append(root);
  return {
    root,
    cursor,
    ring,
    highlight,
    shadow,
    status,
    statusText,
    pauseButton,
    closeButton,
    undoButton,
    svg,
  };
}

export function createAgentOperationPointer(
  options: OperationPointerOptions = {},
): AgentOperationPointer {
  const document = options.document ?? globalThis.document;
  const window = options.window ?? document.defaultView ?? globalThis.window;
  const reducedMotion =
    options.reducedMotion ??
    Boolean(window?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  let enabled = options.enabled !== false;
  let disposed = false;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let pulseTimer: ReturnType<typeof setTimeout> | undefined;
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  let highlightRemoveTimer: ReturnType<typeof setTimeout> | undefined;
  let pace: "normal" | "demo" = options.pace === "demo" ? "demo" : "normal";
  const paceFactor = () => (pace === "demo" ? 1.8 : 1);
  const {
    root,
    cursor,
    ring,
    highlight,
    shadow,
    status,
    statusText,
    pauseButton,
    closeButton,
    undoButton,
    svg,
  } = createPointerRoot(document);
  const style = installStyle(document, shadow);
  let activity: OperationPointerActivity = {
    phase: "idle",
    label: "Agent · 待机",
    active: false,
    canPause: false,
  };
  let temporaryClosed = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let closeGeneration = 0;
  let closeCommitting = false;
  let position = readPosition(window) ?? POINTER_DEFAULT_POSITION;
  const layoutStatus = () => {
    if (disposed) return;
    const width = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1024);
    const height = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 768);
    const padding = 8;
    status.style.setProperty(
      "max-width",
      `${Math.max(1, Math.min(260, width - 2 * padding))}px`,
      "important",
    );
    const rect = status.getBoundingClientRect();
    const statusWidth = rect.width || 260;
    const statusHeight = rect.height || 44;
    const preferredX =
      position.x + 23 + statusWidth <= width - padding
        ? position.x + 23
        : position.x - statusWidth - 16;
    const preferredY =
      position.y + 27 + statusHeight <= height - padding
        ? position.y + 27
        : position.y - statusHeight - 16;
    let left = Math.max(padding, Math.min(width - statusWidth - padding, preferredX));
    let top = Math.max(padding, Math.min(height - statusHeight - padding, preferredY));
    for (const host of document.querySelectorAll<HTMLElement>("[data-web-assist-root]")) {
      const entry = host.shadowRoot?.querySelector<HTMLElement>(".wa-fab")?.getBoundingClientRect();
      if (!entry || !entry.width || !entry.height) continue;
      if (
        left < entry.right &&
        left + statusWidth > entry.left &&
        top < entry.bottom &&
        top + statusHeight > entry.top
      ) {
        if (entry.left - statusWidth - padding >= padding) {
          left = entry.left - statusWidth - padding;
        } else {
          top = Math.max(padding, entry.top - statusHeight - padding);
        }
      }
    }
    status.style.setProperty("left", `${left}px`, "important");
    status.style.setProperty("top", `${top}px`, "important");
  };
  window.addEventListener("resize", layoutStatus);
  const reveal = () => {
    root.classList.add("is-visible");
    root.style.setProperty("opacity", ".82", "important");
    root.style.setProperty("visibility", "visible", "important");
  };
  const renderActivity = () => {
    root.dataset.runId = activity.runId ?? "";
    root.dataset.surface = activity.surface ?? "";
    root.dataset.agentPhase = activity.phase;
    root.dataset.agentActive = String(activity.active);
    statusText.textContent = activity.label;
    pauseButton.hidden = !activity.active || !activity.canPause || !options.onPause;
    pauseButton.disabled = activity.phase === "stopping";
    layoutStatus();
  };
  const cancelTemporaryClose = () => {
    if (disposed || closeCommitting) return;
    ++closeGeneration;
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = undefined;
    temporaryClosed = false;
    svg.style.removeProperty("display");
    undoButton.hidden = true;
    closeButton.hidden = false;
    renderActivity();
    if (enabled) reveal();
  };
  pauseButton.addEventListener("click", (event) => {
    if (
      !event.isTrusted ||
      disposed ||
      !enabled ||
      temporaryClosed ||
      !activity.active ||
      !activity.canPause
    )
      return;
    event.stopPropagation();
    try {
      options.onPause?.();
    } catch {
      /* Visual feedback cannot change execution. */
    }
  });
  closeButton.addEventListener("click", (event) => {
    if (!event.isTrusted || disposed || !enabled || temporaryClosed) return;
    event.stopPropagation();
    temporaryClosed = true;
    const generation = ++closeGeneration;
    svg.style.setProperty("display", "none", "important");
    highlight.replaceChildren();
    pauseButton.hidden = true;
    closeButton.hidden = true;
    undoButton.hidden = false;
    statusText.textContent = "操作指针已隐藏";
    layoutStatus();
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      if (disposed || generation !== closeGeneration || !temporaryClosed || !enabled) return;
      closeCommitting = true;
      undoButton.hidden = true;
      statusText.textContent = "正在保存隐藏设置";
      layoutStatus();
      void Promise.resolve()
        .then(() => {
          if (disposed || generation !== closeGeneration || !temporaryClosed || !enabled)
            return false;
          return options.onHideCommit?.() ?? true;
        })
        .then((accepted) => {
          if (disposed || generation !== closeGeneration) return;
          closeCommitting = false;
          if (!accepted) {
            cancelTemporaryClose();
            return;
          }
          enabled = false;
          hideNow();
        })
        .catch(() => {
          if (!disposed && generation === closeGeneration) {
            closeCommitting = false;
            cancelTemporaryClose();
          }
        });
    }, 5000);
  });
  undoButton.addEventListener("click", (event) => {
    if (event.isTrusted && !disposed && temporaryClosed && !closeCommitting) {
      event.stopPropagation();
      cancelTemporaryClose();
    }
  });
  renderActivity();

  const clearTimer = (timer: ReturnType<typeof setTimeout> | undefined) => {
    if (timer !== undefined) clearTimeout(timer);
  };
  const clearHighlightTimers = () => {
    clearTimer(highlightTimer);
    clearTimer(highlightRemoveTimer);
    highlightTimer = undefined;
    highlightRemoveTimer = undefined;
  };
  const removeHighlight = (immediate = false) => {
    clearHighlightTimers();
    highlight.classList.remove("is-active", "is-fading");
    if (immediate || reducedMotion) {
      highlight.replaceChildren();
      return;
    }
    highlight.classList.add("is-fading");
    highlightRemoveTimer = setTimeout(() => {
      highlightRemoveTimer = undefined;
      highlight.classList.remove("is-fading");
      highlight.replaceChildren();
    }, 180);
  };
  const hideNow = () => {
    if (disposed) return;
    clearTimer(hideTimer);
    clearTimer(pulseTimer);
    removeHighlight(true);
    hideTimer = undefined;
    pulseTimer = undefined;
    root.classList.remove("is-visible", "is-clicking");
    root.style.setProperty("opacity", "0", "important");
    root.style.setProperty("visibility", "hidden", "important");
  };
  const initialize = () => {
    if (disposed || !enabled) return false;
    const position = readPosition(window) ?? POINTER_DEFAULT_POSITION;
    renderActivity();
    return moveTo(position.x, position.y, true, "待机");
  };
  const moveTo = (x: number, y: number, persist = true, action?: string): boolean => {
    if (temporaryClosed) return false;
    if (disposed || !enabled || !finitePoint(x) || !finitePoint(y)) {
      hideNow();
      return false;
    }
    const clamped = clampPosition(x, y, window);
    position = clamped;
    layoutStatus();
    x = clamped.x;
    y = clamped.y;
    clearTimer(hideTimer);
    hideTimer = undefined;
    if (action !== undefined) root.dataset.action = action;
    reveal();
    cursor.style.setProperty("--wa-pointer-move-duration", `${120 * paceFactor()}ms`);
    cursor.style.transform = `translate3d(${Math.round((x - 5) * 100) / 100}px, ${Math.round((y - 3) * 100) / 100}px, 0)`;
    try {
      options.onActivity?.({ kind: "move", x, y });
    } catch {
      /* Recording cannot change the pointer. */
    }
    if (persist) savePosition(x, y, window);
    return true;
  };
  const highlightElement = (element: Element, action = "页面操作"): boolean => {
    if (disposed || !enabled || temporaryClosed || !element.isConnected) return false;
    let rects: DOMRect[] = [];
    try {
      rects = typeof element.getClientRects === "function" ? [...element.getClientRects()] : [];
    } catch {
      rects = [];
    }
    if (rects.length === 0) {
      try {
        rects = [element.getBoundingClientRect()];
      } catch {
        return false;
      }
    }
    const visibleRects = rects.filter(
      (rect) =>
        Number.isFinite(rect.left) &&
        Number.isFinite(rect.top) &&
        Number.isFinite(rect.width) &&
        Number.isFinite(rect.height) &&
        rect.width > 0 &&
        rect.height > 0,
    );
    if (visibleRects.length === 0) return false;
    removeHighlight(true);
    highlight.dataset.action = action;
    for (const rect of visibleRects) {
      const marker = document.createElement("span");
      marker.className = "wa-agent-operation-pointer__highlight-rect";
      marker.dataset.webAssistOwned = "web-assist";
      marker.dataset.webAssistSurface = "operation-pointer";
      marker.style.pointerEvents = "none";
      marker.style.left = `${rect.left}px`;
      marker.style.top = `${rect.top}px`;
      marker.style.width = `${rect.width}px`;
      marker.style.height = `${rect.height}px`;
      highlight.append(marker);
    }
    void highlight.getBoundingClientRect();
    highlight.classList.add("is-active");
    highlightTimer = setTimeout(
      () => {
        highlightTimer = undefined;
        removeHighlight(false);
      },
      reducedMotion ? 1_000 : 920 * paceFactor(),
    );
    return true;
  };

  return {
    root,
    reducedMotion,
    initialize,
    setAgentActivity(value) {
      activity = { ...value };
      if (disposed || temporaryClosed) return;
      renderActivity();
      if (enabled) reveal();
    },
    cancelTemporaryClose,
    setEnabled(value) {
      const wasEnabled = enabled;
      enabled = value;
      if (!enabled) {
        ++closeGeneration;
        clearTimer(closeTimer);
        closeTimer = undefined;
        temporaryClosed = false;
        closeCommitting = false;
        hideNow();
      } else if (!wasEnabled) {
        cancelTemporaryClose();
        initialize();
      }
    },
    setPace(value) {
      pace = value === "demo" ? "demo" : "normal";
      cursor.style.setProperty("--wa-pointer-move-duration", `${120 * paceFactor()}ms`);
    },
    moveTo: (x, y) => moveTo(x, y),
    showForElement(element, action = "页面操作") {
      if (!element.isConnected) return false;
      const rect = element.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return false;
      root.dataset.action = action;
      const moved = moveTo(rect.left + rect.width / 2, rect.top + rect.height / 2, true, action);
      if (moved) highlightElement(element, action);
      return moved;
    },
    highlightElement,
    pulse() {
      if (disposed || !enabled || temporaryClosed) return;
      root.classList.remove("is-clicking");
      void ring.getBoundingClientRect();
      root.classList.add("is-clicking");
      clearTimer(pulseTimer);
      pulseTimer = setTimeout(
        () => root.classList.remove("is-clicking"),
        reducedMotion ? 140 : 420,
      );
    },
    hideSoon(delayMs = 720) {
      if (disposed) return;
      clearTimer(hideTimer);
      hideTimer = setTimeout(hideNow, Math.max(0, Number(delayMs) || 0));
    },
    hideNow,
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("resize", layoutStatus);
      clearTimer(hideTimer);
      clearTimer(pulseTimer);
      clearTimer(closeTimer);
      ++closeGeneration;
      clearHighlightTimers();
      highlight.replaceChildren();
      root.remove();
      if (style.dataset.webAssistOwned === "true") style.remove();
    },
  };
}
