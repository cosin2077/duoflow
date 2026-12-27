import type { OperationPointerActivity } from "../features/agent/operation-pointer-state";
import type { PointerEffect } from "../features/page-control/types";

export interface AgentOperationPointer {
  readonly root: HTMLElement;
  readonly reducedMotion: boolean;
  initialize(): boolean;
  setAgentActivity(activity: OperationPointerActivity): void;
  setEnabled(enabled: boolean): void;
  setPace(pace: "normal" | "demo"): void;
  setAction(
    action: string,
    options?: { effect?: PointerEffect | undefined; detail?: string | undefined },
  ): void;
  moveTo(
    x: number,
    y: number,
    options?: {
      action?: string | undefined;
      activate?: boolean | undefined;
      effect?: PointerEffect | undefined;
      detail?: string | undefined;
    },
  ): boolean;
  showForRect(
    rect: { left: number; top: number; width: number; height: number },
    action?: string,
    point?: { x: number; y: number },
    options?: { effect?: PointerEffect | undefined; detail?: string | undefined },
  ): boolean;
  highlightElement(element: Element, action?: string, effect?: PointerEffect): boolean;
  showForElement(
    element: Element,
    action?: string,
    options?: { effect?: PointerEffect | undefined; detail?: string | undefined },
  ): boolean;
  pulse(effect?: PointerEffect, detail?: string): void;
  triggerScanSweep(label?: string): void;
  hideSoon(delayMs?: number): void;
  hideNow(): void;
  dispose(): void;
}

export interface OperationPointerOptions {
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
const POINTER_HIDDEN_TOAST_ID = "webassist-agent-pointer-toast";
const POINTER_HIDDEN_TOAST_DURATION_MS = 3_600;
const POINTER_POSITION_KEY = "wa_agent_operation_pointer_position_v1";
const TERMINAL_HIDE_DELAY_MS = 1_200;
const ENGAGED_IDLE_HIDE_MS = 5_000;
const ENGAGED_STREAMING_HIDE_MS = 2_200;
const ANCHOR_IDLE_DISMISS_MS = 3_000;
const POINTER_EDGE = 8;
const POINTER_CURSOR_WIDTH = 54;
const POINTER_CURSOR_HEIGHT = 59;
const POINTER_HOTSPOT_X = 8;
const POINTER_HOTSPOT_Y = 6;
const POINTER_TAG_GAP_X = 34;
const POINTER_TAG_GAP_Y = 36;
const SPARK_BURST_SPECS = [
  { dx: -52, dy: -38, rot: -145, delay: 0, shape: "pill" },
  { dx: 4, dy: -64, rot: 120, delay: 20, shape: "diamond" },
  { dx: 54, dy: -42, rot: 155, delay: 12, shape: "pill" },
  { dx: 68, dy: -4, rot: 65, delay: 28, shape: "dot" },
  { dx: 50, dy: 44, rot: 195, delay: 14, shape: "pill" },
  { dx: 10, dy: 60, rot: -115, delay: 34, shape: "diamond" },
  { dx: -44, dy: 50, rot: -170, delay: 20, shape: "pill" },
  { dx: -66, dy: 10, rot: -80, delay: 28, shape: "dot" },
  { dx: -28, dy: -56, rot: 85, delay: 42, shape: "dot" },
  { dx: 32, dy: -58, rot: -100, delay: 36, shape: "pill" },
] as const;
const DEFAULT_SPARK_PALETTE: readonly string[] = [
  "#38bdf8",
  "#6366f1",
  "#22d3ee",
  "#a78bfa",
  "#818cf8",
];
const SPARK_PALETTES: Record<string, readonly string[]> = {
  click: DEFAULT_SPARK_PALETTE,
  "right-click": ["#f59e0b", "#a855f7", "#f472b6", "#fbbf24", "#c084fc"],
  "double-click": ["#38bdf8", "#fbbf24", "#6366f1", "#34d399", "#f472b6"],
  script: ["#10b981", "#38bdf8", "#34d399", "#6ee7b7", "#818cf8"],
  type: ["#10b981", "#38bdf8", "#34d399", "#6ee7b7", "#818cf8"],
};
const TRAIL_MAX_NODES = 14;
const TRAIL_TTL_MS = 2_200;
const BADGE_TTL_MS = 1_300;
/** The page's own text starts at the very top of the viewport; the parked cursor must not join it there. */
const POINTER_HEADING_BAND = 80;
const LAUNCHER_SIZE = 64;
const LAUNCHER_GAP = 24;

function viewportSize(window: Window): { width: number; height: number } {
  const vv = window.visualViewport;
  const rawWidth =
    (vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : 0) ||
    Number(window.innerWidth) ||
    Number(window.document?.documentElement?.clientWidth) ||
    1024;
  const rawHeight =
    (vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : 0) ||
    Number(window.innerHeight) ||
    Number(window.document?.documentElement?.clientHeight) ||
    768;
  return {
    width: Math.max(1, rawWidth),
    height: Math.max(1, rawHeight),
  };
}

function defaultPosition(window: Window): { x: number; y: number } {
  const { width, height } = viewportSize(window);
  const x = Math.max(
    POINTER_EDGE + POINTER_HOTSPOT_X,
    Math.min(width - POINTER_CURSOR_WIDTH - 120, Math.round(width / 2 - 48)),
  );
  const y = Math.max(POINTER_EDGE + POINTER_HOTSPOT_Y, height - 144);
  return { x, y };
}

function finitePoint(value: number): boolean {
  return Number.isFinite(value);
}

function intersects(
  left: number,
  top: number,
  width: number,
  height: number,
  rect: { left: number; top: number; right: number; bottom: number },
): boolean {
  return (
    left < rect.right && left + width > rect.left && top < rect.bottom && top + height > rect.top
  );
}

/** The first visible prose block after the heading — what sits immediately under the h1. */
function findLeadTextElement(
  heading: HTMLElement,
  viewportHeight: number,
): HTMLElement | undefined {
  let node: Element | null = heading.nextElementSibling;
  while (node) {
    if (node instanceof HTMLElement && node.dataset.duoflowOwned === undefined) {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < viewportHeight) {
        return node;
      }
    }
    node = node.nextElementSibling;
  }
  return undefined;
}

interface ProseRegion {
  /** Anything left of this x inside the top band is the page's own text column. */
  leftLimit: number;
  /** Top of the first paragraph (or the heading band when the page has no h1). */
  topLimit: number;
  headingRect: DOMRect | undefined;
}

/** Where the host page's own heading and lead paragraph live in the viewport. */
function proseRegion(document: Document, window: Window): ProseRegion {
  const { width, height } = viewportSize(window);
  const heading = document.querySelector<HTMLElement>("h1");
  const headingRect = heading?.getBoundingClientRect();
  const headingVisible =
    headingRect !== undefined &&
    headingRect.width > 0 &&
    headingRect.height > 0 &&
    headingRect.bottom > 0 &&
    headingRect.top < height;
  const leadRect = headingVisible
    ? findLeadTextElement(heading as HTMLElement, height)?.getBoundingClientRect()
    : undefined;
  const leadVisible =
    leadRect !== undefined &&
    leadRect.width > 0 &&
    leadRect.height > 0 &&
    leadRect.bottom > 0 &&
    leadRect.top < height;
  return {
    leftLimit: width / 2,
    topLimit: leadVisible ? Math.max(leadRect.top, headingRect?.bottom ?? 0) : POINTER_HEADING_BAND,
    headingRect: headingVisible ? headingRect : undefined,
  };
}

/**
 * A landing spot that would sit on the page's heading or lead paragraph. Only used when the
 * pointer has no element to follow — following a real element keeps the pointer on it.
 */
function landsOnProse(x: number, y: number, region: ProseRegion): boolean {
  return x < region.leftLimit && y < region.topLimit;
}

