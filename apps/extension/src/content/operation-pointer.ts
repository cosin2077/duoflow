import type { OperationPointerActivity } from "../features/agent/operation-pointer-state";
import type { PointerEffect } from "../features/page-control/types";

export interface AgentOperationPointer {
  readonly root: HTMLElement;
  readonly reducedMotion: boolean;
  initialize(): boolean;
  setAgentActivity(activity: OperationPointerActivity): void;
  cancelTemporaryClose(): void;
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
/**
 * After a run reaches a terminal phase the pill still reports the outcome, but only for a few
 * seconds — leaving "Agent · 已完成" parked over the page forever reads as a stuck overlay.
 */
const TERMINAL_HIDE_DELAY_MS = 3_000;
/**
 * The top-left corner belongs to the host page's heading, and the bottom-right corner to the
 * FAB. The idle pointer parks just inside the FAB corner, offset far enough that the status
 * pill (drawn at the pointer plus a fixed gap) stays clear of both.
 */
const POINTER_EDGE = 8;
const POINTER_DOCK_BOTTOM_GAP = 16;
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
const ACTION_STATUS_TTL_MS = 1_500;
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
    Number(window.document.documentElement?.clientWidth) ||
    1024;
  const rawHeight =
    (vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : 0) ||
    Number(window.innerHeight) ||
    Number(window.document.documentElement?.clientHeight) ||
    768;
  return {
    width: Math.max(1, rawWidth),
    height: Math.max(1, rawHeight),
  };
}

