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
const POINTER_STATUS_GAP_X = 18;
const POINTER_STATUS_GAP_Y = 30;
const POINTER_HOTSPOT_X = 5;
const POINTER_HOTSPOT_Y = 3;
const TRAIL_MAX_NODES = 14;
const TRAIL_TTL_MS = 2_200;
const ACTION_STATUS_TTL_MS = 1_500;
const BADGE_TTL_MS = 1_100;
/** The page's own text starts at the very top of the viewport; the pill must not join it there. */
const POINTER_HEADING_BAND = 80;
const LAUNCHER_SIZE = 64;
const LAUNCHER_GAP = 24;

function viewportSize(window: Window): { width: number; height: number } {
  return {
    width: Math.max(
      1,
      Number(window.innerWidth) || Number(window.document.documentElement?.clientWidth) || 1024,
    ),
    height: Math.max(
      1,
      Number(window.innerHeight) || Number(window.document.documentElement?.clientHeight) || 768,
    ),
  };
}

function defaultPosition(window: Window): { x: number; y: number } {
  const { width, height } = viewportSize(window);
  // Leave enough horizontal room to the right of the cursor for the status pill so the cursor
  // naturally sits at the top-left of the pill rather than flipping to its right side.
  return {
    x: Math.max(POINTER_EDGE, width - LAUNCHER_SIZE - LAUNCHER_GAP - POINTER_STATUS_GAP_X - 248),
    y: Math.max(POINTER_EDGE, height - LAUNCHER_SIZE - LAUNCHER_GAP - POINTER_STATUS_GAP_Y - 44),
  };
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
/* Working ambient breathing glow around all 4 viewport edges */
:host .wa-agent-operation-pointer__ambient{position:absolute!important;inset:0!important;overflow:hidden!important;pointer-events:none!important;opacity:0!important;transition:opacity 280ms cubic-bezier(.16,1,.3,1)!important}
:host .wa-agent-operation-pointer__ambient::before{content:""!important;position:absolute!important;inset:0!important;box-shadow:inset 0 0 0 2.5px rgba(99,102,241,.52),inset 0 0 22px 2px rgba(99,102,241,.22),inset 0 0 42px rgba(56,189,248,.14)!important;animation:wa-agent-operation-pointer-ambient-breathe 2.6s ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__ambient::after{content:""!important;position:absolute!important;inset:0!important;padding:2.5px!important;background:linear-gradient(125deg,rgba(56,189,248,.78),rgba(99,102,241,.78) 45%,rgba(168,85,247,.72) 80%,rgba(56,189,248,.78))!important;mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0)!important;mask-composite:exclude!important;opacity:.75!important;animation:wa-agent-operation-pointer-ambient-breathe 2.6s ease-in-out infinite alternate-reverse!important}
:host(.is-operating) .wa-agent-operation-pointer__ambient{opacity:1!important}
:host(.is-operating[data-mode="passive"]) .wa-agent-operation-pointer__ambient{opacity:.82!important}
:host(.is-operating[data-effect="script"]) .wa-agent-operation-pointer__ambient::before,
:host(.is-operating[data-effect="scan"]) .wa-agent-operation-pointer__ambient::before{box-shadow:inset 0 0 0 2.5px rgba(16,185,129,.52),inset 0 0 22px 2px rgba(56,189,248,.24),inset 0 0 42px rgba(99,102,241,.16)!important}
:host(.is-operating[data-effect="script"]) .wa-agent-operation-pointer__ambient::after,
:host(.is-operating[data-effect="scan"]) .wa-agent-operation-pointer__ambient::after{background:linear-gradient(125deg,rgba(16,185,129,.82),rgba(56,189,248,.82) 50%,rgba(99,102,241,.78))!important}
:host(.is-operating[data-agent-phase="approval"]) .wa-agent-operation-pointer__ambient::before{box-shadow:inset 0 0 0 2.5px rgba(245,158,11,.62),inset 0 0 24px 2px rgba(251,191,36,.24)!important}
:host(.is-operating[data-agent-phase="approval"]) .wa-agent-operation-pointer__ambient::after{background:linear-gradient(125deg,rgba(251,191,36,.85),rgba(245,158,11,.85) 55%,rgba(249,115,22,.78))!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__ambient{opacity:0!important}
/* Scan sweep beam for pure-read run_js / page inspection (no !important on animated properties so @keyframes can drive them) */
:host .wa-agent-operation-pointer__scan{position:absolute!important;left:0!important;right:0!important;top:0!important;height:120px!important;pointer-events:none!important;opacity:0;transform:translate3d(0,-120px,0);border-bottom:2px solid rgba(56,189,248,.78)!important;box-shadow:0 2px 18px rgba(56,189,248,.42)!important;background:linear-gradient(180deg,rgba(56,189,248,0) 0%,rgba(56,189,248,.12) 55%,rgba(99,102,241,.24) 94%,rgba(56,189,248,.52) 100%)!important;will-change:transform,opacity!important}
:host(.is-scanning) .wa-agent-operation-pointer__scan{animation:wa-agent-operation-pointer-scan var(--wa-pointer-scan-duration,840ms) cubic-bezier(.22,1,.36,1) forwards!important}
:host .wa-agent-operation-pointer__trail{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;overflow:visible!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__trail-path{fill:none!important;stroke:rgba(129,140,248,.62)!important;stroke-width:2px!important;stroke-linecap:round!important;stroke-dasharray:5 4!important;filter:drop-shadow(0 0 3px rgba(99,102,241,.35))!important;animation:wa-agent-operation-pointer-trail-fade var(--wa-pointer-trail-duration,2200ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host .wa-agent-operation-pointer__trail-dot{fill:rgba(129,140,248,.85)!important;stroke:#ffffff!important;stroke-width:1.2px!important;animation:wa-agent-operation-pointer-dot-fade var(--wa-pointer-trail-duration,2200ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__trail{opacity:0!important}
:host .wa-agent-operation-pointer__cursor{position:absolute!important;left:0!important;top:0!important;width:36px!important;height:40px!important;transform-origin:5px 3px!important;will-change:transform!important}
/* Passive mode: the run is only thinking/reading, so no page element is being pointed at. Hide
   the detached cursor arrow cleanly so it never floats aimlessly over blank space, while keeping
   the ambient breathing edge glow and the compact glassmorphic status pill. */
:host([data-mode="passive"]) .wa-agent-operation-pointer__icon{opacity:0!important;visibility:hidden!important;transform:translate3d(0,0,0) scale(.84);transition:opacity 180ms ease,transform 200ms cubic-bezier(.16,1,.3,1),visibility 0s linear 180ms!important}
:host([data-mode="passive"]) .wa-agent-operation-pointer__ring{opacity:0!important;visibility:hidden!important}
:host([data-mode="passive"]) .wa-agent-operation-pointer__highlight{display:none!important}
:host(.is-hud-overlap) .wa-agent-operation-pointer__icon{opacity:0!important;visibility:hidden!important;transition:opacity 300ms ease,visibility 0s linear 300ms!important}
:host(.is-hud-overlap) .wa-agent-operation-pointer__ring{opacity:0!important;transition:opacity 300ms ease!important}
:host(:not(.is-hud-overlap)) .wa-agent-operation-pointer__icon{transition:opacity 200ms ease,transform 220ms cubic-bezier(.16,1,.3,1),visibility 0s!important}
/* reduced-motion 已有全局 transition:none 规则,data-reduced-motion 下淡出退化为立即隐藏。 */
:host([data-reduced-motion="true"].is-hud-overlap) .wa-agent-operation-pointer__icon{transition:none!important;opacity:0!important;visibility:hidden!important}
:host([data-reduced-motion="true"].is-hud-overlap) .wa-agent-operation-pointer__ring{transition:none!important;opacity:0!important}
:host .wa-agent-operation-pointer__icon{display:block!important;width:36px!important;height:40px!important;overflow:visible!important;opacity:1!important;visibility:visible!important;transform:translate3d(0,0,0) scale(1);transform-origin:5px 3px!important;filter:drop-shadow(0 2px 6px rgba(99,102,241,.32)) drop-shadow(0 4px 10px rgba(15,23,42,.2))!important;transition:opacity 200ms cubic-bezier(.16,1,.3,1),transform 220ms cubic-bezier(.16,1,.3,1),visibility 0s!important}
:host(.is-clicking) .wa-agent-operation-pointer__icon{animation:wa-agent-operation-pointer-press 260ms cubic-bezier(.22,1,.36,1)!important}
:host .wa-agent-operation-pointer__glyph{fill:url(#wa-agent-pointer-fill)!important;stroke:url(#wa-agent-pointer-gradient)!important;stroke-width:3.2px!important;stroke-linejoin:round!important;stroke-linecap:round!important}
:host .wa-agent-operation-pointer__ring{position:absolute!important;width:54px!important;height:54px!important;pointer-events:none!important}
:host .wa-agent-operation-pointer__ring::before,:host .wa-agent-operation-pointer__ring::after{content:""!important;position:absolute!important;inset:0!important;box-sizing:border-box!important;border:2.5px solid #38bdf8!important;border-radius:50%!important;opacity:0;transform:scale(.22);transform-origin:center!important}
:host .wa-agent-operation-pointer__ring::before{background:radial-gradient(circle,rgba(56,189,248,.26),transparent 68%)!important}
:host .wa-agent-operation-pointer__ring::after{border-color:#6366f1!important}
:host([data-effect="right-click"]) .wa-agent-operation-pointer__ring::before{border-color:#f59e0b!important;background:radial-gradient(circle,rgba(245,158,11,.26),transparent 68%)!important}
:host([data-effect="right-click"]) .wa-agent-operation-pointer__ring::after{border-color:#a855f7!important}
:host([data-effect="type"]) .wa-agent-operation-pointer__ring::before,
:host([data-effect="script"]) .wa-agent-operation-pointer__ring::before{border-color:#10b981!important;background:radial-gradient(circle,rgba(16,185,129,.22),transparent 68%)!important}
:host([data-effect="type"]) .wa-agent-operation-pointer__ring::after,
:host([data-effect="script"]) .wa-agent-operation-pointer__ring::after{border-color:#38bdf8!important}
/* Floating per-action cue badge beside cursor (right-click, 2x, scroll arrows, keycap, JS) */
:host .wa-agent-operation-pointer__badge{position:absolute!important;left:0!important;top:0!important;display:inline-flex!important;align-items:center!important;gap:5px!important;padding:3px 8px!important;border:1px solid rgba(255,255,255,.18)!important;border-radius:999px!important;background:rgba(15,23,42,.9)!important;backdrop-filter:blur(10px)!important;color:#f8fafc!important;box-shadow:0 6px 18px rgba(15,23,42,.26)!important;font-size:11px!important;font-weight:600!important;line-height:16px!important;white-space:nowrap!important;pointer-events:none!important;opacity:0!important;visibility:hidden!important;transform:translate3d(0,4px,0) scale(.92)!important;transition:opacity 160ms ease,transform 180ms cubic-bezier(.16,1,.3,1),visibility 0s linear 160ms!important}
:host .wa-agent-operation-pointer__badge.is-shown{opacity:1!important;visibility:visible!important;transform:translate3d(0,0,0) scale(1)!important;transition-delay:0s!important}
:host .wa-agent-operation-pointer__badge[data-kind="key"]{padding:3px 9px!important;border-radius:7px!important;border-color:rgba(255,255,255,.22)!important;border-bottom:2.5px solid rgba(148,163,184,.55)!important;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace!important;font-size:11.5px!important;letter-spacing:.02em!important}
:host .wa-agent-operation-pointer__badge[data-kind="right-click"]{border-color:rgba(245,158,11,.48)!important;color:#fde68a!important}
:host .wa-agent-operation-pointer__badge[data-kind="script"]{border-color:rgba(16,185,129,.45)!important;color:#a7f3d0!important}
:host .wa-agent-operation-pointer__badge[data-kind="scroll"] .wa-agent-operation-pointer__badge-arrow{display:inline-block!important;animation:wa-agent-operation-pointer-scroll-bob 520ms ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__badge[data-kind="scroll-up"] .wa-agent-operation-pointer__badge-arrow{display:inline-block!important;animation:wa-agent-operation-pointer-scroll-bob-up 520ms ease-in-out infinite alternate!important}
:host .wa-agent-operation-pointer__badge svg{display:block!important;width:13px!important;height:13px!important;flex:none!important}
/* Glassmorphic status pill with circular icon buttons */
:host .wa-agent-operation-pointer__status{position:absolute!important;left:18px!important;top:30px!important;display:flex!important;align-items:center!important;gap:6px!important;box-sizing:border-box!important;min-height:30px!important;max-width:min(288px,calc(100vw - 24px))!important;padding:4px 5px 4px 11px!important;border:1px solid rgba(255,255,255,.15)!important;border-radius:999px!important;background:rgba(18,22,36,.88)!important;backdrop-filter:blur(12px) saturate(150%)!important;color:#f8fafc!important;box-shadow:0 8px 24px rgba(15,23,42,.26),inset 0 1px 0 rgba(255,255,255,.08)!important;font-size:11.5px!important;font-weight:500!important;line-height:17px!important;letter-spacing:0!important;white-space:nowrap!important;transform:translateZ(0);pointer-events:auto!important;transition:left 200ms cubic-bezier(.16,1,.3,1),top 200ms cubic-bezier(.16,1,.3,1)!important}
:host .wa-agent-operation-pointer__agent{display:block!important;flex:0 0 auto!important;width:7px!important;height:7px!important;margin:0 1px!important;border-radius:50%!important;background:#818cf8!important;box-shadow:0 0 8px rgba(129,140,248,.85)!important}
:host .wa-agent-operation-pointer__status-text{display:block!important;flex:1 1 auto!important;min-width:0!important;max-width:206px!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}
:host .wa-agent-operation-pointer__pause{display:inline-flex!important;align-items:center!important;justify-content:center!important;flex:0 0 auto!important;width:22px!important;height:22px!important;padding:0!important;border:0!important;border-radius:999px!important;background:rgba(255,255,255,.12)!important;color:#f8fafc!important;font:700 11px/1 sans-serif!important;cursor:pointer!important;pointer-events:auto!important;transition:background 120ms ease,transform 120ms ease!important}
:host .wa-agent-operation-pointer__pause:hover{background:rgba(255,255,255,.24)!important}
:host .wa-agent-operation-pointer__pause:active{transform:scale(.92)!important}
:host .wa-agent-operation-pointer__pause:focus-visible{outline:2px solid #fff!important;outline-offset:2px!important}
:host .wa-agent-operation-pointer__pause[hidden]{display:none!important}
:host .wa-agent-operation-pointer__close{position:relative!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;flex:0 0 auto!important;width:22px!important;height:22px!important;padding:0!important;border:0!important;border-radius:999px!important;background:transparent!important;color:#94a3b8!important;font:500 14px/1 sans-serif!important;cursor:pointer!important;pointer-events:auto!important;transition:background 120ms ease,color 120ms ease,transform 120ms ease!important}
:host .wa-agent-operation-pointer__close svg{width:11px!important;height:11px!important;display:block!important}
:host .wa-agent-operation-pointer__close:hover{background:rgba(255,255,255,.16)!important;color:#fff!important}
:host .wa-agent-operation-pointer__close:active{transform:scale(.92)!important}
:host .wa-agent-operation-pointer__close:focus-visible{outline:2px solid #fff!important;outline-offset:2px!important}
:host .wa-agent-operation-pointer__close[hidden]{display:none!important}
:host .wa-agent-operation-pointer__cursor.is-temporarily-hidden .wa-agent-operation-pointer__icon{visibility:hidden!important;opacity:0!important;transform:translate3d(0,4px,0) scale(.9);transition:opacity 140ms ease,transform 160ms cubic-bezier(.16,1,.3,1),visibility 0s linear 160ms!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__ring,
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__badge{visibility:hidden!important;opacity:0!important}
:host(.is-visible[data-temporary-close="1"]){opacity:1!important}
:host([data-temporary-close="1"]) .wa-agent-operation-pointer__status{padding-bottom:6px!important;animation:wa-agent-operation-pointer-undo-enter 180ms cubic-bezier(.16,1,.3,1) both!important}
:host .wa-agent-operation-pointer__undo{display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:5px!important;flex:0 0 auto!important;min-height:22px!important;padding:1px 9px!important;border:1px solid rgba(165,180,252,.32)!important;border-radius:999px!important;background:rgba(129,140,248,.18)!important;color:#e0e7ff!important;font:500 11px/18px sans-serif!important;cursor:pointer!important;pointer-events:auto!important;transition:background 120ms ease!important}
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
@media(hover:none),(pointer:coarse){:host .wa-agent-operation-pointer__close{width:26px!important;height:26px!important}:host .wa-agent-operation-pointer__undo{min-height:28px!important}}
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
:host(.is-clicking) .wa-agent-operation-pointer__ring::before{animation:wa-agent-operation-pointer-ripple var(--wa-pointer-ripple-duration,520ms) cubic-bezier(.16,1,.3,1) forwards!important}
:host(.is-clicking) .wa-agent-operation-pointer__ring::after{animation:wa-agent-operation-pointer-ripple var(--wa-pointer-ripple-duration,520ms) 110ms cubic-bezier(.16,1,.3,1) forwards!important}
@keyframes wa-agent-operation-pointer-ambient-breathe{0%{opacity:.52}100%{opacity:1}}
@keyframes wa-agent-operation-pointer-scan{0%{opacity:0;transform:translate3d(0,-110px,0)}12%{opacity:1}85%{opacity:.95}100%{opacity:0;transform:translate3d(0,100vh,0)}}
@keyframes wa-agent-operation-pointer-press{0%{transform:translate3d(0,0,0) scale(1)}35%{transform:translate3d(0,1.5px,0) scale(.84) rotate(-6deg)}100%{transform:translate3d(0,0,0) scale(1)}}
@keyframes wa-agent-operation-pointer-scroll-bob{from{transform:translateY(-2px)}to{transform:translateY(2.5px)}}
@keyframes wa-agent-operation-pointer-scroll-bob-up{from{transform:translateY(2.5px)}to{transform:translateY(-2px)}}
@keyframes wa-agent-operation-pointer-ripple{0%{opacity:.92;transform:scale(.18)}100%{opacity:0;transform:scale(1.95)}}
@keyframes wa-agent-operation-pointer-flow{from{transform:translate3d(-2%,0,0) scale(.98)}to{transform:translate3d(2%,1%,0) scale(1.04)}}
@keyframes wa-agent-operation-pointer-breathe{from{opacity:.55}to{opacity:1}}
@keyframes wa-agent-operation-pointer-trail-fade{0%{opacity:.85}75%{opacity:.38}100%{opacity:0}}
@keyframes wa-agent-operation-pointer-dot-fade{0%{opacity:.95;transform:scale(1)}100%{opacity:0;transform:scale(.6)}}
@keyframes wa-agent-operation-pointer-badge-in{from{opacity:0;transform:translate3d(0,3px,0) scale(.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
/* Higher specificity keeps reduced motion above every operation-phase animation. */
:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]),:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *,:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *::before,:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"]) *::after{animation:none!important;transition:none!important}
:host([data-duoflow-pointer-root][data-duoflow-pointer-root][data-reduced-motion="true"].is-clicking) .wa-agent-operation-pointer__ring::before{opacity:.45!important;transform:scale(.7)!important}
@media (prefers-reduced-motion:reduce){:host([data-duoflow-pointer-root][data-duoflow-pointer-root]),:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *,:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *::before,:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) *::after{animation:none!important;transition:none!important}:host([data-duoflow-pointer-root][data-duoflow-pointer-root]) .wa-agent-operation-pointer__highlight-rect{transform:none!important}:host([data-duoflow-pointer-root][data-duoflow-pointer-root].is-clicking) .wa-agent-operation-pointer__ring::before{opacity:.45!important;transform:scale(.7)!important}}
@media (forced-colors:active){:host .wa-agent-operation-pointer__glyph{fill:Canvas!important;stroke:CanvasText!important}:host .wa-agent-operation-pointer__ambient,:host .wa-agent-operation-pointer__scan,:host .wa-agent-operation-pointer__highlight-rect::before,:host .wa-agent-operation-pointer__highlight-rect::after{display:none!important}:host .wa-agent-operation-pointer__highlight-rect{border-color:Highlight!important}}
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
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("wa-agent-operation-pointer__icon");
  svg.setAttribute("viewBox", "0 0 44 50");
  svg.setAttribute("aria-hidden", "true");
  const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
  for (const [id, colors] of [
    ["wa-agent-pointer-gradient", ["#38bdf8", "#6366f1", "#8b5cf6"]],
    ["wa-agent-pointer-fill", ["#ffffff", "#f5f7ff"]],
  ] as const) {
    const gradient = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
    gradient.id = id;
    gradient.setAttribute("x2", "1");
    gradient.setAttribute("y2", "1");
    colors.forEach((color, index) => {
      const stop = document.createElementNS("http://www.w3.org/2000/svg", "stop");
      stop.setAttribute("offset", `${(index / (colors.length - 1)) * 100}%`);
      stop.setAttribute("stop-color", color);
      gradient.append(stop);
    });
    defs.append(gradient);
  }
  svg.append(defs);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.classList.add("wa-agent-operation-pointer__glyph");
  path.setAttribute(
    "d",
    "M6.5 4.2 C5.6 3.5 4.5 4.1 4.5 5.3 L4.5 34.8 C4.5 36.1 6.0 36.8 7.0 35.9 L14.4 29.2 L20.9 42.4 C21.4 43.4 22.6 43.8 23.6 43.3 L28.2 40.9 C29.2 40.4 29.6 39.2 29.1 38.2 L22.6 25.2 L35.2 24.4 C36.5 24.3 37.1 22.7 36.1 21.8 Z",
  );
  path.setAttribute("fill", "#ffffff");
  path.setAttribute("stroke", "url(#wa-agent-pointer-gradient)");
  path.setAttribute("stroke-width", "3.2");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("stroke-linecap", "round");
  svg.append(path);
  const ring = document.createElement("span");
  ring.className = "wa-agent-operation-pointer__ring";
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
  const pauseButton = document.createElement("button");
  pauseButton.type = "button";
  pauseButton.className = "wa-agent-operation-pointer__pause";
  pauseButton.textContent = "Ⅱ";
  pauseButton.setAttribute("aria-label", "暂停 Agent 并由我接管");
  pauseButton.title = "暂停 Agent 并由我接管";
  pauseButton.hidden = true;
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "wa-agent-operation-pointer__close";
  closeButton.textContent = "×";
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
  status.append(agent, statusText, pauseButton, closeButton, countdown, undoButton, closeProgress);
  cursor.append(svg);
  const highlight = document.createElement("div");
  highlight.className = "wa-agent-operation-pointer__highlight";
  highlight.dataset.duoflowOwned = "duoflow";
  highlight.dataset.duoflowSurface = "operation-pointer";
  highlight.style.pointerEvents = "none";
  shadow.append(ambient, scan, trail, highlight, ring, cursor, badge, status);
  (document.documentElement ?? document.body)?.append(root);
  return {
    root,
    scan,
    trail,
    cursor,
    ring,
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
  let pace: "normal" | "demo" = options.pace === "demo" ? "demo" : "normal";
  const paceFactor = () => (pace === "demo" ? 1.8 : 1);
  const {
    root,
    scan,
    trail,
    cursor,
    ring,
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
  const layoutStatus = () => {
    if (disposed) return;
    const width = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1024);
    const height = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 768);
    const padding = 8;
    status.style.setProperty(
      "max-width",
      `${Math.max(1, Math.min(304, width - 2 * padding))}px`,
      "important",
    );
    const rect = status.getBoundingClientRect();
    const statusWidth = rect.width || 260;
    const statusHeight = rect.height || 44;
    if (relocating && position.x + POINTER_STATUS_GAP_X + statusWidth > width - padding) {
      const shiftedX = Math.max(padding, width - padding - statusWidth - POINTER_STATUS_GAP_X);
      if (shiftedX < position.x) {
        position = { x: shiftedX, y: position.y };
        placeCursor(position.x, position.y);
      }
    }
    const preferredX =
      position.x + POINTER_STATUS_GAP_X + statusWidth <= width - padding
        ? position.x + POINTER_STATUS_GAP_X
        : position.x - statusWidth - 14;
    const preferredY =
      position.y + POINTER_STATUS_GAP_Y + statusHeight <= height - padding
        ? position.y + POINTER_STATUS_GAP_Y
        : position.y - statusHeight - 14;
    let left = Math.max(padding, Math.min(width - statusWidth - padding, preferredX));
    let top = Math.max(padding, Math.min(height - statusHeight - padding, preferredY));
    // The top-left of the viewport belongs to the page: its heading and the prose right under
    // it. Nudging the pill down a few pixels just lands it on the first paragraph, and a stale
    // stored position (the legacy (24, 24) default) always aims there. When the pointer has no
    // element to follow — idle, or a restored stored position — the whole pointer relocates to
    // the FAB corner. While following a real element the pill may step aside, but the pointer
    // stays on its target.
    const region = proseRegion(document, window);
    // An open panel owns its rectangle. With no element to follow, the pointer steps out of the
    // panel's way entirely (it would otherwise be painted under it and look stuck). The panel can
    // open *after* the pointer parked, so this is re-evaluated on every layout pass, not just on
    // moveTo.
    const panelRect = openPanelRect(document);
    if (panelRect && relocating) {
      const overlapsPanel =
        position.x > panelRect.left - POINTER_STATUS_GAP_X - 40 &&
        position.y > panelRect.top - POINTER_STATUS_GAP_Y - 60;
      if (overlapsPanel) {
        // Park in the page gutter left of the panel, low enough to clear the panel's bottom edge.
        // The cursor graphic extends ~44x50 from its hotspot, so keep a full cursor-width clear.
        const target = clampPosition(
          Math.max(padding, panelRect.left - 64),
          Math.max(padding, panelRect.bottom - 30),
          window,
        );
        if (target.x !== position.x || target.y !== position.y) {
          position = target;
          placeCursor(target.x, target.y);
        }
      }
    }
    const inTopLeftProse = left < region.leftLimit && top < region.topLimit;
    const underPanel =
      panelRect !== undefined &&
      position.x > panelRect.left - POINTER_STATUS_GAP_X &&
      position.y > panelRect.top - POINTER_STATUS_GAP_Y;
    if (inTopLeftProse || (underPanel && relocating)) {
      if (relocating) {
        // Park on whichever side of the panel has room, preferring the pointer's current side.
        // The cursor moves with the pill. Leaving it at the stored point puts the arrow in the
        // page heading while the status sits at the bottom.
        const parked = panelRect
          ? {
              x: Math.max(padding, panelRect.left - POINTER_STATUS_GAP_X - statusWidth - padding),
              y: Math.max(padding, panelRect.bottom - statusHeight - POINTER_STATUS_GAP_Y),
            }
          : defaultPosition(window);
        if (parked.x !== position.x || parked.y !== position.y) {
          position = parked;
          placeCursor(parked.x, parked.y);
        }
        const parkedX =
          parked.x + POINTER_STATUS_GAP_X + statusWidth <= width - padding
            ? parked.x + POINTER_STATUS_GAP_X
            : parked.x - statusWidth - 16;
        const parkedY =
          parked.y + POINTER_STATUS_GAP_Y + statusHeight <= height - padding
            ? parked.y + POINTER_STATUS_GAP_Y
            : parked.y - statusHeight - 16;
        left = Math.max(padding, Math.min(width - statusWidth - padding, parkedX));
        top = Math.max(padding, Math.min(height - statusHeight - padding, parkedY));
      }
      // Slide the pill below the heading if it still intersects (narrow viewports, or a
      // followed element that happens to be the heading itself).
      if (
        region.headingRect &&
        intersects(left, top, statusWidth, statusHeight, region.headingRect)
      ) {
        const below = region.headingRect.bottom + padding;
        if (below + statusHeight <= height - padding && below > top) top = below;
      }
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
    const overlapsAny = (x: number, y: number) =>
      protectedRects.some((rect) => intersects(x, y, statusWidth, statusHeight, rect));
    if (overlapsAny(left, top)) {
      const clampX = (x: number) => Math.max(padding, Math.min(width - statusWidth - padding, x));
      const clampY = (y: number) => Math.max(padding, Math.min(height - statusHeight - padding, y));
      // Evaluate in strict side preference order (left → right → above → below → viewport top),
      // picking the first slot that clears *every* protected surface (including `.mini-queued`).
      const overlapping = protectedRects.filter((rect) =>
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
  };
  window.addEventListener("resize", layoutStatus);
  window.visualViewport?.addEventListener("resize", layoutStatus);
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
    if (disposed || !enabled || temporaryClosed || !effect) return;
    if (effect === "click" || effect === "hover" || effect === "scan") {
      clearBadge();
      return;
    }
    badge.replaceChildren();
    let kind: string = effect;
    if (effect === "right-click") {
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
      const text = document.createElement("span");
      text.textContent = detail || "2× 双击";
      badge.append(text);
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
      const text = document.createElement("span");
      text.textContent = detail ? `JS · ${detail}` : "JS";
      badge.append(text);
    }
    badge.dataset.kind = kind;
    const { width, height } = viewportSize(window);
    const left = Math.max(8, Math.min(width - 130, x + 22));
    const top = Math.max(8, Math.min(height - 34, y - 16));
    badge.style.setProperty("left", `${Math.round(left)}px`, "important");
    badge.style.setProperty("top", `${Math.round(top)}px`, "important");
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
    cursor.style.setProperty("--wa-pointer-move-duration", `${Math.round(baseMs * paceFactor())}ms`);
    cursor.style.transform = `translate3d(${Math.round((x - POINTER_HOTSPOT_X) * 100) / 100}px, ${Math.round((y - POINTER_HOTSPOT_Y) * 100) / 100}px, 0)`;
    ring.style.setProperty("left", `${x - 27}px`, "important");
    ring.style.setProperty("top", `${y - 27}px`, "important");
    lastPlacedPoint = { x, y };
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
   * pointed at on the page. CSS hides the big arrow and edge glow in passive mode, keeping the
   * compact status pill. Callers that leave interactive mode clear the highlight themselves.
   */
  let pointerMode: "passive" | "interactive" = "passive";
  root.dataset.mode = pointerMode;
  const setPointerMode = (mode: "passive" | "interactive") => {
    if (pointerMode === mode) return;
    pointerMode = mode;
    root.dataset.mode = mode;
    // Leaving interactive means no live target remains; drop the stale highlight with it.
    if (mode === "passive") {
      if (highlightTimer !== undefined) clearTimeout(highlightTimer);
      if (highlightRemoveTimer !== undefined) clearTimeout(highlightRemoveTimer);
      highlightTimer = undefined;
      highlightRemoveTimer = undefined;
      highlight.classList.remove("is-active", "is-fading");
      highlight.replaceChildren();
    }
    layoutStatus();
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
    clearTimer(doubleClickTimer);
    clearTimer(scanTimer);
    clearBadge();
    clearTrail();
    clearActionStatus();
    removeHighlight(true);
    hideTimer = undefined;
    pulseTimer = undefined;
    doubleClickTimer = undefined;
    scanTimer = undefined;
    root.classList.remove("is-visible", "is-clicking", "is-scanning");
    delete root.dataset.effect;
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
      clamped.x > panelRect.left - POINTER_STATUS_GAP_X &&
      clamped.y > panelRect.top - POINTER_STATUS_GAP_Y;
    if (
      relocating &&
      (landsOnProse(clamped.x, clamped.y, proseRegion(document, window)) || landsUnderPanel)
    ) {
      // With a panel open, park just left of it and above its bottom edge; otherwise the FAB corner.
      const target = panelRect
        ? {
            x: Math.max(8, panelRect.left - 40),
            y: Math.max(8, panelRect.bottom - 60),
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
      activity = { ...value };
      clearActionStatus();
      if (disposed || temporaryClosed) return;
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
      if (moveOptions?.effect) root.dataset.effect = moveOptions.effect;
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
          `${Math.round(520 * paceFactor())}ms`,
        );
        root.classList.remove("is-clicking");
        void ring.getBoundingClientRect();
        root.classList.add("is-clicking");
      };
      clearTimer(doubleClickTimer);
      doubleClickTimer = undefined;
      fireRing();
      if (effect === "double-click" && !reducedMotion) {
        doubleClickTimer = setTimeout(() => {
          doubleClickTimer = undefined;
          fireRing();
        }, Math.round(180 * paceFactor()));
      }
      clearTimer(pulseTimer);
      pulseTimer = setTimeout(
        () => root.classList.remove("is-clicking"),
        reducedMotion
          ? 140
          : Math.round((effect === "double-click" ? 820 : 620) * paceFactor()),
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
      window.removeEventListener("resize", layoutStatus);
      window.visualViewport?.removeEventListener("resize", layoutStatus);
      for (const observer of panelObservers) observer.disconnect();
      for (const remove of panelListeners) remove();
      panelObservers.length = 0;
      panelListeners.length = 0;
      clearTimer(hideTimer);
      clearTimer(pulseTimer);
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