/** The open conversation panel's rectangle, when one is on screen. */
function openPanelRect(document: Document): DOMRect | undefined {
  for (const host of document.querySelectorAll<HTMLElement>("[data-duoflow-root]")) {
    const panel = host.shadowRoot?.querySelector<HTMLElement>(".wa-page-panel");
    if (!panel) continue;
    const rect = panel.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return rect;
  }
  return undefined;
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
:host{position:fixed!important;inset:0!important;z-index:2147483643!important;pointer-events:none!important;opacity:0!important;visibility:hidden!important;transition:opacity 140ms cubic-bezier(.16,1,.3,1),visibility 0s linear 140ms!important;contain:layout style paint!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important}
:host(.is-visible){opacity:1!important;visibility:visible!important;transition-delay:0s!important}
:host(.is-visible[data-phase="idle"]){opacity:.55!important}
/* Compositor-only viewport working frame: static crisp inset edge + 4 thin edge-glow strips (12x fewer pixels than a full-viewport animated layer) + 2 tiny 3px light-runner beams (transform/opacity only, zero repaint, zero backdrop-filter) */
:host .wa-agent-operation-pointer__ambient{--wa-glow-rgb:99,102,241;--wa-glow-accent-rgb:56,189,248;--wa-glow-tail-rgb:139,92,246;position:absolute!important;inset:0!important;border-radius:16px!important;overflow:hidden!important;pointer-events:none!important;opacity:0!important;transition:opacity 240ms cubic-bezier(.16,1,.3,1)!important}
:host .wa-agent-operation-pointer__ambient::before{content:""!important;position:absolute!important;inset:0!important;border-radius:inherit!important;box-shadow:inset 0 0 0 2.5px rgba(var(--wa-glow-rgb),.74),inset 0 0 14px rgba(var(--wa-glow-rgb),.26)!important}
:host .wa-agent-operation-pointer__ambient-edge{position:absolute!important;pointer-events:none!important;opacity:.52;will-change:opacity!important}
:host .wa-agent-operation-pointer__ambient-edge[data-edge="top"]{top:0!important;left:0!important;right:0!important;height:36px!important;background:linear-gradient(180deg,rgba(var(--wa-glow-rgb),.46) 0%,rgba(var(--wa-glow-accent-rgb),.22) 28%,transparent 100%)!important}
:host .wa-agent-operation-pointer__ambient-edge[data-edge="bottom"]{bottom:0!important;left:0!important;right:0!important;height:36px!important;background:linear-gradient(0deg,rgba(var(--wa-glow-rgb),.46) 0%,rgba(var(--wa-glow-tail-rgb),.22) 28%,transparent 100%)!important}
:host .wa-agent-operation-pointer__ambient-edge[data-edge="left"]{top:0!important;bottom:0!important;left:0!important;width:36px!important;background:linear-gradient(90deg,rgba(var(--wa-glow-rgb),.42) 0%,rgba(var(--wa-glow-accent-rgb),.2) 28%,transparent 100%)!important}
:host .wa-agent-operation-pointer__ambient-edge[data-edge="right"]{top:0!important;bottom:0!important;right:0!important;width:36px!important;background:linear-gradient(270deg,rgba(var(--wa-glow-rgb),.42) 0%,rgba(var(--wa-glow-tail-rgb),.2) 28%,transparent 100%)!important}
:host .wa-agent-operation-pointer__ambient-beam{position:absolute!important;left:0!important;width:42%!important;height:3px!important;border-radius:999px!important;pointer-events:none!important;opacity:0;will-change:transform,opacity!important;background:linear-gradient(90deg,transparent 0%,rgba(var(--wa-glow-accent-rgb),.95) 35%,rgba(255,255,255,.95) 50%,rgba(var(--wa-glow-tail-rgb),.95) 65%,transparent 100%)!important}
:host .wa-agent-operation-pointer__ambient-beam[data-edge="top"]{top:0!important;transform:translate3d(-110%,0,0)}
:host .wa-agent-operation-pointer__ambient-beam[data-edge="bottom"]{bottom:0!important;transform:translate3d(250%,0,0)}
:host(.is-engaged.is-operating) .wa-agent-operation-pointer__ambient{opacity:1!important}
:host(.is-engaged.is-operating[data-mode="passive"]) .wa-agent-operation-pointer__ambient{opacity:.52!important}
:host(.is-visible.is-engaged.is-operating) .wa-agent-operation-pointer__ambient-edge{animation:wa-agent-operation-pointer-edge-glow 2.4s ease-in-out infinite alternate!important}
:host(.is-visible.is-engaged.is-operating) .wa-agent-operation-pointer__ambient-beam[data-edge="top"]{animation:wa-agent-operation-pointer-beam-ltr 3.2s cubic-bezier(.4,0,.2,1) infinite!important}
:host(.is-visible.is-engaged.is-operating) .wa-agent-operation-pointer__ambient-beam[data-edge="bottom"]{animation:wa-agent-operation-pointer-beam-rtl 3.2s cubic-bezier(.4,0,.2,1) infinite!important}
:host(.is-visible.is-engaged.is-operating.is-clicking) .wa-agent-operation-pointer__ambient::before{animation:wa-agent-operation-pointer-ambient-pulse 380ms cubic-bezier(.16,1,.3,1)!important}
:host(.is-engaged.is-operating[data-effect="script"]) .wa-agent-operation-pointer__ambient,
:host(.is-engaged.is-operating[data-effect="scan"]) .wa-agent-operation-pointer__ambient{--wa-glow-rgb:16,185,129;--wa-glow-accent-rgb:56,189,248;--wa-glow-tail-rgb:99,102,241}
:host(.is-engaged.is-operating[data-agent-phase="approval"]) .wa-agent-operation-pointer__ambient{--wa-glow-rgb:245,158,11;--wa-glow-accent-rgb:251,191,36;--wa-glow-tail-rgb:249,115,22}
:host([data-scan-only="true"]) .wa-agent-operation-pointer__cursor,:host([data-scan-only="true"]) .wa-agent-operation-pointer__ambient,:host([data-scan-only="true"]) .wa-agent-operation-pointer__thinking-halo,:host([data-scan-only="true"]) .wa-agent-operation-pointer__close{opacity:0!important;visibility:hidden!important;pointer-events:none!important}
/* Restrained scan sweep beam for pure-read run_js / page inspection (no !important on animated properties so @keyframes can drive them) */
:host .wa-agent-operation-pointer__scan{position:absolute!important;left:0!important;right:0!important;top:0!important;height:56px!important;pointer-events:none!important;opacity:0;transform:translate3d(0,-56px,0);border-bottom:1.5px solid rgba(56,189,248,.46)!important;box-shadow:0 2px 10px rgba(56,189,248,.2)!important;background:linear-gradient(180deg,rgba(56,189,248,0) 0%,rgba(56,189,248,.05) 55%,rgba(99,102,241,.12) 92%,rgba(56,189,248,.22) 100%)!important;will-change:transform,opacity!important}
:host(.is-scanning) .wa-agent-operation-pointer__scan{animation:wa-agent-operation-pointer-scan var(--wa-pointer-scan-duration,840ms) cubic-bezier(.22,1,.36,1) forwards!important}
:host .wa-agent-operation-pointer__trail{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;overflow:visible!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__trail-path{fill:none!important;stroke:rgba(129,140,248,.62)!important;stroke-width:2px!important;stroke-linecap:round!important;stroke-dasharray:5 4!important;filter:drop-shadow(0 0 3px rgba(99,102,241,.35))!important;animation:wa-agent-operation-pointer-trail-fade var(--wa-pointer-trail-duration,2200ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host .wa-agent-operation-pointer__trail-dot{fill:rgba(129,140,248,.85)!important;stroke:#ffffff!important;stroke-width:1.2px!important;animation:wa-agent-operation-pointer-dot-fade var(--wa-pointer-trail-duration,2200ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host .wa-agent-operation-pointer__cursor{position:absolute!important;left:0!important;top:0!important;width:54px!important;height:59px!important;transform-origin:8px 6px!important;will-change:transform!important}
:host .wa-agent-operation-pointer__thinking-halo{position:absolute!important;left:-10px!important;top:-10px!important;width:36px!important;height:36px!important;border-radius:999px!important;background:radial-gradient(circle,rgba(99,102,241,.32) 0%,rgba(56,189,248,.1) 60%,transparent 75%)!important;pointer-events:none!important;opacity:0!important;transform:scale(.9)!important;transition:opacity 220ms ease!important}
:host(.is-visible.is-engaged.is-operating[data-mode="passive"]:not(.is-hud-overlap)) .wa-agent-operation-pointer__thinking-halo{opacity:.85!important}
/* Passive mode keeps the enlarged cursor visible statically (avoiding continuous 60fps drop-shadow
   re-rasterization while waiting for the model); target rings and highlights stay suppressed. */
:host([data-mode="passive"]) .wa-agent-operation-pointer__ring{opacity:0!important;visibility:hidden!important}
:host([data-mode="passive"]) .wa-agent-operation-pointer__highlight{display:none!important}
:host(.is-hud-overlap) .wa-agent-operation-pointer__icon{opacity:0!important;visibility:hidden!important;transition:opacity 300ms ease,visibility 0s linear 300ms!important}
:host(.is-hud-overlap) .wa-agent-operation-pointer__ring{opacity:0!important;transition:opacity 300ms ease!important}
:host(.is-hud-overlap) .wa-agent-operation-pointer__badge{opacity:0!important;visibility:hidden!important}
:host(:not(.is-hud-overlap)) .wa-agent-operation-pointer__icon{transition:opacity 200ms ease,transform 220ms cubic-bezier(.16,1,.3,1),visibility 0s!important}
/* reduced-motion 已有全局 transition:none 规则,data-reduced-motion 下淡出退化为立即隐藏。 */
:host([data-reduced-motion="true"].is-hud-overlap) .wa-agent-operation-pointer__icon{transition:none!important;opacity:0!important;visibility:hidden!important}
:host([data-reduced-motion="true"].is-hud-overlap) .wa-agent-operation-pointer__ring{transition:none!important;opacity:0!important}
:host .wa-agent-operation-pointer__icon{display:block!important;width:54px!important;height:59px!important;overflow:visible!important;opacity:1!important;visibility:visible!important;transform:translate3d(0,0,0) scale(1);transform-origin:8px 6px!important;filter:drop-shadow(0 6px 14px rgba(15,23,42,.28)) drop-shadow(0 2px 4px rgba(67,56,202,.24))!important;transition:opacity 200ms cubic-bezier(.16,1,.3,1),transform 220ms cubic-bezier(.16,1,.3,1),visibility 0s!important}
:host(.is-clicking) .wa-agent-operation-pointer__icon{animation:wa-agent-operation-pointer-press 260ms cubic-bezier(.22,1,.36,1)!important}
:host .wa-agent-operation-pointer__glyph{fill:url(#wa-agent-pointer-fill)!important;stroke:#ffffff!important;stroke-width:2.6px!important;stroke-linejoin:round!important;stroke-linecap:round!important}
:host .wa-agent-operation-pointer__sheen{pointer-events:none!important}
:host .wa-agent-operation-pointer__ring{position:absolute!important;width:62px!important;height:62px!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__ring::before,:host .wa-agent-operation-pointer__ring::after{content:""!important;position:absolute!important;inset:0!important;box-sizing:border-box!important;border:2.5px solid #38bdf8!important;border-radius:50%!important;opacity:0;transform:scale(.22);transform-origin:center!important}
:host .wa-agent-operation-pointer__ring::before{background:radial-gradient(circle,rgba(56,189,248,.26),transparent 68%)!important}
:host .wa-agent-operation-pointer__ring::after{border-color:#6366f1!important}
:host([data-effect="right-click"]) .wa-agent-operation-pointer__ring::before{border-color:#f59e0b!important;background:radial-gradient(circle,rgba(245,158,11,.26),transparent 68%)!important}
:host([data-effect="right-click"]) .wa-agent-operation-pointer__ring::after{border-color:#a855f7!important}
:host([data-effect="type"]) .wa-agent-operation-pointer__ring::before,
:host([data-effect="script"]) .wa-agent-operation-pointer__ring::before{border-color:#10b981!important;background:radial-gradient(circle,rgba(16,185,129,.22),transparent 68%)!important}
:host([data-effect="type"]) .wa-agent-operation-pointer__ring::after,
:host([data-effect="script"]) .wa-agent-operation-pointer__ring::after{border-color:#38bdf8!important}
/* Single unified action tag tucked neatly beside the cursor (no backdrop-filter to avoid GPU readback) */
:host .wa-agent-operation-pointer__badge{position:absolute!important;left:0!important;top:0!important;display:inline-flex!important;align-items:center!important;gap:6px!important;max-width:220px!important;padding:4px 10px!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:999px!important;background:rgba(15,23,42,.94)!important;color:#f8fafc!important;box-shadow:0 6px 16px rgba(15,23,42,.26)!important;font-size:11.5px!important;font-weight:600!important;line-height:16px!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;pointer-events:none!important;opacity:0!important;visibility:hidden!important;transform:translate3d(0,4px,0) scale(.92)!important;transition:opacity 160ms ease,transform 180ms cubic-bezier(.16,1,.3,1),left var(--wa-pointer-move-duration,220ms) cubic-bezier(.16,1,.3,1),top var(--wa-pointer-move-duration,220ms) cubic-bezier(.16,1,.3,1),visibility 0s linear 160ms!important}
:host .wa-agent-operation-pointer__badge.is-shown{opacity:1!important;visibility:visible!important;transform:translate3d(0,0,0) scale(1)!important;transition-delay:0s!important}
:host .wa-agent-operation-pointer__badge-dot{display:inline-block!important;width:6px!important;height:6px!important;border-radius:999px!important;background:#38bdf8!important;flex:none!important}
:host .wa-agent-operation-pointer__badge[data-kind="key"]{padding:3px 9px!important;border-radius:7px!important;border-color:rgba(255,255,255,.22)!important;border-bottom:2.5px solid rgba(148,163,184,.55)!important;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace!important;font-size:11.5px!important;letter-spacing:.02em!important}
:host .wa-agent-operation-pointer__badge[data-kind="right-click"]{border-color:rgba(245,158,11,.48)!important;color:#fde68a!important}
:host .wa-agent-operation-pointer__badge[data-kind="right-click"] .wa-agent-operation-pointer__badge-dot{background:#c084fc!important}
:host .wa-agent-operation-pointer__badge[data-kind="script"]{border-color:rgba(16,185,129,.45)!important;color:#a7f3d0!important}
:host .wa-agent-operation-pointer__badge[data-kind="script"] .wa-agent-operation-pointer__badge-dot{background:#10b981!important}
:host .wa-agent-operation-pointer__badge[data-kind="scroll"] .wa-agent-operation-pointer__badge-arrow{display:inline-block!important;animation:wa-agent-operation-pointer-scroll-bob 520ms ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__badge[data-kind="scroll-up"] .wa-agent-operation-pointer__badge-arrow{display:inline-block!important;animation:wa-agent-operation-pointer-scroll-bob-up 520ms ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__badge svg{display:block!important;width:13px!important;height:13px!important;flex:none!important}
/* Only the hovering close affordance can receive input. The arrow remains transparent to clicks. */
:host .wa-agent-operation-pointer__close{position:absolute;width:24px;height:24px;border:0;padding:0;border-radius:50%;background:transparent;cursor:pointer;display:grid;place-items:center;opacity:0;visibility:hidden;pointer-events:none;transition:opacity 90ms,visibility 0s linear 90ms}
:host .wa-agent-operation-pointer__close::before{content:"×";transform:scale(.94);transition:transform 90ms;display:grid;place-items:center;width:16px;height:16px;border-radius:50%;font:500 14px/1 system-ui;color:#475569;background:#fff;border:1px solid #cbd5e1;box-shadow:0 1px 5px #0f172a30}
@media(prefers-color-scheme:dark){:host .wa-agent-operation-pointer__close::before{background:#24252c;color:#e2e8f0;border-color:#525461}}
:host .wa-agent-operation-pointer__close:is(:hover,:focus-visible)::before{color:#fff;background:#4f46e5;border-color:#4338ca}
:host(.is-visible:not(.is-hud-overlap)) .wa-agent-operation-pointer__close.is-shown{opacity:1;visibility:visible;pointer-events:auto;transition:opacity 120ms}
:host .wa-agent-operation-pointer__close.is-shown::before{transform:none;transition-duration:120ms}
:host([data-passthrough="1"]) .wa-agent-operation-pointer__close{pointer-events:none!important}
:host .wa-agent-operation-pointer__highlight{position:absolute!important;inset:0!important;pointer-events:none!important;overflow:visible!important}
:host .wa-agent-operation-pointer__highlight-rect{position:absolute!important;box-sizing:border-box!important;pointer-events:none!important;border:1px solid rgba(99,102,241,.72)!important;border-radius:8px;background:rgba(99,102,241,.04)!important;box-shadow:0 0 0 3px rgba(129,140,248,.1)!important;opacity:0!important;transform:scale(.985)!important;transform-origin:center!important;transition:opacity 160ms cubic-bezier(.16,1,.3,1),transform 180ms cubic-bezier(.16,1,.3,1)!important;isolation:isolate!important}
:host .wa-agent-operation-pointer__highlight-rect::before{content:""!important;position:absolute!important;inset:-1px!important;padding:1.5px!important;border-radius:inherit!important;background:linear-gradient(115deg,#60a5fa,#818cf8 55%,#a78bfa)!important;mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0)!important;mask-composite:exclude!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__highlight-rect::after{content:""!important;position:absolute!important;inset:-6px!important;border-radius:inherit!important;background:radial-gradient(ellipse at 20% 50%,rgba(96,165,250,.11),transparent 65%),radial-gradient(ellipse at 80% 50%,rgba(167,139,250,.09),transparent 65%)!important;z-index:-1!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__highlight[data-effect="script"] .wa-agent-operation-pointer__highlight-rect{border-color:rgba(16,185,129,.72)!important;background:rgba(16,185,129,.05)!important;box-shadow:0 0 0 3px rgba(16,185,129,.12)!important}
:host .wa-agent-operation-pointer__highlight[data-effect="script"] .wa-agent-operation-pointer__highlight-rect::before{background:linear-gradient(115deg,#10b981,#38bdf8 55%,#818cf8)!important}
:host .wa-agent-operation-pointer__highlight[data-effect="right-click"] .wa-agent-operation-pointer__highlight-rect{border-color:rgba(245,158,11,.72)!important;background:rgba(245,158,11,.05)!important}
:host .wa-agent-operation-pointer__highlight[data-effect="right-click"] .wa-agent-operation-pointer__highlight-rect::before{background:linear-gradient(115deg,#f59e0b,#ec4899 55%,#a855f7)!important}
:host .wa-agent-operation-pointer__highlight.is-active .wa-agent-operation-pointer__highlight-rect{opacity:1!important;transform:scale(1)!important}
:host .wa-agent-operation-pointer__highlight.is-fading .wa-agent-operation-pointer__highlight-rect{opacity:0!important;transform:scale(.995)!important}
:host .wa-agent-operation-pointer__burst{position:absolute!important;left:0!important;top:0!important;width:0!important;height:0!important;pointer-events:none!important;overflow:visible!important}
:host .wa-agent-operation-pointer__spark{position:absolute!important;left:-2px!important;top:-2px!important;opacity:0;pointer-events:none!important;will-change:transform,opacity!important}
:host .wa-agent-operation-pointer__spark[data-shape="pill"]{width:6px!important;height:2.5px!important;border-radius:999px!important}
:host .wa-agent-operation-pointer__spark[data-shape="dot"]{width:4.5px!important;height:4.5px!important;border-radius:50%!important}
:host .wa-agent-operation-pointer__spark[data-shape="diamond"]{width:5px!important;height:5px!important;border-radius:1.5px!important}
:host .wa-agent-operation-pointer__burst.is-bursting .wa-agent-operation-pointer__spark{animation:wa-agent-operation-pointer-spark var(--wa-pointer-burst-duration,680ms) var(--wa-spark-delay,0ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host(.is-hud-overlap) .wa-agent-operation-pointer__burst{opacity:0!important;visibility:hidden!important}
:host(.is-clicking) .wa-agent-operation-pointer__ring::before{animation:wa-agent-operation-pointer-ripple var(--wa-pointer-ripple-duration,1050ms) cubic-bezier(.22,.61,.36,1) forwards!important}
:host(.is-clicking) .wa-agent-operation-pointer__ring::after{animation:wa-agent-operation-pointer-ripple var(--wa-pointer-ripple-duration,1050ms) 160ms cubic-bezier(.22,.61,.36,1) forwards!important}
@keyframes wa-agent-operation-pointer-spark{0%{opacity:0;transform:translate3d(0,0,0) scale(.5) rotate(0deg)}18%{opacity:.62;transform:translate3d(calc(var(--wa-dx) * .28),calc(var(--wa-dy) * .28),0) scale(1) rotate(calc(var(--wa-rot) * .3))}55%{opacity:.42;transform:translate3d(calc(var(--wa-dx) * .54),calc(var(--wa-dy) * .54 + 2px),0) scale(.85) rotate(calc(var(--wa-rot) * .7))}100%{opacity:0;transform:translate3d(calc(var(--wa-dx) * .68),calc(var(--wa-dy) * .68 + 6px),0) scale(.4) rotate(calc(var(--wa-rot) * 1.0))}}
@keyframes wa-agent-operation-pointer-ambient-pulse{0%{opacity:.78}40%{opacity:1}100%{opacity:.88}}
@keyframes wa-agent-operation-pointer-edge-glow{0%{opacity:.46}100%{opacity:1}}
@keyframes wa-agent-operation-pointer-beam-ltr{0%{opacity:0;transform:translate3d(-110%,0,0)}12%{opacity:.95}88%{opacity:.95}100%{opacity:0;transform:translate3d(250%,0,0)}}
@keyframes wa-agent-operation-pointer-beam-rtl{0%{opacity:0;transform:translate3d(250%,0,0)}12%{opacity:.95}88%{opacity:.95}100%{opacity:0;transform:translate3d(-110%,0,0)}}
@keyframes wa-agent-operation-pointer-scan{0%{opacity:0;transform:translate3d(0,-56px,0)}14%{opacity:.92}82%{opacity:.75}100%{opacity:0;transform:translate3d(0,100vh,0)}}
@keyframes wa-agent-operation-pointer-press{0%{transform:translate3d(0,0,0) scale(1)}35%{transform:translate3d(0,1.5px,0) scale(.88) rotate(-4deg)}100%{transform:translate3d(0,0,0) scale(1)}}
@keyframes wa-agent-operation-pointer-scroll-bob{from{transform:translateY(-2px)}to{transform:translateY(2.5px)}}
@keyframes wa-agent-operation-pointer-scroll-bob-up{from{transform:translateY(2.5px)}to{transform:translateY(-2px)}}
@keyframes wa-agent-operation-pointer-ripple{0%{opacity:.92;transform:scale(.18)}100%{opacity:0;transform:scale(2.45)}}
@keyframes wa-agent-operation-pointer-flow{from{transform:translate3d(-2%,0,0) scale(.98)}to{transform:translate3d(2%,1%,0) scale(1.04)}}
@keyframes wa-agent-operation-pointer-trail-fade{0%{opacity:.85}75%{opacity:.38}100%{opacity:0}}
@keyframes wa-agent-operation-pointer-dot-fade{0%{opacity:.95;transform:scale(1)}100%{opacity:0;transform:scale(.6)}}
@keyframes wa-agent-operation-pointer-badge-in{from{opacity:0;transform:translate3d(0,3px,0) scale(.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
/* Higher specificity keeps reduced motion above every operation-phase animation. */
:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]),:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *,:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *::before,:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *::after{animation:none!important;transition:none!important}
:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"].is-clicking) .wa-agent-operation-pointer__ring::before{opacity:.45!important;transform:scale(.7)!important}
@media (prefers-reduced-motion:reduce){:host([data-duoflow-pointer-root][data-duoflow-pointer-root]),:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *,:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *::before,:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *::after{animation:none!important;transition:none!important}:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) .wa-agent-operation-pointer__highlight-rect{transform:none!important}:host([data-duoflow-pointer-root][data-duoflow-pointer-root].is-clicking) .wa-agent-operation-pointer__ring::before{opacity:.45!important;transform:scale(.7)!important}}
@media (forced-colors:active){:host .wa-agent-operation-pointer__glyph{fill:Canvas!important;stroke:CanvasText!important}:host .wa-agent-operation-pointer__sheen,:host .wa-agent-operation-pointer__thinking-halo,:host .wa-agent-operation-pointer__burst,:host .wa-agent-operation-pointer__ambient,:host .wa-agent-operation-pointer__scan,:host .wa-agent-operation-pointer__highlight-rect::before,:host .wa-agent-operation-pointer__highlight-rect::after{display:none!important}:host .wa-agent-operation-pointer__highlight-rect{border-color:Highlight!important}}
.wa-agent-operation-pointer__cursor{transition:transform var(--wa-pointer-move-duration,220ms) cubic-bezier(.16,1,.3,1)!important}

  `.trim();
}

function installStyle(document: Document, parent: ShadowRoot): HTMLStyleElement {
  const existing = parent.getElementById(POINTER_STYLE_ID);
  if (existing instanceof HTMLStyleElement) return existing;
  const style = document.createElement("style");
  style.id = POINTER_STYLE_ID;
  style.dataset.duoflowOwned = "true";
  style.textContent = styleText();
  parent.append(style);
  return style;
}

const pointerToastTimers = new WeakMap<
  Document,
  {
    dismiss?: ReturnType<typeof setTimeout>;
    remove?: ReturnType<typeof setTimeout>;
  }
>();

function dismissPointerHiddenToast(document: Document): void {
  const timers = pointerToastTimers.get(document);
  if (timers) {
    if (timers.dismiss !== undefined) clearTimeout(timers.dismiss);
    if (timers.remove !== undefined) clearTimeout(timers.remove);
    pointerToastTimers.delete(document);
  }
  document.getElementById(POINTER_HIDDEN_TOAST_ID)?.remove();
}

function showPointerHiddenToast(document: Document, reducedMotion: boolean): void {
  dismissPointerHiddenToast(document);
  const host = document.createElement("div");
  host.id = POINTER_HIDDEN_TOAST_ID;
  host.dataset.duoflowOwned = "duoflow";
  host.dataset.duoflowSurface = "operation-pointer-toast";
  host.setAttribute("aria-live", "polite");
  for (const [key, value] of Object.entries({
    all: "initial",
    position: "fixed",
    left: "50%",
    top: "18px",
    "z-index": "2147483644",
    "pointer-events": "none",
  })) {
    host.style.setProperty(key, value, "important");
  }
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
:host{position:fixed!important;left:50%!important;top:18px!important;z-index:2147483644!important;pointer-events:none!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important}
.toast{display:inline-flex!important;align-items:center!important;gap:8px!important;max-width:calc(100vw - 32px)!important;padding:8px 14px!important;border:1px solid rgba(129,140,248,.34)!important;border-radius:999px!important;background:rgba(15,23,42,.94)!important;color:#f8fafc!important;box-shadow:0 10px 28px rgba(15,23,42,.28),0 2px 6px rgba(15,23,42,.18)!important;font-size:12.5px!important;line-height:1.35!important;white-space:nowrap!important;opacity:0;transform:translate3d(-50%,-6px,0);transition:opacity 180ms cubic-bezier(.16,1,.3,1),transform 180ms cubic-bezier(.16,1,.3,1)!important}
.toast.is-shown{opacity:1;transform:translate3d(-50%,0,0)}
.dot{width:7px!important;height:7px!important;border-radius:50%!important;background:#818cf8!important;box-shadow:0 0 0 3px rgba(99,102,241,.24)!important;flex:none!important}
.title{font-weight:600!important;color:#f8fafc!important}
.sep{color:rgba(148,163,184,.55)!important}
.hint{color:#cbd5e1!important;font-weight:400!important}
@media(prefers-reduced-motion:reduce){.toast{transition:none!important;transform:translate3d(-50%,0,0)!important}}
  `.trim();
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "status");
  if (reducedMotion) {
    toast.style.setProperty("transition", "none", "important");
    toast.style.setProperty("transform", "translate3d(-50%,0,0)", "important");
  }
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.setAttribute("aria-hidden", "true");
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = "已隐藏 Agent 操作指针";
  const sep = document.createElement("span");
  sep.className = "sep";
  sep.setAttribute("aria-hidden", "true");
  sep.textContent = "·";
  const hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "可在设置中重新开启";
  toast.append(dot, title, sep, hint);
  shadow.append(style, toast);
  (document.documentElement ?? document.body)?.append(host);

  if (reducedMotion) {
    toast.classList.add("is-shown");
  } else {
    void toast.getBoundingClientRect();
    toast.classList.add("is-shown");
  }

  const timers: {
    dismiss?: ReturnType<typeof setTimeout>;
    remove?: ReturnType<typeof setTimeout>;
  } = {};
  timers.dismiss = setTimeout(() => {
    toast.classList.remove("is-shown");
    if (reducedMotion) {
      dismissPointerHiddenToast(document);
      return;
    }
    timers.remove = setTimeout(() => {
      dismissPointerHiddenToast(document);
    }, 200);
  }, POINTER_HIDDEN_TOAST_DURATION_MS);
  pointerToastTimers.set(document, timers);
}

function createPointerRoot(document: Document): {
  root: HTMLElement;
  scan: HTMLElement;
  trail: SVGSVGElement;
  cursor: HTMLElement;
  ring: HTMLElement;
  burst: HTMLElement;
  sparks: HTMLElement[];
  badge: HTMLElement;
  highlight: HTMLElement;
  shadow: ShadowRoot;
  closeButton: HTMLButtonElement;
  glyph: SVGPathElement;
} {
  // Remove any orphaned pointer root left behind by a previous extension reload or remount so
  // two cursors can never coexist in the same document.
  for (const stale of document.querySelectorAll<HTMLElement>(
    `#${POINTER_ROOT_ID}, [data-duoflow-pointer-root]`,
  )) {
    stale.remove();
  }
  const root = document.createElement("div");
  root.id = POINTER_ROOT_ID;
  root.dataset.duoflowOwned = "duoflow";
  root.dataset.duoflowPointerRoot = "true";
  root.dataset.duoflowSurface = "operation-pointer";
  for (const [key, value] of Object.entries({
    all: "initial",
    display: "block",
    position: "fixed",
    inset: "0",
    zIndex: "2147483643",
    pointerEvents: "none",
    contain: "layout style paint",
    opacity: "0",
    visibility: "hidden",
  })) {
    const property = key.replace(/[A-Z]/gu, (char) => `-${char.toLowerCase()}`);
    root.style.setProperty(property, value, "important");
  }
  const shadow = root.attachShadow({ mode: "open" });
  const ambient = document.createElement("div");
  ambient.className = "wa-agent-operation-pointer__ambient";
  ambient.setAttribute("aria-hidden", "true");
  for (const edge of ["top", "right", "bottom", "left"] as const) {
    const strip = document.createElement("span");
    strip.className = "wa-agent-operation-pointer__ambient-edge";
    strip.dataset.edge = edge;
    ambient.append(strip);
  }
  for (const edge of ["top", "bottom"] as const) {
    const beam = document.createElement("span");
    beam.className = "wa-agent-operation-pointer__ambient-beam";
    beam.dataset.edge = edge;
    ambient.append(beam);
  }

  const scan = document.createElement("div");
  scan.className = "wa-agent-operation-pointer__scan";
  scan.setAttribute("aria-hidden", "true");

  const trail = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  trail.classList.add("wa-agent-operation-pointer__trail");
  trail.setAttribute("aria-hidden", "true");

  const cursor = document.createElement("div");
  cursor.className = "wa-agent-operation-pointer__cursor";
  const thinkingHalo = document.createElement("span");
  thinkingHalo.className = "wa-agent-operation-pointer__thinking-halo";
  thinkingHalo.setAttribute("aria-hidden", "true");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("wa-agent-operation-pointer__icon");
  svg.setAttribute("viewBox", "0 0 48 52");
  svg.setAttribute("width", String(POINTER_CURSOR_WIDTH));
  svg.setAttribute("height", String(POINTER_CURSOR_HEIGHT));
  svg.setAttribute("aria-hidden", "true");
  const arrowPathD =
    "M 7.8 8.5 Q 7.0 5.0 10.2 6.6 L 37.1 19.6 Q 40.0 21.0 37.0 22.2 L 28.4 25.6 Q 24.5 27.2 22.6 31.0 L 17.4 41.2 Q 16.0 44.0 15.3 40.9 Z";
  const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
  const fillGradient = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
  fillGradient.id = "wa-agent-pointer-fill";
  fillGradient.setAttribute("x1", "6");
  fillGradient.setAttribute("y1", "5");
  fillGradient.setAttribute("x2", "36");
  fillGradient.setAttribute("y2", "42");
  fillGradient.setAttribute("gradientUnits", "userSpaceOnUse");
  for (const [offset, color] of [
    ["0%", "#38bdf8"],
    ["48%", "#5b5ef5"],
    ["100%", "#4338ca"],
  ] as const) {
    const stop = document.createElementNS("http://www.w3.org/2000/svg", "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", color);
    fillGradient.append(stop);
  }
  const sheenGradient = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
  sheenGradient.id = "wa-agent-pointer-sheen";
  sheenGradient.setAttribute("x1", "8");
  sheenGradient.setAttribute("y1", "6");
  sheenGradient.setAttribute("x2", "26");
  sheenGradient.setAttribute("y2", "24");
  sheenGradient.setAttribute("gradientUnits", "userSpaceOnUse");
  for (const [offset, opacity] of [
    ["0%", "0.46"],
    ["100%", "0"],
  ] as const) {
    const stop = document.createElementNS("http://www.w3.org/2000/svg", "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", "#ffffff");
    stop.setAttribute("stop-opacity", opacity);
    sheenGradient.append(stop);
  }
  const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clipPath.id = "wa-agent-pointer-clip";
  const clipShape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  clipShape.setAttribute("d", arrowPathD);
  clipPath.append(clipShape);
  defs.append(fillGradient, sheenGradient, clipPath);
  svg.append(defs);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.classList.add("wa-agent-operation-pointer__glyph");
  path.setAttribute("d", arrowPathD);
  path.setAttribute("fill", "url(#wa-agent-pointer-fill)");
  path.setAttribute("stroke", "#ffffff");
  path.setAttribute("stroke-width", "2.6");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("stroke-linecap", "round");
  const sheen = document.createElementNS("http://www.w3.org/2000/svg", "path");
  sheen.classList.add("wa-agent-operation-pointer__sheen");
  sheen.setAttribute("d", "M 7 5 L 40 21 L 24.5 27.2 Z");
  sheen.setAttribute("fill", "url(#wa-agent-pointer-sheen)");
  sheen.setAttribute("clip-path", "url(#wa-agent-pointer-clip)");
  svg.append(path, sheen);
  const ring = document.createElement("span");
  ring.className = "wa-agent-operation-pointer__ring";
  const burst = document.createElement("div");
  burst.className = "wa-agent-operation-pointer__burst";
  burst.setAttribute("aria-hidden", "true");
  const sparks: HTMLElement[] = SPARK_BURST_SPECS.map((spec) => {
    const spark = document.createElement("span");
    spark.className = "wa-agent-operation-pointer__spark";
    spark.dataset.shape = spec.shape;
    spark.style.setProperty("--wa-dx", `${spec.dx}px`);
    spark.style.setProperty("--wa-dy", `${spec.dy}px`);
    spark.style.setProperty("--wa-rot", `${spec.rot}deg`);
    spark.style.setProperty("--wa-spark-delay", `${spec.delay}ms`);
    burst.append(spark);
    return spark;
  });
  const badge = document.createElement("div");
  badge.className = "wa-agent-operation-pointer__badge";
  badge.setAttribute("aria-hidden", "true");
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "wa-agent-operation-pointer__close";
  closeButton.setAttribute("aria-label", "隐藏 Agent 操作指针");
  cursor.append(thinkingHalo, svg);
  const highlight = document.createElement("div");
  highlight.className = "wa-agent-operation-pointer__highlight";
  highlight.dataset.duoflowOwned = "duoflow";
  highlight.dataset.duoflowSurface = "operation-pointer";
  highlight.style.pointerEvents = "none";
  shadow.append(ambient, scan, trail, highlight, ring, burst, cursor, badge, closeButton);
  (document.documentElement ?? document.body)?.append(root);
  return {
    root,
    scan,
    trail,
    cursor,
    ring,
    burst,
    sparks,
    badge,
    highlight,
    shadow,
    closeButton,
    glyph: path,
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
  let engageIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let engageIdleDeadline: number | undefined;
  let pulseTimer: ReturnType<typeof setTimeout> | undefined;
  let burstTimer: ReturnType<typeof setTimeout> | undefined;
  let passthroughTimer: ReturnType<typeof setTimeout> | undefined;
  let doubleClickTimer: ReturnType<typeof setTimeout> | undefined;
  let badgeTimer: ReturnType<typeof setTimeout> | undefined;
  let scanTimer: ReturnType<typeof setTimeout> | undefined;
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  let highlightRemoveTimer: ReturnType<typeof setTimeout> | undefined;
  const trailTimers = new Set<ReturnType<typeof setTimeout>>();
  let lastTrailPoint: { x: number; y: number } | undefined;
  let lastPlacedPoint: { x: number; y: number } | undefined;
  let lastKnownHref = window.location?.href ?? "";
  let pace: "normal" | "demo" = options.pace === "demo" ? "demo" : "normal";
  const paceFactor = () => (pace === "demo" ? 1.8 : 1);
  const {
    root,
    scan,
    trail,
    cursor,
    ring,
    burst,
    sparks,
    badge,
    highlight,
    shadow,
    closeButton,
    glyph,
  } = createPointerRoot(document);
  root.dataset.reducedMotion = String(reducedMotion);
  const style = installStyle(document, shadow);
  let activity: OperationPointerActivity = {
    phase: "idle",
    active: false,
  };
  let hiding = false;
  let closeGeneration = 0;
  let position = readPosition(window) ?? defaultPosition(window);
  /**
   * True while the pointer is being placed without an element to follow (initialize, a restored
   * stored position, or an explicit moveTo). Following a real element clears it, so the pointer
   * stays next to that element even when it sits in the page's top-left prose area.
   */
  let relocating = true;
  let hasExplicitMove = false;
  let activeTargetRect: { left: number; top: number; right: number; bottom: number } | undefined;
  const layoutPointer = () => {
    if (disposed) return;
    const width = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1024);
    const height = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 768);
    // Keep the cursor within the current visible viewport (e.g. after a window resize).
    if (position.x > width || position.y > height || position.x < 0 || position.y < 0) {
      const clampedInView = relocating
        ? defaultPosition(window)
        : clampPosition(position.x, position.y, window);
      if (clampedInView.x !== position.x || clampedInView.y !== position.y) {
        position = clampedInView;
        placeCursor(clampedInView.x, clampedInView.y);
      }
    }

    // When the pointer has no live element to follow (`relocating`), keep the parked cursor clear
    // of top-left page prose and any open DuoFlow panel.
    const region = proseRegion(document, window);
    const panelRect = openPanelRect(document);
    if (relocating) {
      const overlapsPanel =
        panelRect !== undefined &&
        position.x > panelRect.left - POINTER_CURSOR_WIDTH - 16 &&
        position.y > panelRect.top - POINTER_CURSOR_HEIGHT - 16;
      const inTopLeftProse = landsOnProse(position.x, position.y, region);
      if (overlapsPanel || inTopLeftProse) {
        const parked = panelRect
          ? clampPosition(
              Math.max(POINTER_EDGE, panelRect.left - POINTER_CURSOR_WIDTH - 24),
              Math.max(POINTER_EDGE, panelRect.bottom - POINTER_CURSOR_HEIGHT - 24),
              window,
            )
          : defaultPosition(window);
        if (parked.x !== position.x || parked.y !== position.y) {
          position = parked;
          placeCursor(parked.x, parked.y);
        }
      }
    }

    const hudRects: DOMRect[] = [];
    for (const host of document.querySelectorAll<HTMLElement>("[data-duoflow-root]")) {
      const candidates =
        host.shadowRoot?.querySelectorAll<HTMLElement>(
          ".mini-composer, .mini-answer, .mini-queued",
        ) ?? [];
      for (const entry of candidates) {
        const rect = entry.getBoundingClientRect();
        if (!rect?.width || !rect.height) continue;
        hudRects.push(rect);
      }
    }
    // R8 #6: the arrow parked on the mini HUD hides its unread dot and eats clicks on the
    // card. When the pointer lands inside the HUD footprint, fade the whole overlay out
    // (immediately under reduced motion); moving back out reveals it again.
    const pointerInHud = hudRects.some(
      (rect) =>
        position.x >= rect.left &&
        position.x <= rect.right &&
        position.y >= rect.top &&
        position.y <= rect.bottom,
    );
    root.classList.toggle("is-hud-overlap", pointerInHud);
    if (pointerInHud) dismissClose();
    if (badge.classList.contains("is-shown")) placeBadge(position.x, position.y);
  };
  const onViewportResize = () => {
    dismissClose();
    if (disposed) return;
    if (relocating) {
      const next = !hasExplicitMove
        ? defaultPosition(window)
        : (() => {
            const { width, height } = viewportSize(window);
            const maxX = Math.max(
              POINTER_EDGE + POINTER_HOTSPOT_X,
              width - (POINTER_CURSOR_WIDTH - POINTER_HOTSPOT_X) - POINTER_EDGE,
            );
            const maxY = Math.max(
              POINTER_EDGE + POINTER_HOTSPOT_Y,
              height - (POINTER_CURSOR_HEIGHT - POINTER_HOTSPOT_Y) - POINTER_EDGE,
            );
            return {
              x: Math.max(POINTER_EDGE + POINTER_HOTSPOT_X, Math.min(maxX, position.x)),
              y: Math.max(POINTER_EDGE + POINTER_HOTSPOT_Y, Math.min(maxY, position.y)),
            };
          })();
      if (next.x !== position.x || next.y !== position.y) {
        position = next;
        placeCursor(next.x, next.y);
        cursor.style.setProperty("--wa-pointer-move-duration", "0ms");
        badge.style.setProperty("--wa-pointer-move-duration", "0ms");
      }
    }
    layoutPointer();
  };
  window.addEventListener("resize", onViewportResize);
  window.visualViewport?.addEventListener("resize", onViewportResize);
  // The panel can open or close while the pointer sits idle, which changes what the pointer must
  // avoid. The panel mounts *inside* a UI host's shadow root, so a document-level observer never
  // sees it; observe each host's shadow root instead.
  const panelObservers: MutationObserver[] = [];
  const panelListeners: Array<() => void> = [];
  if (typeof MutationObserver === "function") {
    const watchedRoots = new Set<ShadowRoot>();
    const watchHosts = () => {
      for (const host of document.querySelectorAll<HTMLElement>("[data-duoflow-root]")) {
        const root = host.shadowRoot;
        if (!root || watchedRoots.has(root)) continue;
        watchedRoots.add(root);
        let sawPanel = root.querySelector(".wa-page-panel") !== null;
        let sawHud = root.querySelector(".mini-composer, .mini-queued") !== null;
        const observer = new MutationObserver((records) => {
          if (disposed) return;
          const hasPanel = root.querySelector(".wa-page-panel") !== null;
          const hasHud = root.querySelector(".mini-composer, .mini-queued") !== null;
          const panelChanged = records.some(
            (record) =>
              record.type === "attributes" &&
              record.target instanceof HTMLElement &&
              record.target.matches(
                ".wa-page-panel, [data-mini-hud], .mini-composer, .mini-answer, .mini-queued",
              ),
          );
          if (hasPanel === sawPanel && hasHud === sawHud && !panelChanged) return;
          sawPanel = hasPanel;
          sawHud = hasHud;
          layoutPointer();
        });
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["style", "class", "hidden", "data-running", "data-exiting"],
        });
        const onPanelTransitionEnd = (event: Event) => {
          if (event.target instanceof HTMLElement && event.target.matches(".wa-page-panel"))
            layoutPointer();
        };
        root.addEventListener("transitionend", onPanelTransitionEnd);
        panelListeners.push(() => root.removeEventListener("transitionend", onPanelTransitionEnd));
        panelObservers.push(observer);
      }
    };
    watchHosts();
    // Hosts themselves can be (re)mounted on navigation.
    const hostObserver = new MutationObserver(() => watchHosts());
    hostObserver.observe(document.documentElement, { childList: true });
    panelObservers.push(hostObserver);
  }
  const clearTrail = () => {
    for (const timer of trailTimers) clearTimeout(timer);
    trailTimers.clear();
    lastTrailPoint = undefined;
    trail.replaceChildren();
  };
  const syncRouteChange = (fromHistory = false) => {
    const currentHref = window.location?.href ?? "";
    if (!fromHistory && currentHref === lastKnownHref) return;
    if (currentHref !== lastKnownHref) {
      lastKnownHref = currentHref;
      clearTrail();
      removeHighlight(true);
      activeTargetRect = undefined;
    }
    if (fromHistory && pageEngaged && activity.active && enabled && !hiding && !disposed) {
      showActionBadge("hover", "← 返回上一页", position.x, position.y);
    }
  };
  const onPopState = () => syncRouteChange(true);
  const onHashChange = () => syncRouteChange(false);
  window.addEventListener("popstate", onPopState);
  window.addEventListener("hashchange", onHashChange);
  const recordTrailStep = (x: number, y: number) => {
    if (disposed || !enabled || hiding || reducedMotion) return;
    const ttl = Math.round(TRAIL_TTL_MS * paceFactor());
    const created: SVGElement[] = [];
    if (lastTrailPoint) {
      const dx = x - lastTrailPoint.x;
      const dy = y - lastTrailPoint.y;
      const dist = Math.hypot(dx, dy);
      if (dist >= 12) {
        const midX = (lastTrailPoint.x + x) / 2;
        const midY = (lastTrailPoint.y + y) / 2;
        const arc = Math.min(28, dist * 0.14);
        const ctrlX = midX - (dy / dist) * arc;
        const ctrlY = midY + (dx / dist) * arc;
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.classList.add("wa-agent-operation-pointer__trail-path");
        path.style.setProperty("--wa-pointer-trail-duration", `${ttl}ms`);
        path.setAttribute(
          "d",
          `M ${lastTrailPoint.x.toFixed(1)} ${lastTrailPoint.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`,
        );
        trail.append(path);
        created.push(path);
      }
    }
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.classList.add("wa-agent-operation-pointer__trail-dot");
    dot.style.setProperty("--wa-pointer-trail-duration", `${ttl}ms`);
    dot.setAttribute("cx", x.toFixed(1));
    dot.setAttribute("cy", y.toFixed(1));
    dot.setAttribute("r", "3");
    trail.append(dot);
    created.push(dot);
    lastTrailPoint = { x, y };
    while (trail.childNodes.length > TRAIL_MAX_NODES) {
      trail.firstChild?.remove();
    }
    const timer = setTimeout(() => {
      trailTimers.delete(timer);
      for (const node of created) node.remove();
    }, ttl + 40);
    trailTimers.add(timer);
  };
  const placeBadge = (x: number, y: number) => {
    const { width, height } = viewportSize(window);
    const badgeRect = badge.getBoundingClientRect();
    const textLen = (badge.textContent ?? "").trim().length;
    const estimatedWidth = Math.min(220, Math.max(64, textLen * 12 + 30));
    const badgeWidth = Math.min(
      Math.max(40, width - POINTER_EDGE * 2),
      badge.offsetWidth || badgeRect.width || estimatedWidth,
    );
    const badgeHeight = Math.min(
      Math.max(24, height - POINTER_EDGE * 2),
      badge.offsetHeight || badgeRect.height || 26,
    );
    const maxLeft = Math.max(POINTER_EDGE, width - badgeWidth - POINTER_EDGE);
    const maxTop = Math.max(POINTER_EDGE, height - badgeHeight - POINTER_EDGE);
    const clampLeft = (value: number) => Math.max(POINTER_EDGE, Math.min(maxLeft, value));
    const clampTop = (value: number) => Math.max(POINTER_EDGE, Math.min(maxTop, value));
    const defaultLeft = clampLeft(
      x + POINTER_TAG_GAP_X + badgeWidth <= width - POINTER_EDGE
        ? x + POINTER_TAG_GAP_X
        : x - badgeWidth - 12,
    );
    const defaultTop = clampTop(
      y + POINTER_TAG_GAP_Y + badgeHeight <= height - POINTER_EDGE
        ? y + POINTER_TAG_GAP_Y
        : y - badgeHeight - 12,
    );
    let left = defaultLeft;
    let top = defaultTop;
    const avoidBoxes: Array<{ left: number; top: number; right: number; bottom: number }> = [];
    if (activeTargetRect) avoidBoxes.push(activeTargetRect);
    const overlapsBoxes = (candidateLeft: number, candidateTop: number) =>
      avoidBoxes.some((box) =>
        intersects(candidateLeft, candidateTop, badgeWidth, badgeHeight, box),
      );
    if (overlapsBoxes(left, top)) {
      const target = activeTargetRect ?? { left: x - 8, top: y - 8, right: x + 8, bottom: y + 8 };
      const candidates: Array<{ left: number; top: number }> = [
        { left: clampLeft(Math.max(x + POINTER_TAG_GAP_X, target.left)), top: target.bottom + 8 },
        { left: clampLeft(x + 28), top: target.top - badgeHeight - 8 },
        { left: clampLeft(x - badgeWidth - 12), top: target.top - badgeHeight - 8 },
        { left: target.right + 10, top: clampTop(y - badgeHeight / 2) },
        { left: target.left - badgeWidth - 10, top: clampTop(y - badgeHeight / 2) },
        { left: clampLeft(x), top: POINTER_EDGE },
      ];
      const clear = candidates.find(
        (slot) =>
          slot.left >= POINTER_EDGE &&
          slot.left + badgeWidth <= width - POINTER_EDGE &&
          slot.top >= POINTER_EDGE &&
          slot.top + badgeHeight <= height - POINTER_EDGE &&
          !overlapsBoxes(slot.left, slot.top),
      );
      if (clear) {
        left = clear.left;
        top = clear.top;
      }
    }
    left = clampLeft(left);
    top = clampTop(top);
    badge.style.setProperty("left", `${Math.round(left)}px`, "important");
    badge.style.setProperty("top", `${Math.round(top)}px`, "important");
  };
  const clearBadge = () => {
    if (badgeTimer !== undefined) clearTimeout(badgeTimer);
    badgeTimer = undefined;
    badge.classList.remove("is-shown");
    badge.removeAttribute("data-kind");
    badge.replaceChildren();
  };
  const showActionBadge = (
    effect: PointerEffect | undefined,
    detail: string | undefined,
    x: number,
    y: number,
  ) => {
    if (disposed || !enabled || hiding || !effect) return;
    if (effect === "scan") {
      clearBadge();
      return;
    }
    badge.replaceChildren();
    let kind: string = effect;
    if (effect === "click" || effect === "hover") {
      const dot = document.createElement("span");
      dot.className = "wa-agent-operation-pointer__badge-dot";
      const text = document.createElement("span");
      text.textContent = detail || root.dataset.action || (effect === "hover" ? "悬停" : "点击");
      badge.append(dot, text);
    } else if (effect === "right-click") {
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 16 16");
      icon.setAttribute("fill", "none");
      const body = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      body.setAttribute("x", "3.5");
      body.setAttribute("y", "1.5");
      body.setAttribute("width", "9");
      body.setAttribute("height", "13");
      body.setAttribute("rx", "4.5");
      body.setAttribute("stroke", "currentColor");
      body.setAttribute("stroke-width", "1.4");
      const rightBtn = document.createElementNS("http://www.w3.org/2000/svg", "path");
      rightBtn.setAttribute("d", "M8 1.5 H8.5 A4 4 0 0 1 12.5 5.5 V7 H8 Z");
      rightBtn.setAttribute("fill", "currentColor");
      icon.append(body, rightBtn);
      const text = document.createElement("span");
      text.textContent = detail || "右键";
      badge.append(icon, text);
    } else if (effect === "double-click") {
      const dot = document.createElement("span");
      dot.className = "wa-agent-operation-pointer__badge-dot";
      const text = document.createElement("span");
      text.textContent = detail || "2× 双击";
      badge.append(dot, text);
    } else if (
      effect === "scroll-up" ||
      effect === "scroll-down" ||
      effect === "scroll-top" ||
      effect === "scroll-bottom"
    ) {
      kind = effect === "scroll-up" || effect === "scroll-top" ? "scroll-up" : "scroll";
      const arrow = document.createElement("span");
      arrow.className = "wa-agent-operation-pointer__badge-arrow";
      arrow.textContent =
        effect === "scroll-top"
          ? "⤒"
          : effect === "scroll-bottom"
            ? "⤓"
            : effect === "scroll-up"
              ? "↑"
              : "↓";
      const text = document.createElement("span");
      text.textContent =
        detail ||
        (effect === "scroll-top"
          ? "顶部"
          : effect === "scroll-bottom"
            ? "底部"
            : effect === "scroll-up"
              ? "上滚"
              : "下滚");
      badge.append(arrow, text);
    } else if (effect === "key") {
      const text = document.createElement("span");
      text.textContent = (detail || root.dataset.action || "Key").replace(/^⌨\s*/u, "");
      badge.append(text);
    } else if (effect === "type") {
      const text = document.createElement("span");
      text.textContent = detail ? `⌨ ${detail}` : "⌨ 输入";
      badge.append(text);
    } else if (effect === "script") {
      const dot = document.createElement("span");
      dot.className = "wa-agent-operation-pointer__badge-dot";
      const text = document.createElement("span");
      text.textContent = detail ? `JS · ${detail}` : "JS";
      badge.append(dot, text);
    }
    badge.dataset.kind = kind;
    placeBadge(x, y);
    badge.classList.remove("is-shown");
    void badge.getBoundingClientRect();
    badge.classList.add("is-shown");
    if (badgeTimer !== undefined) clearTimeout(badgeTimer);
    badgeTimer = setTimeout(
      () => {
        badgeTimer = undefined;
        badge.classList.remove("is-shown");
      },
      Math.round(BADGE_TTL_MS * paceFactor()),
    );
  };
  const triggerScanSweep = () => {
    if (disposed || !enabled || hiding) return;
    clearBadge();
    root.dataset.effect = "scan";
    if (!pageEngaged) {
      root.dataset.scanOnly = "true";
      reveal();
    } else {
      scheduleEngageIdleHide();
      reveal();
    }
    if (reducedMotion) {
      if (!pageEngaged) {
        delete root.dataset.scanOnly;
        hideNow();
      }
      return;
    }
    const duration = Math.round(840 * paceFactor());
    scan.style.setProperty("--wa-pointer-scan-duration", `${duration}ms`);
    root.classList.remove("is-scanning");
    void scan.getBoundingClientRect();
    root.classList.add("is-scanning");
    if (scanTimer !== undefined) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = undefined;
      root.classList.remove("is-scanning");
      if (root.dataset.effect === "scan") delete root.dataset.effect;
      if (root.dataset.scanOnly === "true" && !pageEngaged) {
        hideNow();
      }
    }, duration + 40);
  };
  const placeCursor = (x: number, y: number) => {
    const dist = lastPlacedPoint ? Math.hypot(x - lastPlacedPoint.x, y - lastPlacedPoint.y) : 0;
    const baseMs = dist > 0 ? Math.min(360, Math.max(170, Math.round(145 + dist * 0.34))) : 160;
    const durationValue = `${Math.round(baseMs * paceFactor())}ms`;
    cursor.style.setProperty("--wa-pointer-move-duration", durationValue);
    badge.style.setProperty("--wa-pointer-move-duration", durationValue);
    cursor.style.transform = `translate3d(${Math.round((x - POINTER_HOTSPOT_X) * 100) / 100}px, ${Math.round((y - POINTER_HOTSPOT_Y) * 100) / 100}px, 0)`;
    ring.style.setProperty("left", `${x - 31}px`, "important");
    ring.style.setProperty("top", `${y - 31}px`, "important");
    burst.style.setProperty("left", `${Math.round(x)}px`, "important");
    burst.style.setProperty("top", `${Math.round(y)}px`, "important");
    if (badge.classList.contains("is-shown")) placeBadge(x, y);
    lastPlacedPoint = { x, y };
  };
  const fireBurst = (effect?: PointerEffect) => {
    if (disposed || !enabled || hiding || reducedMotion) return;
    const burstEffects = new Set<PointerEffect | undefined>([
      undefined,
      "click",
      "right-click",
      "double-click",
      "script",
      "type",
    ]);
    if (!burstEffects.has(effect)) return;
    const palette = SPARK_PALETTES[effect ?? "click"] ?? DEFAULT_SPARK_PALETTE;
    for (let i = 0; i < sparks.length; i += 1) {
      const spark = sparks[i];
      const color = palette[i % palette.length];
      if (spark && color) spark.style.backgroundColor = color;
    }
    const durationMs = Math.round(1250 * paceFactor());
    burst.style.setProperty("--wa-pointer-burst-duration", `${durationMs}ms`);
    burst.style.setProperty("left", `${Math.round(position.x)}px`, "important");
    burst.style.setProperty("top", `${Math.round(position.y)}px`, "important");
    burst.classList.remove("is-bursting");
    void burst.getBoundingClientRect();
    burst.classList.add("is-bursting");
    clearTimer(burstTimer);
    burstTimer = setTimeout(() => {
      burstTimer = undefined;
      burst.classList.remove("is-bursting");
    }, durationMs + 100);
  };
  const reveal = () => {
    root.classList.add("is-visible");
    root.style.setProperty("opacity", activity.active ? "1" : ".55", "important");
    root.style.setProperty("visibility", "visible", "important");
  };
  let pageEngaged = false;
  root.dataset.pageEngaged = "false";
  const setPageEngaged = (engaged: boolean) => {
    pageEngaged = engaged;
    root.classList.toggle("is-engaged", engaged);
    root.dataset.pageEngaged = String(engaged);
    if (engaged) delete root.dataset.scanOnly;
  };
  const scheduleEngageIdleHide = (mode: "reset" | "tighten" = "reset") => {
    if (disposed || !pageEngaged || !activity.active || activity.phase === "approval") {
      if (engageIdleTimer !== undefined) {
        clearTimeout(engageIdleTimer);
        engageIdleTimer = undefined;
      }
      engageIdleDeadline = undefined;
      return;
    }
    const baseDelay =
      activity.phase === "streaming" ? ENGAGED_STREAMING_HIDE_MS : ENGAGED_IDLE_HIDE_MS;
    const delayMs = Math.round(baseDelay * paceFactor());
    const nextDeadline = Date.now() + delayMs;
    // Non-interactive activity heartbeats (e.g. model streaming/status updates) may only tighten
    // an existing countdown so the pointer/glow cannot be kept alive indefinitely without real
    // page actions.
    if (
      mode === "tighten" &&
      engageIdleTimer !== undefined &&
      engageIdleDeadline !== undefined &&
      engageIdleDeadline <= nextDeadline
    ) {
      return;
    }
    if (engageIdleTimer !== undefined) {
      clearTimeout(engageIdleTimer);
      engageIdleTimer = undefined;
    }
    engageIdleDeadline = nextDeadline;
    engageIdleTimer = setTimeout(() => {
      engageIdleTimer = undefined;
      engageIdleDeadline = undefined;
      if (disposed || !pageEngaged) return;
      // Don't vanish out from under the user while they are actively hovering the close control.
      if (anchor) {
        scheduleEngageIdleHide("reset");
        return;
      }
      hideNow();
    }, delayMs);
  };
  const engagePageOperation = () => {
    if (disposed || !enabled || hiding) return;
    setPageEngaged(true);
    clearTimer(hideTimer);
    hideTimer = undefined;
    if (activity.active) {
      scheduleEngageIdleHide();
    } else {
      hideTimer = setTimeout(hideNow, TERMINAL_HIDE_DELAY_MS);
    }
  };
  /**
   * `passive` between concrete page actions; `interactive` while actively targeting an element
   * or coordinate. The cursor and ambient frame stay completely hidden until a real page action
   * engages the page (`pageEngaged = true`), so chat-only questions never intrude on the viewport.
   */
  let pointerMode: "passive" | "interactive" = "passive";
  root.dataset.mode = pointerMode;
  const setPointerMode = (mode: "passive" | "interactive") => {
    if (pointerMode === mode) return;
    pointerMode = mode;
    root.dataset.mode = mode;
    // Leaving interactive means no live target remains; fade out the highlight cleanly (or clear
    // immediately under reduced motion) instead of abruptly snapping it away mid-action.
    if (mode === "passive") {
      activeTargetRect = undefined;
      removeHighlight(reducedMotion);
    }
    layoutPointer();
  };
  /** Page-pointing activity only exists while a page tool is being executed. */
  const ACTIVE_TARGET_PHASES = new Set(["tool"]);
  const renderActivity = () => {
    root.dataset.runId = activity.runId ?? "";
    root.dataset.surface = activity.surface ?? "";
    root.dataset.agentPhase = activity.phase;
    root.dataset.agentActive = String(activity.active);
    root.dataset.phase = "agent";
    root.classList.toggle("is-operating", activity.active);
    layoutPointer();
  };
  // Observe real mouse movement without making the SVG a hit target on the host page.
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let anchorIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let anchor: DOMRect | undefined;
  const dismissClose = () => {
    clearTimeout(hoverTimer);
    clearTimeout(leaveTimer);
    clearTimeout(anchorIdleTimer);
    hoverTimer = leaveTimer = anchorIdleTimer = undefined;
    anchor = undefined;
    closeButton.classList.remove("is-shown");
  };
  const refreshAnchorIdleTimer = () => {
    clearTimeout(anchorIdleTimer);
    // Guard against missed pointerout/blur events (e.g. moving directly into the browser Side
    // Panel or a cross-origin iframe) so a stale anchor can never block idle auto-hide forever.
    anchorIdleTimer = setTimeout(dismissClose, ANCHOR_IDLE_DISMISS_MS);
  };
  const canHover = () =>
    enabled &&
    !disposed &&
    !hiding &&
    pageEngaged &&
    root.classList.contains("is-visible") &&
    !root.classList.contains("is-hud-overlap");
  const overArrow = (x: number, y: number) => {
    const matrix = glyph.getScreenCTM();
    return matrix && glyph.isPointInFill(new DOMPoint(x, y).matrixTransform(matrix.inverse()));
  };
  let mouseX = 0,
    mouseY = 0;
  const onPointerMove = (event: PointerEvent) => {
    if (!event.isTrusted || event.pointerType !== "mouse" || !canHover()) return;
    mouseX = event.clientX;
    mouseY = event.clientY;
    if (anchor) {
      // Keep the original hit area while the Agent advances to its next target.
      if (
        event.composedPath().includes(closeButton) ||
        (mouseX >= anchor.left &&
          mouseX <= anchor.right &&
          mouseY >= anchor.top &&
          mouseY <= anchor.bottom)
      ) {
        clearTimeout(leaveTimer);
        leaveTimer = undefined;
        refreshAnchorIdleTimer();
      } else {
        leaveTimer ??= setTimeout(dismissClose, 200);
      }
      return;
    }
    if (
      event.buttons ||
      root.dataset.passthrough ||
      Math.abs(mouseX - position.x) > POINTER_CURSOR_WIDTH ||
      Math.abs(mouseY - position.y) > POINTER_CURSOR_HEIGHT ||
      !overArrow(mouseX, mouseY)
    ) {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
      return;
    }
    hoverTimer ??= setTimeout(() => {
      hoverTimer = undefined;
      if (!canHover() || root.dataset.passthrough || !overArrow(mouseX, mouseY)) return;
      anchor = cursor.getBoundingClientRect();
      const left = anchor.right <= window.innerWidth - 4 ? anchor.right - 24 : anchor.left - 24;
      closeButton.style.left = Math.max(0, Math.min(window.innerWidth - 24, left)) + "px";
      closeButton.style.top = Math.max(0, Math.min(window.innerHeight - 24, anchor.top - 8)) + "px";
      closeButton.classList.add("is-shown");
      refreshAnchorIdleTimer();
    }, 120);
  };
  const onEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") dismissClose();
  };
  const onPointerOut = (event: PointerEvent) => {
    if (event.relatedTarget === null) dismissClose();
  };
  const onDocumentMouseLeave = () => dismissClose();
  const onPageHide = () => hideNow();
  const onVisibilityChange = () => {
    if (document.visibilityState !== "hidden") return;
    dismissClose();
    if (pageEngaged && activity.phase !== "approval") {
      hideNow();
    }
  };
  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerout", onPointerOut, true);
  window.addEventListener("blur", dismissClose);
  window.addEventListener("keydown", onEscape, true);
  window.addEventListener("pagehide", onPageHide);
  document.documentElement?.addEventListener("mouseleave", onDocumentMouseLeave);
  document.addEventListener("visibilitychange", onVisibilityChange);
  closeButton.addEventListener("click", async (event) => {
    if (!event.isTrusted || !anchor || !canHover() || root.dataset.passthrough) return;
    event.stopPropagation();
    const generation = ++closeGeneration;
    const wasEngaged = pageEngaged;
    hiding = true;
    hideNow();
    let saved = false;
    try {
      saved = (await options.onHideCommit?.()) ?? true;
    } catch {
      // Restore the latest activity if the preference could not be saved.
    }
    if (saved) showPointerHiddenToast(document, reducedMotion);
    if (disposed || generation !== closeGeneration) return;
    hiding = false;
    if (saved) {
      enabled = false;
    } else if (enabled) {
      renderActivity();
      if (wasEngaged && activity.active) {
        engagePageOperation();
        reveal();
      }
    }
  });
  placeCursor(position.x, position.y);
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
    dismissClose();
    clearTimer(hideTimer);
    clearTimer(engageIdleTimer);
    clearTimer(pulseTimer);
    clearTimer(burstTimer);
    clearTimer(passthroughTimer);
    clearTimer(doubleClickTimer);
    clearTimer(scanTimer);
    clearBadge();
    clearTrail();
    removeHighlight(true);
    activeTargetRect = undefined;
    hideTimer = undefined;
    engageIdleTimer = undefined;
    engageIdleDeadline = undefined;
    pulseTimer = undefined;
    burstTimer = undefined;
    passthroughTimer = undefined;
    doubleClickTimer = undefined;
    scanTimer = undefined;
    setPageEngaged(false);
    delete root.dataset.scanOnly;
    burst.classList.remove("is-bursting");
    root.classList.remove("is-visible", "is-clicking", "is-scanning");
    delete root.dataset.effect;
    delete root.dataset.passthrough;
    root.style.setProperty("opacity", "0", "important");
    root.style.setProperty("visibility", "hidden", "important");
    setPointerMode("passive");
  };
  const initialize = () => {
    if (disposed || !enabled) return false;
    const position = readPosition(window) ?? defaultPosition(window);
    renderActivity();
    return moveTo(position.x, position.y, true, "待机", false);
  };
  const moveTo = (
    x: number,
    y: number,
    persist = true,
    action?: string,
    activate = false,
  ): boolean => {
    if (hiding) return false;
    if (disposed || !enabled || !finitePoint(x) || !finitePoint(y)) {
      hideNow();
      return false;
    }
    if (activate) {
      syncRouteChange(false);
      relocating = false;
      setPointerMode("interactive");
      engagePageOperation();
    }
    const clamped = clampPosition(x, y, window);
    position = clamped;
    // A plain moveTo has no element to follow; if it lands on the page's prose, the pointer
    // relocates away from page prose.
    const panelRect = relocating ? openPanelRect(document) : undefined;
    const landsUnderPanel =
      panelRect !== undefined &&
      clamped.x > panelRect.left - POINTER_CURSOR_WIDTH - 16 &&
      clamped.y > panelRect.top - POINTER_CURSOR_HEIGHT - 16;
    if (
      relocating &&
      (landsOnProse(clamped.x, clamped.y, proseRegion(document, window)) || landsUnderPanel)
    ) {
      // With a panel open, park just left of it and above its bottom edge; otherwise the safe zone.
      const target = panelRect
        ? {
            x: Math.max(8, panelRect.left - POINTER_CURSOR_WIDTH - 24),
            y: Math.max(8, panelRect.bottom - POINTER_CURSOR_HEIGHT - 24),
          }
        : defaultPosition(window);
      const parked = clampPosition(target.x, target.y, window);
      position = parked;
      x = parked.x;
      y = parked.y;
    } else {
      x = clamped.x;
      y = clamped.y;
    }
    layoutPointer();
    // layoutPointer may park the pointer away from the requested point. Draw and persist that
    // final point so a later placeCursor cannot put the arrow back on the heading.
    x = position.x;
    y = position.y;
    // Keep the overlay hidden until an interactive page action engages the page. Explicit
    // interactive actions (click / input / scroll / click_at / showForElement / showForRect)
    // engage and reveal immediately, auto-hiding once idle or when the run ends.
    if (!activate && !pageEngaged) {
      if (action !== undefined) root.dataset.action = action;
      placeCursor(x, y);
      if (persist) savePosition(x, y, window);
      return true;
    }
    if (!activity.active) {
      clearTimer(hideTimer);
      hideTimer = setTimeout(hideNow, TERMINAL_HIDE_DELAY_MS);
    } else if (pageEngaged) {
      clearTimer(hideTimer);
      hideTimer = undefined;
      scheduleEngageIdleHide();
    }
    if (action !== undefined) root.dataset.action = action;
    if (activate) {
      recordTrailStep(x, y);
    }
    placeCursor(x, y);
    if (persist) savePosition(x, y, window);
    reveal();
    try {
      options.onActivity?.({ kind: "move", x, y });
    } catch {
      /* Recording cannot change the pointer. */
    }
    return true;
  };
  const highlightRects = (
    rects: ReadonlyArray<{ left: number; top: number; width: number; height: number }>,
    action: string,
    effect?: PointerEffect,
  ): boolean => {
    if (disposed || !enabled || hiding) return false;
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
    setPointerMode("interactive");
    removeHighlight(true);
    highlight.dataset.action = action;
    if (effect) highlight.dataset.effect = effect;
    else delete highlight.dataset.effect;
    for (const rect of visibleRects) {
      const marker = document.createElement("span");
      marker.className = "wa-agent-operation-pointer__highlight-rect";
      marker.dataset.duoflowOwned = "duoflow";
      marker.dataset.duoflowSurface = "operation-pointer";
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
  const highlightElement = (
    element: Element,
    action = "页面操作",
    effect?: PointerEffect,
  ): boolean => {
    if (disposed || !enabled || hiding || !element.isConnected) return false;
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
    return highlightRects(rects, action, effect);
  };
  const showForRect = (
    rect: { left: number; top: number; width: number; height: number },
    action = "页面操作",
    point?: { x: number; y: number },
    effectOptions?: { effect?: PointerEffect; detail?: string },
  ): boolean => {
    if (
      disposed ||
      !enabled ||
      hiding ||
      ![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return false;
    }
    relocating = false;
    hasExplicitMove = true;
    activeTargetRect = {
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    };
    setPointerMode("interactive");
    if (effectOptions?.effect) root.dataset.effect = effectOptions.effect;
    else delete root.dataset.effect;
    const targetX = point?.x ?? rect.left + rect.width / 2;
    const targetY = point?.y ?? rect.top + rect.height / 2;
    const moved = moveTo(targetX, targetY, false, action, true);
    if (moved && effectOptions?.effect) {
      showActionBadge(effectOptions.effect, effectOptions.detail, position.x, position.y);
    }
    return moved && highlightRects([rect], action, effectOptions?.effect);
  };

  return {
    root,
    reducedMotion,
    initialize,
    setAgentActivity(value) {
      const wasActive = activity.active;
      const previousRunId = activity.runId;
      const runChanged =
        value.runId !== undefined && previousRunId !== undefined && value.runId !== previousRunId;
      activity = { ...value };
      if (disposed || hiding) return;
      // Starting a brand-new run clears any leftover engaged state from the previous run so
      // a chat-only follow-up never inherits the pointer or viewport glow.
      if (runChanged || (activity.active && !wasActive && root.classList.contains("is-visible"))) {
        hideNow();
      }
      if (activity.active && !wasActive && !pageEngaged && !hasExplicitMove && enabled) {
        // Prepare a clean starting coordinate off to the safe zone in case this run later
        // performs a page action, without revealing anything yet.
        relocating = true;
        const fresh = defaultPosition(window);
        const panelRect = openPanelRect(document);
        const startPos =
          panelRect && panelRect.left > POINTER_CURSOR_WIDTH + 160
            ? {
                x: Math.max(POINTER_EDGE + POINTER_HOTSPOT_X, Math.round(panelRect.left / 2 - 48)),
                y: fresh.y,
              }
            : fresh;
        position = clampPosition(startPos.x, startPos.y, window);
        placeCursor(position.x, position.y);
      }
      renderActivity();
      if (!enabled) return;
      // Drop back to passive cursor between tool actions, while keeping any engaged glow subtle
      // until the idle timer fades it out.
      if (!ACTIVE_TARGET_PHASES.has(activity.phase)) setPointerMode("passive");
      // Never show the pointer or viewport glow for chat-only / non-interactive turns.
      if (activity.active) {
        if (!pageEngaged) return;
        clearTimer(hideTimer);
        hideTimer = undefined;
        scheduleEngageIdleHide("tighten");
        reveal();
        return;
      }
      clearTimer(engageIdleTimer);
      engageIdleTimer = undefined;
      engageIdleDeadline = undefined;
      if (!root.classList.contains("is-visible")) {
        if (pageEngaged) setPageEngaged(false);
        return;
      }
      clearTimer(hideTimer);
      // Explicit idle clear (e.g. after closing an Inline Agent card) should dismiss immediately
      // instead of lingering over the page.
      if (activity.phase === "idle") {
        hideTimer = undefined;
        hideNow();
        return;
      }
      // R8 #6: a pointer sitting on the mini HUD is in the way the moment the run ends;
      // fade it out quickly instead of lingering for the usual idle window.
      const overHud = root.classList.contains("is-hud-overlap");
      hideTimer = setTimeout(hideNow, overHud ? 300 : TERMINAL_HIDE_DELAY_MS);
    },
    setEnabled(value) {
      const wasEnabled = enabled;
      enabled = value;
      if (!enabled) {
        ++closeGeneration;
        hiding = false;
        hideNow();
      } else {
        dismissPointerHiddenToast(document);
        if (!wasEnabled) initialize();
      }
    },
    setPace(value) {
      pace = value === "demo" ? "demo" : "normal";
      cursor.style.setProperty("--wa-pointer-move-duration", `${120 * paceFactor()}ms`);
      ring.style.setProperty("--wa-pointer-ripple-duration", `${Math.round(480 * paceFactor())}ms`);
    },
    setAction(action, actionOptions) {
      if (disposed || !enabled || hiding) return;
      root.dataset.action = action;
      if (actionOptions?.effect === "scan") {
        triggerScanSweep();
        return;
      }
      engagePageOperation();
      setPointerMode("interactive");
      if (actionOptions?.effect) root.dataset.effect = actionOptions.effect;
      else delete root.dataset.effect;
      removeHighlight(true);
      if (actionOptions?.effect) {
        showActionBadge(actionOptions.effect, actionOptions.detail, position.x, position.y);
      }
      reveal();
    },
    moveTo: (x, y, moveOptions) => {
      hasExplicitMove = true;
      if (moveOptions?.effect) root.dataset.effect = moveOptions.effect;
      if (moveOptions?.activate && finitePoint(x) && finitePoint(y)) {
        activeTargetRect = { left: x - 24, top: y - 24, right: x + 24, bottom: y + 24 };
      }
      const moved = moveTo(x, y, true, moveOptions?.action, moveOptions?.activate ?? false);
      if (moved && moveOptions?.effect) {
        showActionBadge(moveOptions.effect, moveOptions.detail, position.x, position.y);
      }
      return moved;
    },
    showForRect,
    showForElement(element, action = "页面操作", elementOptions) {
      if (!element.isConnected) return false;
      const rect = element.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return false;
      // Following a concrete element: the pointer stays beside it, even in the top-left prose.
      relocating = false;
      activeTargetRect = {
        left: rect.left,
        top: rect.top,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
      };
      root.dataset.action = action;
      if (elementOptions?.effect) root.dataset.effect = elementOptions.effect;
      else delete root.dataset.effect;
      const moved = moveTo(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        true,
        action,
        true,
      );
      if (moved) {
        highlightElement(element, action, elementOptions?.effect);
        if (elementOptions?.effect) {
          showActionBadge(elementOptions.effect, elementOptions.detail, position.x, position.y);
        }
      }
      return moved;
    },
    highlightElement,
    pulse(effect, detail) {
      if (disposed || !enabled || hiding) return;
      engagePageOperation();
      setPointerMode("interactive");
      if (effect) root.dataset.effect = effect;
      // Briefly make the close control click-through while the paired CDP trusted click dispatches so the
      // overlay can never intercept a real mousePressed event even on a bottom-center target.
      root.dataset.passthrough = "1";
      clearTimer(passthroughTimer);
      passthroughTimer = setTimeout(() => {
        passthroughTimer = undefined;
        delete root.dataset.passthrough;
      }, 450);
      reveal();
      if (effect) showActionBadge(effect, detail, position.x, position.y);
      const fireRing = () => {
        if (disposed || !enabled || hiding) return;
        ring.style.setProperty(
          "--wa-pointer-ripple-duration",
          `${Math.round(1050 * paceFactor())}ms`,
        );
        root.classList.remove("is-clicking");
        void ring.getBoundingClientRect();
        root.classList.add("is-clicking");
      };
      clearTimer(doubleClickTimer);
      doubleClickTimer = undefined;
      fireRing();
      fireBurst(effect);
      if (effect === "double-click" && !reducedMotion) {
        doubleClickTimer = setTimeout(
          () => {
            doubleClickTimer = undefined;
            fireRing();
            fireBurst(effect);
          },
          Math.round(180 * paceFactor()),
        );
      }
      clearTimer(pulseTimer);
      pulseTimer = setTimeout(
        () => root.classList.remove("is-clicking"),
        reducedMotion ? 140 : Math.round((effect === "double-click" ? 1420 : 1220) * paceFactor()),
      );
    },
    triggerScanSweep,
    hideSoon(delayMs = 720) {
      if (disposed) return;
      clearTimer(hideTimer);
      hideTimer = setTimeout(hideNow, Math.max(0, Number(delayMs) || 0));
    },
    hideNow,
    dispose() {
      if (disposed) return;
      disposed = true;
      dismissClose();
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerout", onPointerOut, true);
      window.removeEventListener("blur", dismissClose);
      window.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("pagehide", onPageHide);
      document.documentElement?.removeEventListener("mouseleave", onDocumentMouseLeave);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("resize", onViewportResize);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("hashchange", onHashChange);
      for (const observer of panelObservers) observer.disconnect();
      for (const remove of panelListeners) remove();
      panelObservers.length = 0;
      panelListeners.length = 0;
      clearTimer(hideTimer);
      clearTimer(engageIdleTimer);
      clearTimer(pulseTimer);
      clearTimer(burstTimer);
      clearTimer(passthroughTimer);
      clearTimer(doubleClickTimer);
      clearTimer(scanTimer);
      clearBadge();
      clearTrail();
      ++closeGeneration;
      clearHighlightTimers();
      highlight.replaceChildren();
      root.remove();
      if (style.dataset.duoflowOwned === "true") style.remove();
    },
  };
}