function defaultPosition(window: Window): { x: number; y: number } {
  const { width, height } = viewportSize(window);
  // Park at bottom-center, just above the fixed Control Dock, with room on the right so the
  // action/thinking tag naturally sits at the cursor's bottom-right without flipping left.
  const x = Math.max(
    POINTER_EDGE + POINTER_HOTSPOT_X,
    Math.min(width - POINTER_CURSOR_WIDTH - 120, Math.round(width / 2 - 48)),
  );
  const y = Math.max(
    POINTER_EDGE + POINTER_HOTSPOT_Y,
    height - POINTER_DOCK_BOTTOM_GAP - 44 - 84,
  );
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
/* Lightweight static working frame around viewport edges (zero continuous full-viewport animation) */
:host .wa-agent-operation-pointer__ambient{position:absolute!important;inset:0!important;overflow:hidden!important;pointer-events:none!important;opacity:0!important;transition:opacity 240ms cubic-bezier(.16,1,.3,1)!important}
:host .wa-agent-operation-pointer__ambient::before{content:""!important;position:absolute!important;inset:0!important;box-shadow:inset 0 0 0 2px rgba(99,102,241,.44),inset 0 0 18px rgba(99,102,241,.14)!important}
:host(.is-operating) .wa-agent-operation-pointer__ambient{opacity:1!important}
:host(.is-operating[data-mode="passive"]) .wa-agent-operation-pointer__ambient{opacity:.82!important}
:host(.is-visible.is-operating.is-clicking) .wa-agent-operation-pointer__ambient::before{animation:wa-agent-operation-pointer-ambient-pulse 380ms cubic-bezier(.16,1,.3,1)!important}
:host(.is-operating[data-effect="script"]) .wa-agent-operation-pointer__ambient::before,
:host(.is-operating[data-effect="scan"]) .wa-agent-operation-pointer__ambient::before{box-shadow:inset 0 0 0 2px rgba(16,185,129,.48),inset 0 0 18px rgba(56,189,248,.16)!important}
:host(.is-operating[data-agent-phase="approval"]) .wa-agent-operation-pointer__ambient::before{box-shadow:inset 0 0 0 2px rgba(245,158,11,.56),inset 0 0 20px rgba(251,191,36,.18)!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__ambient{opacity:0!important}
/* Restrained scan sweep beam for pure-read run_js / page inspection (no !important on animated properties so @keyframes can drive them) */
:host .wa-agent-operation-pointer__scan{position:absolute!important;left:0!important;right:0!important;top:0!important;height:56px!important;pointer-events:none!important;opacity:0;transform:translate3d(0,-56px,0);border-bottom:1.5px solid rgba(56,189,248,.46)!important;box-shadow:0 2px 10px rgba(56,189,248,.2)!important;background:linear-gradient(180deg,rgba(56,189,248,0) 0%,rgba(56,189,248,.05) 55%,rgba(99,102,241,.12) 92%,rgba(56,189,248,.22) 100%)!important;will-change:transform,opacity!important}
:host(.is-scanning) .wa-agent-operation-pointer__scan{animation:wa-agent-operation-pointer-scan var(--wa-pointer-scan-duration,840ms) cubic-bezier(.22,1,.36,1) forwards!important}
:host .wa-agent-operation-pointer__trail{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;overflow:visible!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__trail-path{fill:none!important;stroke:rgba(129,140,248,.62)!important;stroke-width:2px!important;stroke-linecap:round!important;stroke-dasharray:5 4!important;filter:drop-shadow(0 0 3px rgba(99,102,241,.35))!important;animation:wa-agent-operation-pointer-trail-fade var(--wa-pointer-trail-duration,2200ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host .wa-agent-operation-pointer__trail-dot{fill:rgba(129,140,248,.85)!important;stroke:#ffffff!important;stroke-width:1.2px!important;animation:wa-agent-operation-pointer-dot-fade var(--wa-pointer-trail-duration,2200ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__trail{opacity:0!important}
:host .wa-agent-operation-pointer__cursor{position:absolute!important;left:0!important;top:0!important;width:54px!important;height:59px!important;transform-origin:8px 6px!important;will-change:transform!important}
:host .wa-agent-operation-pointer__thinking-halo{position:absolute!important;left:-10px!important;top:-10px!important;width:36px!important;height:36px!important;border-radius:999px!important;background:radial-gradient(circle,rgba(99,102,241,.32) 0%,rgba(56,189,248,.1) 60%,transparent 75%)!important;pointer-events:none!important;opacity:0!important;transform:scale(.9)!important;transition:opacity 220ms ease!important}
:host(.is-visible.is-operating[data-mode="passive"]:not([data-temporary-close="1"]):not(.is-hud-overlap)) .wa-agent-operation-pointer__thinking-halo{opacity:.85!important}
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
:host(.is-visible.is-operating) .wa-agent-operation-pointer__badge[data-kind="thinking"].is-shown .wa-agent-operation-pointer__badge-dot{background:#818cf8!important;animation:wa-agent-operation-pointer-breathe 1.2s ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__badge[data-kind="key"]{padding:3px 9px!important;border-radius:7px!important;border-color:rgba(255,255,255,.22)!important;border-bottom:2.5px solid rgba(148,163,184,.55)!important;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace!important;font-size:11.5px!important;letter-spacing:.02em!important}
:host .wa-agent-operation-pointer__badge[data-kind="right-click"]{border-color:rgba(245,158,11,.48)!important;color:#fde68a!important}
:host .wa-agent-operation-pointer__badge[data-kind="right-click"] .wa-agent-operation-pointer__badge-dot{background:#c084fc!important}
:host .wa-agent-operation-pointer__badge[data-kind="script"]{border-color:rgba(16,185,129,.45)!important;color:#a7f3d0!important}
:host .wa-agent-operation-pointer__badge[data-kind="script"] .wa-agent-operation-pointer__badge-dot{background:#10b981!important}
:host .wa-agent-operation-pointer__badge[data-kind="scroll"] .wa-agent-operation-pointer__badge-arrow{display:inline-block!important;animation:wa-agent-operation-pointer-scroll-bob 520ms ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__badge[data-kind="scroll-up"] .wa-agent-operation-pointer__badge-arrow{display:inline-block!important;animation:wa-agent-operation-pointer-scroll-bob-up 520ms ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__badge svg{display:block!important;width:13px!important;height:13px!important;flex:none!important}
/* Fixed bottom-center Control Dock (never runs away while the cursor moves; passthrough during CDP click) */
:host .wa-agent-operation-pointer__status{position:absolute!important;left:0!important;top:0!important;display:flex!important;align-items:center!important;gap:8px!important;box-sizing:border-box!important;min-height:40px!important;max-width:min(460px,calc(100vw - 16px))!important;padding:5px 8px 5px 13px!important;border:1px solid rgba(255,255,255,.15)!important;border-radius:999px!important;background:rgba(15,23,42,.94)!important;color:#f8fafc!important;box-shadow:0 10px 26px rgba(15,23,42,.3),inset 0 1px 0 rgba(255,255,255,.08)!important;font-size:12px!important;font-weight:500!important;line-height:18px!important;letter-spacing:0!important;white-space:nowrap!important;transform:translateZ(0);pointer-events:auto!important;transition:left 200ms cubic-bezier(.16,1,.3,1),top 200ms cubic-bezier(.16,1,.3,1)!important}
:host([data-passthrough="1"]) .wa-agent-operation-pointer__status,
:host([data-passthrough="1"]) .wa-agent-operation-pointer__status *{pointer-events:none!important}
:host .wa-agent-operation-pointer__agent{display:block!important;flex:0 0 auto!important;width:8px!important;height:8px!important;margin:0!important;border-radius:50%!important;background:#818cf8!important;box-shadow:0 0 0 3px rgba(129,140,248,.26),0 0 8px rgba(129,140,248,.85)!important}
:host .wa-agent-operation-pointer__status-text{display:block!important;flex:1 1 auto!important;min-width:0!important;max-width:220px!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}
:host .wa-agent-operation-pointer__dock-divider{display:block!important;flex:0 0 auto!important;width:1px!important;height:14px!important;background:rgba(255,255,255,.16)!important}
:host .wa-agent-operation-pointer__pause{display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:4px!important;flex:0 0 auto!important;min-width:44px!important;min-height:28px!important;padding:0 12px!important;border:0!important;border-radius:999px!important;background:rgba(255,255,255,.13)!important;color:#f8fafc!important;font:600 12px/1 sans-serif!important;cursor:pointer!important;pointer-events:auto!important;transition:background 120ms ease,transform 120ms ease!important}
:host .wa-agent-operation-pointer__pause:hover{background:rgba(255,255,255,.22)!important}
:host .wa-agent-operation-pointer__pause:active{transform:scale(.95)!important}
:host .wa-agent-operation-pointer__pause:focus-visible{outline:2px solid #fff!important;outline-offset:2px!important}
:host .wa-agent-operation-pointer__pause[hidden]{display:none!important}
:host .wa-agent-operation-pointer__close{position:relative!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;flex:0 0 auto!important;min-width:44px!important;min-height:28px!important;padding:0 12px!important;border:0!important;border-radius:999px!important;background:rgba(255,255,255,.09)!important;color:#e2e8f0!important;font:500 12px/1 sans-serif!important;cursor:pointer!important;pointer-events:auto!important;transition:background 120ms ease,color 120ms ease,transform 120ms ease!important}
:host .wa-agent-operation-pointer__close:hover{background:rgba(255,255,255,.18)!important;color:#fff!important}
:host .wa-agent-operation-pointer__close:active{transform:scale(.95)!important}
:host .wa-agent-operation-pointer__close:focus-visible{outline:2px solid #fff!important;outline-offset:2px!important}
:host .wa-agent-operation-pointer__close[hidden]{display:none!important}
:host .wa-agent-operation-pointer__cursor.is-temporarily-hidden .wa-agent-operation-pointer__icon{visibility:hidden!important;opacity:0!important;transform:translate3d(0,4px,0) scale(.9);transition:opacity 140ms ease,transform 160ms cubic-bezier(.16,1,.3,1),visibility 0s linear 160ms!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__ring,
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__badge{visibility:hidden!important;opacity:0!important}
:host(.is-visible[data-temporary-close="1"]){opacity:1!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__status{padding-bottom:6px!important;animation:wa-agent-operation-pointer-undo-enter 180ms cubic-bezier(.16,1,.3,1) both!important}
:host .wa-agent-operation-pointer__undo{display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:5px!important;flex:0 0 auto!important;min-width:44px!important;min-height:28px!important;padding:0 12px!important;border:1px solid rgba(165,180,252,.32)!important;border-radius:999px!important;background:rgba(129,140,248,.2)!important;color:#e0e7ff!important;font:500 12px/18px sans-serif!important;cursor:pointer!important;pointer-events:auto!important;transition:background 120ms ease!important}
:host .wa-agent-operation-pointer__undo:hover{background:rgba(129,140,248,.3)!important}
:host .wa-agent-operation-pointer__undo:focus-visible{outline:2px solid #c7d2fe!important;outline-offset:2px!important}
:host .wa-agent-operation-pointer__undo svg{display:block!important;width:13px!important;height:13px!important}
:host .wa-agent-operation-pointer__countdown{display:block!important;flex:0 0 auto!important;min-width:18px!important;color:#94a3b8!important;font-size:10px!important;font-variant-numeric:tabular-nums!important;text-align:center!important}
:host .wa-agent-operation-pointer__close-progress{position:absolute!important;left:12px!important;right:12px!important;bottom:2px!important;height:2px!important;overflow:hidden!important;border-radius:999px!important;background:rgba(165,180,252,.14)!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__close-progress::before{content:""!important;position:absolute!important;inset:0!important;background:linear-gradient(90deg,#818cf8,#c4b5fd)!important;transform-origin:left center!important;animation:wa-agent-operation-pointer-countdown 3s linear forwards!important}
:host([data-temporary-close="1"].is-undo-paused) .wa-agent-operation-pointer__close-progress::before{animation-play-state:paused!important}
:host .wa-agent-operation-pointer__undo[hidden],:host .wa-agent-operation-pointer__countdown[hidden],:host .wa-agent-operation-pointer__close-progress[hidden],:host .wa-agent-operation-pointer__agent[hidden]{display:none!important}
@keyframes wa-agent-operation-pointer-undo-enter{from{opacity:.5;transform:translate3d(0,3px,0)}to{opacity:1;transform:translate3d(0,0,0)}}
@keyframes wa-agent-operation-pointer-countdown{from{transform:scaleX(1)}to{transform:scaleX(0)}}
@media(hover:none),(pointer:coarse){:host .wa-agent-operation-pointer__pause,:host .wa-agent-operation-pointer__close,:host .wa-agent-operation-pointer__undo{min-height:40px!important;padding:0 14px!important}}
@media(max-width:480px){:host .wa-agent-operation-pointer__status{gap:6px!important;padding:4px 6px 4px 10px!important}:host .wa-agent-operation-pointer__status-text{max-width:140px!important}}
:host(.is-visible[data-phase="waiting"]) .wa-agent-operation-pointer__agent{animation:wa-agent-operation-pointer-breathe 900ms ease-in-out infinite alternate!important}
:host([data-phase="success"]) .wa-agent-operation-pointer__agent{background:#16a34a!important;box-shadow:0 0 8px rgba(22,163,74,.7)!important}
:host([data-phase="error"]) .wa-agent-operation-pointer__agent{background:#dc2626!important;box-shadow:0 0 8px rgba(220,38,38,.7)!important}
:host([data-phase="paused"]) .wa-agent-operation-pointer__agent{background:#d97706!important;box-shadow:0 0 8px rgba(217,119,6,.7)!important}
:host(.is-visible[data-phase="agent"][data-agent-phase="requesting"]) .wa-agent-operation-pointer__agent,
:host(.is-visible[data-phase="agent"][data-agent-phase="streaming"]) .wa-agent-operation-pointer__agent,
:host(.is-visible[data-phase="agent"][data-agent-phase="tool"]) .wa-agent-operation-pointer__agent,
:host(.is-visible[data-phase="agent"][data-agent-phase="waiting"]) .wa-agent-operation-pointer__agent,
:host(.is-visible[data-phase="agent"][data-agent-phase="approval"]) .wa-agent-operation-pointer__agent,
:host(.is-visible[data-phase="agent"][data-agent-phase="retrying"]) .wa-agent-operation-pointer__agent{animation:wa-agent-operation-pointer-breathe 900ms ease-in-out infinite alternate!important}
:host([data-phase="agent"][data-agent-phase="approval"]) .wa-agent-operation-pointer__agent{background:#f59e0b!important;box-shadow:0 0 8px rgba(245,158,11,.85)!important}
:host([data-phase="agent"][data-agent-phase="completed"]) .wa-agent-operation-pointer__agent{background:#16a34a!important;box-shadow:0 0 8px rgba(22,163,74,.7)!important}
:host([data-phase="agent"][data-agent-phase="failed"]) .wa-agent-operation-pointer__agent{background:#dc2626!important;box-shadow:0 0 8px rgba(220,38,38,.7)!important}
:host([data-phase="agent"][data-agent-phase="aborted"]) .wa-agent-operation-pointer__agent{background:#d97706!important;box-shadow:0 0 8px rgba(217,119,6,.7)!important}
:host .wa-agent-operation-pointer__highlight{position:absolute!important;inset:0!important;pointer-events:none!important;overflow:visible!important}
:host .wa-agent-operation-pointer__highlight-rect{position:absolute!important;box-sizing:border-box!important;pointer-events:none!important;border:1px solid rgba(99,102,241,.72)!important;border-radius:8px;background:rgba(99,102,241,.04)!important;box-shadow:0 0 0 3px rgba(129,140,248,.1)!important;opacity:0!important;transform:scale(.985)!important;transform-origin:center!important;transition:opacity 160ms cubic-bezier(.16,1,.3,1),transform 180ms cubic-bezier(.16,1,.3,1)!important;isolation:isolate!important}
:host .wa-agent-operation-pointer__highlight-rect::before{content:""!important;position:absolute!important;inset:-1px!important;padding:1.5px!important;border-radius:inherit!important;background:linear-gradient(115deg,#60a5fa,#818cf8 55%,#a78bfa)!important;mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0)!important;mask-composite:exclude!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__highlight-rect::after{content:""!important;position:absolute!important;inset:-10px!important;border-radius:inherit!important;background:radial-gradient(ellipse at 20% 50%,rgba(96,165,250,.18),transparent 65%),radial-gradient(ellipse at 80% 50%,rgba(167,139,250,.14),transparent 65%)!important;z-index:-1!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__highlight[data-effect="script"] .wa-agent-operation-pointer__highlight-rect{border-color:rgba(16,185,129,.72)!important;background:rgba(16,185,129,.05)!important;box-shadow:0 0 0 3px rgba(16,185,129,.12)!important}
:host .wa-agent-operation-pointer__highlight[data-effect="script"] .wa-agent-operation-pointer__highlight-rect::before{background:linear-gradient(115deg,#10b981,#38bdf8 55%,#818cf8)!important}
:host .wa-agent-operation-pointer__highlight[data-effect="right-click"] .wa-agent-operation-pointer__highlight-rect{border-color:rgba(245,158,11,.72)!important;background:rgba(245,158,11,.05)!important}
:host .wa-agent-operation-pointer__highlight[data-effect="right-click"] .wa-agent-operation-pointer__highlight-rect::before{background:linear-gradient(115deg,#f59e0b,#ec4899 55%,#a855f7)!important}
:host .wa-agent-operation-pointer__highlight.is-active .wa-agent-operation-pointer__highlight-rect{opacity:1!important;transform:scale(1)!important}
:host .wa-agent-operation-pointer__highlight.is-fading .wa-agent-operation-pointer__highlight-rect{opacity:0!important;transform:scale(.995)!important}
:host .wa-agent-operation-pointer__burst{position:absolute!important;left:0!important;top:0!important;width:0!important;height:0!important;pointer-events:none!important;overflow:visible!important}
:host .wa-agent-operation-pointer__spark{position:absolute!important;left:-3px!important;top:-3px!important;opacity:0;pointer-events:none!important;will-change:transform,opacity!important}
:host .wa-agent-operation-pointer__spark[data-shape="pill"]{width:9px!important;height:4px!important;border-radius:999px!important}
:host .wa-agent-operation-pointer__spark[data-shape="dot"]{width:6.5px!important;height:6.5px!important;border-radius:50%!important}
:host .wa-agent-operation-pointer__spark[data-shape="diamond"]{width:7px!important;height:7px!important;border-radius:1.5px!important}
:host .wa-agent-operation-pointer__burst.is-bursting .wa-agent-operation-pointer__spark{animation:wa-agent-operation-pointer-spark var(--wa-pointer-burst-duration,1250ms) var(--wa-spark-delay,0ms) linear forwards!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__burst,
:host(.is-hud-overlap) .wa-agent-operation-pointer__burst{opacity:0!important;visibility:hidden!important}
:host(.is-clicking) .wa-agent-operation-pointer__ring::before{animation:wa-agent-operation-pointer-ripple var(--wa-pointer-ripple-duration,1050ms) cubic-bezier(.22,.61,.36,1) forwards!important}
:host(.is-clicking) .wa-agent-operation-pointer__ring::after{animation:wa-agent-operation-pointer-ripple var(--wa-pointer-ripple-duration,1050ms) 160ms cubic-bezier(.22,.61,.36,1) forwards!important}
@keyframes wa-agent-operation-pointer-spark{0%{opacity:0;transform:translate3d(0,0,0) scale(.4) rotate(0deg)}12%{opacity:1;transform:translate3d(calc(var(--wa-dx) * .34),calc(var(--wa-dy) * .34),0) scale(1.12) rotate(calc(var(--wa-rot) * .3))}28%{opacity:1;transform:translate3d(calc(var(--wa-dx) * .62),calc(var(--wa-dy) * .62 + 2px),0) scale(1.06) rotate(calc(var(--wa-rot) * .6))}48%{opacity:.94;transform:translate3d(calc(var(--wa-dx) * .84),calc(var(--wa-dy) * .84 + 6px),0) scale(.98) rotate(calc(var(--wa-rot) * .85))}72%{opacity:.65;transform:translate3d(calc(var(--wa-dx) * 1.02),calc(var(--wa-dy) * 1.02 + 12px),0) scale(.82) rotate(calc(var(--wa-rot) * 1.08))}100%{opacity:0;transform:translate3d(calc(var(--wa-dx) * 1.16),calc(var(--wa-dy) * 1.16 + 20px),0) scale(.45) rotate(calc(var(--wa-rot) * 1.3))}}
@keyframes wa-agent-operation-pointer-ambient-pulse{0%{opacity:.72}40%{opacity:1}100%{opacity:.85}}
@keyframes wa-agent-operation-pointer-scan{0%{opacity:0;transform:translate3d(0,-56px,0)}14%{opacity:.92}82%{opacity:.75}100%{opacity:0;transform:translate3d(0,100vh,0)}}
@keyframes wa-agent-operation-pointer-press{0%{transform:translate3d(0,0,0) scale(1)}35%{transform:translate3d(0,1.5px,0) scale(.88) rotate(-4deg)}100%{transform:translate3d(0,0,0) scale(1)}}
@keyframes wa-agent-operation-pointer-scroll-bob{from{transform:translateY(-2px)}to{transform:translateY(2.5px)}}
@keyframes wa-agent-operation-pointer-scroll-bob-up{from{transform:translateY(2.5px)}to{transform:translateY(-2px)}}
@keyframes wa-agent-operation-pointer-ripple{0%{opacity:.92;transform:scale(.18)}100%{opacity:0;transform:scale(2.45)}}
@keyframes wa-agent-operation-pointer-flow{from{transform:translate3d(-2%,0,0) scale(.98)}to{transform:translate3d(2%,1%,0) scale(1.04)}}
@keyframes wa-agent-operation-pointer-breathe{from{opacity:.55}to{opacity:1}}
@keyframes wa-agent-operation-pointer-trail-fade{0%{opacity:.85}75%{opacity:.38}100%{opacity:0}}
@keyframes wa-agent-operation-pointer-dot-fade{0%{opacity:.95;transform:scale(1)}100%{opacity:0;transform:scale(.6)}}
@keyframes wa-agent-operation-pointer-badge-in{from{opacity:0;transform:translate3d(0,3px,0) scale(.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
/* Higher specificity keeps reduced motion above every operation-phase animation. */
:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]),:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *,:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *::before,:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *::after{animation:none!important;transition:none!important}
:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"].is-clicking) .wa-agent-operation-pointer__ring::before{opacity:.45!important;transform:scale(.7)!important}
@media (prefers-reduced-motion:reduce){:host([data-duoflow-pointer-root][data-duoflow-pointer-root]),:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *,:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *::before,:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *::after{animation:none!important;transition:none!important}:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) .wa-agent-operation-pointer__highlight-rect{transform:none!important}:host([data-duoflow-pointer-root][data-duoflow-pointer-root].is-clicking) .wa-agent-operation-pointer__ring::before{opacity:.45!important;transform:scale(.7)!important}}
@media (forced-colors:active){:host .wa-agent-operation-pointer__glyph{fill:Canvas!important;stroke:CanvasText!important}:host .wa-agent-operation-pointer__sheen,:host .wa-agent-operation-pointer__thinking-halo,:host .wa-agent-operation-pointer__burst,:host .wa-agent-operation-pointer__ambient,:host .wa-agent-operation-pointer__scan,:host .wa-agent-operation-pointer__highlight-rect::before,:host .wa-agent-operation-pointer__highlight-rect::after{display:none!important}:host .wa-agent-operation-pointer__highlight-rect{border-color:Highlight!important}}
.wa-agent-operation-pointer__cursor{transition:transform var(--wa-pointer-move-duration,220ms) cubic-bezier(.16,1,.3,1)!important}
button:disabled{opacity:.5!important;cursor:default!important}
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
  status: HTMLElement;
  statusText: HTMLElement;
  pauseButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  undoButton: HTMLButtonElement;
  countdown: HTMLElement;
  closeProgress: HTMLElement;
  svg: SVGSVGElement;
} {
  // Remove any orphaned pointer root left behind by a previous extension reload or remount so
  // two cursors / control docks can never coexist in the same document.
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
  const status = document.createElement("div");
  status.className = "wa-agent-operation-pointer__status";
  const agent = document.createElement("span");
  agent.className = "wa-agent-operation-pointer__agent";
  agent.setAttribute("aria-hidden", "true");
  const statusText = document.createElement("span");
  statusText.className = "wa-agent-operation-pointer__status-text";
  statusText.setAttribute("role", "status");
  statusText.setAttribute("aria-live", "polite");
  const dockDivider = document.createElement("span");
  dockDivider.className = "wa-agent-operation-pointer__dock-divider";
  dockDivider.setAttribute("aria-hidden", "true");
  const pauseButton = document.createElement("button");
  pauseButton.type = "button";
  pauseButton.className = "wa-agent-operation-pointer__pause";
  pauseButton.textContent = "暂停";
  pauseButton.setAttribute("aria-label", "暂停 Agent 并由我接管");
  pauseButton.title = "暂停 Agent 并由我接管";
  pauseButton.hidden = true;
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "wa-agent-operation-pointer__close";
  closeButton.textContent = "隐藏指针";
  closeButton.setAttribute("aria-label", "隐藏 Agent 操作指针");
  closeButton.title = "隐藏 Agent 操作指针";
  const undoButton = document.createElement("button");
  undoButton.type = "button";
  undoButton.className = "wa-agent-operation-pointer__undo";
  undoButton.textContent = "撤销";
  undoButton.setAttribute("aria-label", "撤销隐藏操作指针");
  undoButton.hidden = true;
  const countdown = document.createElement("span");
  countdown.className = "wa-agent-operation-pointer__countdown";
  countdown.hidden = true;
  countdown.setAttribute("aria-hidden", "true");
  const closeProgress = document.createElement("span");
  closeProgress.className = "wa-agent-operation-pointer__close-progress";
  closeProgress.hidden = true;
  closeProgress.setAttribute("aria-hidden", "true");
  status.append(
    agent,
    statusText,
    dockDivider,
    pauseButton,
    closeButton,
    countdown,
    undoButton,
    closeProgress,
  );
  cursor.append(thinkingHalo, svg);
  const highlight = document.createElement("div");
  highlight.className = "wa-agent-operation-pointer__highlight";
  highlight.dataset.duoflowOwned = "duoflow";
  highlight.dataset.duoflowSurface = "operation-pointer";
  highlight.style.pointerEvents = "none";
  shadow.append(ambient, scan, trail, highlight, ring, burst, cursor, badge, status);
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
    status,
    statusText,
    pauseButton,
    closeButton,
    undoButton,
    countdown,
    closeProgress,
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
  let burstTimer: ReturnType<typeof setTimeout> | undefined;
  let passthroughTimer: ReturnType<typeof setTimeout> | undefined;
  let doubleClickTimer: ReturnType<typeof setTimeout> | undefined;
  let badgeTimer: ReturnType<typeof setTimeout> | undefined;
  let scanTimer: ReturnType<typeof setTimeout> | undefined;
  let actionStatusTimer: ReturnType<typeof setTimeout> | undefined;
  let transientActionLabel: string | undefined;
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
    status,
    statusText,
    pauseButton,
    closeButton,
    undoButton,
    countdown,
    closeProgress,
    svg,
  } = createPointerRoot(document);
  root.dataset.reducedMotion = String(reducedMotion);
  const style = installStyle(document, shadow);
  let activity: OperationPointerActivity = {
    phase: "idle",
    label: "Agent · 待机",
    active: false,
    canPause: false,
  };
  let temporaryClosed = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let countdownTimer: ReturnType<typeof setInterval> | undefined;
  let closeGeneration = 0;
  let closeCommitting = false;
  let closeRemainingMs = 0;
  let closeDeadline = 0;
  let closePaused = false;
  let position = readPosition(window) ?? defaultPosition(window);
  /**
   * True while the pointer is being placed without an element to follow (initialize, a restored
   * stored position, or an explicit moveTo). Following a real element clears it, so the pointer
   * and pill stay next to that element even when it sits in the page's top-left prose area.
   */
  let relocating = true;
  let hasExplicitMove = false;
  let activeTargetRect: { left: number; top: number; right: number; bottom: number } | undefined;
  const layoutStatus = () => {
    if (disposed) return;
    const width = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1024);
    const height = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 768);
    const padding = 8;
    status.style.setProperty(
      "max-width",
      `${Math.max(1, Math.min(440, width - 2 * padding))}px`,
      "important",
    );
    const rect = status.getBoundingClientRect();
    const statusWidth = rect.width || 280;
    const statusHeight = rect.height || 38;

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
              Math.max(padding, panelRect.left - POINTER_CURSOR_WIDTH - 24),
              Math.max(padding, panelRect.bottom - POINTER_CURSOR_HEIGHT - 24),
              window,
            )
          : defaultPosition(window);
        if (parked.x !== position.x || parked.y !== position.y) {
          position = parked;
          placeCursor(parked.x, parked.y);
        }
      }
    }

    // Fixed bottom-center Control Dock: stays anchored so the user never has to chase a moving
    // cursor to click "暂停" or "隐藏指针". When a right-side panel is open, center in the left gutter.
    const availableRight =
      panelRect && panelRect.left > statusWidth + padding * 3 ? panelRect.left - padding : width;
    const preferredX = Math.round((availableRight - statusWidth) / 2);
    const preferredY = height - statusHeight - POINTER_DOCK_BOTTOM_GAP;
    let left = Math.max(padding, Math.min(width - statusWidth - padding, preferredX));
    let top = Math.max(padding, Math.min(height - statusHeight - padding, preferredY));
    if (
      region.headingRect &&
      intersects(left, top, statusWidth, statusHeight, region.headingRect)
    ) {
      const below = region.headingRect.bottom + padding;
      if (below + statusHeight <= height - padding && below > top) top = below;
    }
    const protectedRects: DOMRect[] = [];
    const hudRects: DOMRect[] = [];
    let hasRunningMiniHud = false;
    for (const host of document.querySelectorAll<HTMLElement>("[data-duoflow-root]")) {
      if (host.shadowRoot?.querySelector("[data-mini-hud][data-running]:not([data-exiting])")) {
        hasRunningMiniHud = true;
      }
      const candidates =
        host.shadowRoot?.querySelectorAll<HTMLElement>(
          ".wa-page-panel, .mini-composer, .mini-answer, .mini-queued, .wa-fab, .wa-selection-toolbar, .wa-annotation-editor, .wa-inline-agent, .wa-xlate-card",
        ) ?? [];
      for (const entry of candidates) {
        const rect = entry.getBoundingClientRect();
        if (!rect?.width || !rect.height) continue;
        protectedRects.push(rect);
        if (entry.matches(".mini-composer, .mini-answer, .mini-queued")) hudRects.push(rect);
      }
    }
    const avoidRects: Array<{ left: number; top: number; right: number; bottom: number }> = [
      ...protectedRects,
    ];
    if (activeTargetRect) {
      avoidRects.push({
        left: activeTargetRect.left - 12,
        top: activeTargetRect.top - 12,
        right: activeTargetRect.right + 12,
        bottom: activeTargetRect.bottom + 12,
      });
    }
    const overlapsAny = (x: number, y: number) =>
      avoidRects.some((rect) => intersects(x, y, statusWidth, statusHeight, rect));
    if (overlapsAny(left, top)) {
      const clampX = (x: number) => Math.max(padding, Math.min(width - statusWidth - padding, x));
      const clampY = (y: number) => Math.max(padding, Math.min(height - statusHeight - padding, y));
      // Evaluate in strict side preference order (left → right → above → below → viewport top),
      // picking the first slot that clears *every* protected surface and active click target.
      const overlapping = avoidRects.filter((rect) =>
        intersects(left, top, statusWidth, statusHeight, rect),
      );
      const candidateSlots: Array<{ x: number; y: number }> = [];
      for (const rect of overlapping) {
        if (rect.left - statusWidth - padding >= padding)
          candidateSlots.push({ x: rect.left - statusWidth - padding, y: clampY(top) });
      }
      for (const rect of overlapping) {
        if (rect.right + padding + statusWidth <= width - padding)
          candidateSlots.push({ x: rect.right + padding, y: clampY(top) });
      }
      for (const rect of overlapping) {
        if (rect.top - statusHeight - padding >= padding)
          candidateSlots.push({ x: clampX(left), y: rect.top - statusHeight - padding });
      }
      for (const rect of overlapping) {
        if (rect.bottom + padding + statusHeight <= height - padding)
          candidateSlots.push({ x: clampX(left), y: rect.bottom + padding });
      }
      candidateSlots.push(
        { x: clampX(width - statusWidth - padding), y: padding },
        { x: padding, y: padding },
      );
      const clearSlot = candidateSlots.find((slot) => !overlapsAny(slot.x, slot.y));
      if (clearSlot) {
        left = clearSlot.x;
        top = clearSlot.y;
      } else {
        for (const rect of protectedRects) {
          if (!intersects(left, top, statusWidth, statusHeight, rect)) continue;
          if (rect.left - statusWidth - padding >= padding) {
            left = rect.left - statusWidth - padding;
          } else if (rect.right + padding + statusWidth <= width - padding) {
            left = rect.right + padding;
          } else if (rect.top - statusHeight - padding >= padding) {
            top = rect.top - statusHeight - padding;
          } else if (rect.bottom + padding + statusHeight <= height - padding) {
            top = rect.bottom + padding;
          }
        }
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
    status.style.setProperty("left", `${left}px`, "important");
    status.style.setProperty("top", `${top}px`, "important");
    // A page-sized panel leaves no gutter for the independent status pill. Likewise, while Mini HUD
    // is mounted on screen and the agent is only thinking/streaming (passive mode), Mini HUD already
    // shows the live response, queue pill, and stop control — hiding the detached dark status pill
    // avoids duplicate stop controls and narrow-viewport overlap with `.mini-queued`.
    const coversPage = (rect: DOMRect) => rect.width >= width - 24 && rect.height >= height - 24;
    const suppressPassiveMiniHudPill =
      hasRunningMiniHud &&
      hudRects.length > 0 &&
      pointerMode === "passive" &&
      activity.surface !== "inline" &&
      !temporaryClosed;
    status.style.setProperty(
      "visibility",
      suppressPassiveMiniHudPill ||
        protectedRects.some(
          (rect) => coversPage(rect) && intersects(left, top, statusWidth, statusHeight, rect),
        )
        ? "hidden"
        : "inherit",
      "important",
    );
    if (badge.classList.contains("is-shown")) placeBadge(position.x, position.y);
  };
  const onViewportResize = () => {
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
    layoutStatus();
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
          layoutStatus();
        });
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["style", "class", "hidden", "data-running", "data-exiting"],
        });
        const onPanelTransitionEnd = (event: Event) => {
          if (event.target instanceof HTMLElement && event.target.matches(".wa-page-panel"))
            layoutStatus();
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
    if (fromHistory && activity.active && enabled && !temporaryClosed && !disposed) {
      showActionStatus("← 返回上一页");
      showActionBadge("hover", "← 返回上一页", position.x, position.y);
    }
  };
  const onPopState = () => syncRouteChange(true);
  const onHashChange = () => syncRouteChange(false);
  window.addEventListener("popstate", onPopState);
  window.addEventListener("hashchange", onHashChange);
  const clearActionStatus = () => {
    if (actionStatusTimer !== undefined) clearTimeout(actionStatusTimer);
    actionStatusTimer = undefined;
    transientActionLabel = undefined;
  };
  const showActionStatus = (label: string | undefined) => {
    const text = label?.trim() ?? "";
    if (!text || text === "待机" || !activity.active || disposed || !enabled || temporaryClosed)
      return;
    transientActionLabel = `Agent · ${text}`;
    statusText.textContent = transientActionLabel;
    layoutStatus();
    if (actionStatusTimer !== undefined) clearTimeout(actionStatusTimer);
    actionStatusTimer = setTimeout(
      () => {
        actionStatusTimer = undefined;
        transientActionLabel = undefined;
        if (!disposed && !temporaryClosed) {
          statusText.textContent = activity.label;
          layoutStatus();
        }
      },
      Math.round(ACTION_STATUS_TTL_MS * paceFactor()),
    );
  };
  const recordTrailStep = (x: number, y: number) => {
    if (disposed || !enabled || temporaryClosed || reducedMotion) return;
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
    if (status.style.visibility !== "hidden") {
      const dockRect = status.getBoundingClientRect();
      if (dockRect.width > 0 && dockRect.height > 0) avoidBoxes.push(dockRect);
    }
    const overlapsBoxes = (candidateLeft: number, candidateTop: number) =>
      avoidBoxes.some((box) => intersects(candidateLeft, candidateTop, badgeWidth, badgeHeight, box));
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
  const syncPassiveBadge = () => {
    if (disposed || !enabled || temporaryClosed) return;
    if (pointerMode !== "passive" || !activity.active) {
      if (badge.dataset.kind === "thinking") clearBadge();
      return;
    }
    // Preserve a freshly displayed interactive action badge (click / scroll / read / back) until
    // its short display timer completes, instead of clobbering it immediately with "思考中…".
    if (badgeTimer !== undefined) return;
    const label =
      activity.phase === "approval"
        ? "等待审批"
        : activity.phase === "stopping"
          ? "正在停止…"
          : "思考中…";
    badge.replaceChildren();
    const dot = document.createElement("span");
    dot.className = "wa-agent-operation-pointer__badge-dot";
    const text = document.createElement("span");
    text.textContent = label;
    badge.append(dot, text);
    badge.dataset.kind = "thinking";
    placeBadge(position.x, position.y);
    badge.classList.add("is-shown");
  };
  const showActionBadge = (
    effect: PointerEffect | undefined,
    detail: string | undefined,
    x: number,
    y: number,
  ) => {
    if (disposed || !enabled || temporaryClosed || !effect) return;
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
        if (pointerMode === "passive" && activity.active) syncPassiveBadge();
      },
      Math.round(BADGE_TTL_MS * paceFactor()),
    );
  };
  const triggerScanSweep = (label?: string) => {
    if (disposed || !enabled || temporaryClosed) return;
    clearBadge();
    root.dataset.effect = "scan";
    if (label) showActionStatus(label);
    if (activity.active) reveal();
    if (reducedMotion) return;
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
    if (disposed || !enabled || temporaryClosed || reducedMotion) return;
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
    root.style.setProperty(
      "opacity",
      temporaryClosed || activity.active ? "1" : ".55",
      "important",
    );
    root.style.setProperty("visibility", "visible", "important");
  };
  /**
   * `passive` while the run only thinks/reads; `interactive` once something is actually being
   * pointed at on the page. In passive mode the enlarged cursor stays visible with a calm thinking
   * halo and tag so the user always knows where the cursor starts.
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
    layoutStatus();
    syncPassiveBadge();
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
    statusText.textContent = transientActionLabel ?? activity.label;
    pauseButton.hidden = !activity.active || !activity.canPause || !options.onPause;
    pauseButton.disabled = activity.phase === "stopping";
    layoutStatus();
    syncPassiveBadge();
  };
  const cancelTemporaryClose = () => {
    if (disposed || closeCommitting) return;
    ++closeGeneration;
    if (closeTimer) clearTimeout(closeTimer);
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = undefined;
    closeTimer = undefined;
    closeRemainingMs = 0;
    closeDeadline = 0;
    closePaused = false;
    temporaryClosed = false;
    root.removeAttribute("data-temporary-close");
    root.classList.remove("is-undo-paused");
    cursor.classList.remove("is-temporarily-hidden");
    svg.style.removeProperty("display");
    undoButton.hidden = true;
    closeButton.hidden = false;
    countdown.hidden = true;
    closeProgress.hidden = true;
    const restoreFocus = shadow.activeElement === undoButton;
    renderActivity();
    if (enabled) reveal();
    if (restoreFocus) closeButton.focus({ preventScroll: true });
  };
  const commitClose = (generation: number) => {
    closeTimer = undefined;
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = undefined;
    closePaused = false;
    root.classList.remove("is-undo-paused");
    if (disposed || generation !== closeGeneration || !temporaryClosed || !enabled) return;
    closeCommitting = true;
    undoButton.disabled = true;
    countdown.hidden = true;
    closeProgress.hidden = true;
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
        root.classList.remove("is-visible", "is-clicking");
        setTimeout(
          () => {
            if (disposed || generation !== closeGeneration) return;
            hideNow();
          },
          reducedMotion ? 0 : 160,
        );
      })
      .catch(() => {
        if (!disposed && generation === closeGeneration) {
          closeCommitting = false;
          cancelTemporaryClose();
        }
      });
  };
  const startCloseCountdown = (generation: number, durationMs: number) => {
    closeRemainingMs = Math.max(0, durationMs);
    closeDeadline = performance.now() + closeRemainingMs;
    closePaused = false;
    root.classList.remove("is-undo-paused");
    countdown.textContent = `${Math.max(1, Math.ceil(closeRemainingMs / 1000))}s`;
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      const remaining = Math.max(0, closeDeadline - performance.now());
      countdown.textContent = `${Math.max(0, Math.ceil(remaining / 1000))}s`;
    }, 200);
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(() => commitClose(generation), closeRemainingMs);
  };
  status.addEventListener("pointerenter", () => {
    if (disposed || !temporaryClosed || closeCommitting || closePaused) return;
    closePaused = true;
    closeRemainingMs = Math.max(200, closeDeadline - performance.now());
    if (closeTimer) clearTimeout(closeTimer);
    if (countdownTimer) clearInterval(countdownTimer);
    closeTimer = undefined;
    countdownTimer = undefined;
    root.classList.add("is-undo-paused");
  });
  status.addEventListener("pointerleave", () => {
    if (disposed || !temporaryClosed || closeCommitting || !closePaused) return;
    startCloseCountdown(closeGeneration, closeRemainingMs);
  });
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
    root.dataset.temporaryClose = "1";
    root.classList.remove("is-clicking", "is-undo-paused");
    cursor.classList.add("is-temporarily-hidden");
    const generation = ++closeGeneration;
    svg.style.setProperty("display", "none", "important");
    highlight.replaceChildren();
    clearTrail();
    clearActionStatus();
    pauseButton.hidden = true;
    closeButton.hidden = true;
    undoButton.hidden = false;
    undoButton.disabled = false;
    countdown.hidden = false;
    closeProgress.hidden = false;
    statusText.textContent = "指针已关闭（设置可重开）";
    layoutStatus();
    startCloseCountdown(generation, 3000);
  });
  undoButton.addEventListener("click", (event) => {
    if (event.isTrusted && !disposed && temporaryClosed && !closeCommitting) {
      event.stopPropagation();
      cancelTemporaryClose();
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
    clearTimer(hideTimer);
    clearTimer(pulseTimer);
    clearTimer(burstTimer);
    clearTimer(passthroughTimer);
    clearTimer(doubleClickTimer);
    clearTimer(scanTimer);
    clearBadge();
    clearTrail();
    clearActionStatus();
    removeHighlight(true);
    activeTargetRect = undefined;
    hideTimer = undefined;
    pulseTimer = undefined;
    burstTimer = undefined;
    passthroughTimer = undefined;
    doubleClickTimer = undefined;
    scanTimer = undefined;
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
    if (temporaryClosed) return false;
    if (disposed || !enabled || !finitePoint(x) || !finitePoint(y)) {
      hideNow();
      return false;
    }
    if (activate) {
      syncRouteChange(false);
      relocating = false;
      setPointerMode("interactive");
    }
    const clamped = clampPosition(x, y, window);
    position = clamped;
    // A plain moveTo has no element to follow; if it lands on the page's prose, the pointer
    // relocates to the FAB corner along with the status pill.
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
    layoutStatus();
    // layoutStatus may park the pointer away from the requested point. Draw and persist that
    // final point, or a later placeCursor puts the arrow back on the heading while the pill stays.
    x = position.x;
    y = position.y;
    clearTimer(hideTimer);
    hideTimer = undefined;
    // Idle, stopped, or finished runs have nothing to point at during initialize(), so keep the
    // overlay hidden. Explicit interactive actions (click_at / showForElement / showForRect) still
    // reveal briefly even if activity sync lags behind, then auto-hide after TERMINAL_HIDE_DELAY_MS.
    if (!activity.active) {
      if (activate || root.classList.contains("is-visible"))
        hideTimer = setTimeout(hideNow, TERMINAL_HIDE_DELAY_MS);
      else hideNow();
    }
    if (action !== undefined) root.dataset.action = action;
    if (activate) {
      recordTrailStep(x, y);
      showActionStatus(action);
    }
    placeCursor(x, y);
    if (persist) savePosition(x, y, window);
    if (!activate && !activity.active && !root.classList.contains("is-visible")) return true;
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
    if (disposed || !enabled || temporaryClosed) return false;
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
      temporaryClosed ||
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
      const wasVisible = root.classList.contains("is-visible");
      activity = { ...value };
      clearActionStatus();
      if (disposed || temporaryClosed) return;
      if (activity.active && !wasActive && !wasVisible && !hasExplicitMove && enabled) {
        // First appearance for a new run with no prior mouse movement: start cleanly at
        // bottom-center just above the Control Dock.
        relocating = true;
        const fresh = defaultPosition(window);
        const panelRect = openPanelRect(document);
        const startPos =
          panelRect && panelRect.left > POINTER_CURSOR_WIDTH + 160
            ? {
                x: Math.max(
                  POINTER_EDGE + POINTER_HOTSPOT_X,
                  Math.round(panelRect.left / 2 - 48),
                ),
                y: fresh.y,
              }
            : fresh;
        position = clampPosition(startPos.x, startPos.y, window);
        placeCursor(position.x, position.y);
      }
      renderActivity();
      if (!enabled) return;
      // A run that is only thinking, streaming or reading has nothing on the page to point at;
      // drop back to the compact pill until a tool actually targets something.
      if (!ACTIVE_TARGET_PHASES.has(activity.phase)) setPointerMode("passive");
      // Only stay on the page while the Agent is working; once the run ends
      // (idle/completed/failed) show the final state briefly, then get out of the way.
      if (activity.active) {
        clearTimer(hideTimer);
        hideTimer = undefined;
        reveal();
        return;
      }
      if (!root.classList.contains("is-visible")) return;
      clearTimer(hideTimer);
      // Explicit idle clear (e.g. after closing an Inline Agent card) should dismiss immediately
      // instead of rewriting the lingering pill to "Agent · 待机" for another 4 seconds.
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
    cancelTemporaryClose,
    setEnabled(value) {
      const wasEnabled = enabled;
      enabled = value;
      if (!enabled) {
        ++closeGeneration;
        clearTimer(closeTimer);
        closeTimer = undefined;
        if (countdownTimer) clearInterval(countdownTimer);
        countdownTimer = undefined;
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
      ring.style.setProperty("--wa-pointer-ripple-duration", `${Math.round(480 * paceFactor())}ms`);
    },
    setAction(action, actionOptions) {
      if (disposed || !enabled || temporaryClosed) return;
      setPointerMode("interactive");
      root.dataset.action = action;
      if (actionOptions?.effect) root.dataset.effect = actionOptions.effect;
      else delete root.dataset.effect;
      removeHighlight(true);
      showActionStatus(action);
      if (actionOptions?.effect === "scan") {
        triggerScanSweep(action);
      } else if (actionOptions?.effect) {
        showActionBadge(actionOptions.effect, actionOptions.detail, position.x, position.y);
      }
      if (activity.active) reveal();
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
      if (disposed || !enabled || temporaryClosed) return;
      setPointerMode("interactive");
      if (effect) root.dataset.effect = effect;
      // Briefly make the dock click-through while the paired CDP trusted click dispatches so the
      // overlay can never intercept a real mousePressed event even on a bottom-center target.
      root.dataset.passthrough = "1";
      clearTimer(passthroughTimer);
      passthroughTimer = setTimeout(() => {
        passthroughTimer = undefined;
        delete root.dataset.passthrough;
      }, 450);
      reveal();
      if (!activity.active) {
        clearTimer(hideTimer);
        hideTimer = setTimeout(hideNow, TERMINAL_HIDE_DELAY_MS);
      }
      if (effect) showActionBadge(effect, detail, position.x, position.y);
      const fireRing = () => {
        if (disposed || !enabled || temporaryClosed) return;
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
        doubleClickTimer = setTimeout(() => {
          doubleClickTimer = undefined;
          fireRing();
          fireBurst(effect);
        }, Math.round(180 * paceFactor()));
      }
      clearTimer(pulseTimer);
      pulseTimer = setTimeout(
        () => root.classList.remove("is-clicking"),
        reducedMotion
          ? 140
          : Math.round((effect === "double-click" ? 1420 : 1220) * paceFactor()),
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
      window.removeEventListener("resize", onViewportResize);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("hashchange", onHashChange);
      for (const observer of panelObservers) observer.disconnect();
      for (const remove of panelListeners) remove();
      panelObservers.length = 0;
      panelListeners.length = 0;
      clearTimer(hideTimer);
      clearTimer(pulseTimer);
      clearTimer(burstTimer);
      clearTimer(passthroughTimer);
      clearTimer(doubleClickTimer);
      clearTimer(scanTimer);
      clearTimer(closeTimer);
      clearBadge();
      clearTrail();
      clearActionStatus();
      if (countdownTimer) clearInterval(countdownTimer);
      ++closeGeneration;
      clearHighlightTimers();
      highlight.replaceChildren();
      root.remove();
      if (style.dataset.duoflowOwned === "true") style.remove();
    },
  };
}
