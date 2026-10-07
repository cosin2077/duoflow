export interface AgentOperationPointer {
  readonly root: HTMLElement;
  readonly reducedMotion: boolean;
  initialize(): boolean;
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
#${POINTER_ROOT_ID}{position:fixed!important;inset:0!important;z-index:2147483639!important;pointer-events:none!important;opacity:0!important;visibility:hidden!important;contain:layout style paint!important}
#${POINTER_ROOT_ID}.is-visible{opacity:.82!important;visibility:visible!important}
#${POINTER_ROOT_ID} .wa-agent-operation-pointer__cursor{position:absolute!important;left:0!important;top:0!important;width:44px!important;height:44px!important;transform-origin:3px 3px!important;will-change:transform!important;transition:transform var(--wa-pointer-move-duration,120ms) cubic-bezier(.16,1,.3,1)!important}
#${POINTER_ROOT_ID} .wa-agent-operation-pointer__icon{display:block!important;width:44px!important;height:44px!important;overflow:visible!important;filter:drop-shadow(0 2px 3px rgba(15,23,42,.38))!important}
#${POINTER_ROOT_ID} .wa-agent-operation-pointer__ring{position:absolute!important;left:-13px!important;top:-15px!important;width:36px!important;height:36px!important;border:2px solid #6366f1!important;border-radius:50%!important;opacity:0!important;transform:scale(.2)!important;transform-origin:center!important}
#${POINTER_ROOT_ID} .wa-agent-operation-pointer__highlight{position:absolute!important;inset:0!important;pointer-events:none!important;overflow:visible!important}
#${POINTER_ROOT_ID} .wa-agent-operation-pointer__highlight-rect{position:absolute!important;box-sizing:border-box!important;pointer-events:none!important;border:2px solid rgba(99,102,241,.96)!important;border-radius:6px!important;background:rgba(99,102,241,.10)!important;opacity:0!important;transform:scale(.985)!important;transform-origin:center!important;transition:opacity 160ms cubic-bezier(.16,1,.3,1),transform 180ms cubic-bezier(.16,1,.3,1)!important}
#${POINTER_ROOT_ID} .wa-agent-operation-pointer__highlight.is-active .wa-agent-operation-pointer__highlight-rect{opacity:1!important;transform:scale(1)!important}
#${POINTER_ROOT_ID} .wa-agent-operation-pointer__highlight.is-fading .wa-agent-operation-pointer__highlight-rect{opacity:0!important;transform:scale(.995)!important}
#${POINTER_ROOT_ID}.is-clicking .wa-agent-operation-pointer__ring{animation:wa-agent-operation-pointer-ripple 360ms cubic-bezier(.16,1,.3,1) forwards!important}
@keyframes wa-agent-operation-pointer-ripple{0%{opacity:.78!important;transform:scale(.2)!important}100%{opacity:0!important;transform:scale(1.9)!important}}
@media (prefers-reduced-motion:reduce){#${POINTER_ROOT_ID} .wa-agent-operation-pointer__cursor{transition:none!important}#${POINTER_ROOT_ID} .wa-agent-operation-pointer__highlight-rect{transition:none!important;transform:none!important}#${POINTER_ROOT_ID} .wa-agent-operation-pointer__highlight.is-active .wa-agent-operation-pointer__highlight-rect{transform:none!important}#${POINTER_ROOT_ID}.is-clicking .wa-agent-operation-pointer__ring{animation:none!important;opacity:.45!important;transform:scale(1)!important}}
  `.trim();
}

function installStyle(document: Document): HTMLStyleElement {
  const existing = document.getElementById(POINTER_STYLE_ID);
  if (existing instanceof HTMLStyleElement) return existing;
  const style = document.createElement("style");
  style.id = POINTER_STYLE_ID;
  style.dataset.webAssistOwned = "true";
  style.textContent = styleText();
  (document.head ?? document.documentElement ?? document.body)?.append(style);
  return style;
}

function createPointerRoot(document: Document): {
  root: HTMLElement;
  cursor: HTMLElement;
  ring: HTMLElement;
  highlight: HTMLElement;
} {
  const root = document.createElement("div");
  root.id = POINTER_ROOT_ID;
  root.dataset.webAssistOwned = "web-assist";
  root.dataset.webAssistPointerRoot = "true";
  root.dataset.webAssistSurface = "operation-pointer";
  root.setAttribute("aria-hidden", "true");
  root.style.pointerEvents = "none";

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
  cursor.append(svg, ring);
  const highlight = document.createElement("div");
  highlight.className = "wa-agent-operation-pointer__highlight";
  highlight.dataset.webAssistOwned = "web-assist";
  highlight.dataset.webAssistSurface = "operation-pointer";
  highlight.style.pointerEvents = "none";
  root.append(highlight, cursor);
  (document.documentElement ?? document.body)?.append(root);
  return { root, cursor, ring, highlight };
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
  const style = installStyle(document);
  const { root, cursor, ring, highlight } = createPointerRoot(document);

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
  };
  const initialize = () => {
    if (disposed || !enabled) return false;
    const position = readPosition(window) ?? POINTER_DEFAULT_POSITION;
    return moveTo(position.x, position.y, true, "待机");
  };
  const moveTo = (x: number, y: number, persist = true, action?: string): boolean => {
    if (disposed || !enabled || !finitePoint(x) || !finitePoint(y)) {
      hideNow();
      return false;
    }
    clearTimer(hideTimer);
    hideTimer = undefined;
    if (action !== undefined) root.dataset.action = action;
    root.classList.add("is-visible");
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
    if (disposed || !enabled || !element.isConnected) return false;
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
    setEnabled(value) {
      const wasEnabled = enabled;
      enabled = value;
      if (!enabled) hideNow();
      else if (!wasEnabled) initialize();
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
      if (disposed || !enabled) return;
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
      clearTimer(hideTimer);
      clearTimer(pulseTimer);
      clearHighlightTimers();
      highlight.replaceChildren();
      root.remove();
      if (style.dataset.webAssistOwned === "true") style.remove();
    },
  };
}
