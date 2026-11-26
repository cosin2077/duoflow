import { PRODUCT_NAME } from "@duoflow/brand";
import { Settings2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { clampLauncher, type LauncherPosition, snapLauncher } from "../chat/panel-geometry";
import type { PageAgentLauncherState } from "./page-agent-launcher";
import styles from "./page-agent-launcher.css?inline";

function viewport() {
  const clientW = document.documentElement?.clientWidth || 0;
  const clientH = document.documentElement?.clientHeight || 0;
  const innerW = window.innerWidth || 0;
  const innerH = window.innerHeight || 0;
  return {
    width: clientW > 0 && innerW > 0 ? Math.min(clientW, innerW) : clientW || innerW,
    height: clientH > 0 && innerH > 0 ? Math.min(clientH, innerH) : clientH || innerH,
  };
}

function clampLauncherToSafeHeading(
  pos: LauncherPosition,
  vp: { width: number; height: number },
): LauncherPosition {
  const base = clampLauncher(pos, vp);
  if (vp.width <= 640) {
    const minTop = 88;
    const maxTop = Math.max(minTop, vp.height - 64 - 20);
    const minLeft = 20;
    const maxLeft = Math.max(minLeft, vp.width - 64 - 20);
    return {
      x: Math.min(Math.max(minLeft, base.x), maxLeft),
      y: Math.min(Math.max(minTop, base.y), maxTop),
    };
  }
  return base;
}

export function PageAgentFab({
  position,
  status,
  expanded,
  hiddenTab,
  holdReady,
  onToggle,
  onTools,
  onPositionChange,
}: {
  position: LauncherPosition;
  status: PageAgentLauncherState;
  expanded: boolean;
  hiddenTab: boolean;
  holdReady: boolean;
  onToggle(): void;
  onTools(): void;
  onPositionChange(position: LauncherPosition): void;
}) {
  const { t, locale } = useI18n();
  const gradient = useId();
  const button = useRef<HTMLButtonElement>(null);
  const positionRef = useRef(position);
  positionRef.current = position;
  const [preview, setPreview] = useState<LauncherPosition>();
  const [snapping, setSnapping] = useState(false);
  const snapTimer = useRef<number | undefined>(undefined);
  const drag = useRef<
    | {
        id: number;
        x: number;
        y: number;
        origin: LauncherPosition;
        next: LauncherPosition;
        moved: boolean;
      }
    | undefined
  >(undefined);
  const suppressClickUntil = useRef(0);
  const current = preview ?? position;
  const left = current.x + 32 < window.innerWidth / 2;

  useEffect(() => {
    const finish = (event?: PointerEvent, cancelled = false) => {
      const active = drag.current;
      if (!active || (event && event.pointerId !== active.id)) return;
      drag.current = undefined;
      setPreview(undefined);
      if (cancelled || active.moved) suppressClickUntil.current = Date.now() + 500;
      if (!cancelled && active.moved) {
        const snapped = snapLauncher(active.next, viewport());
        if (snapTimer.current !== undefined) window.clearTimeout(snapTimer.current);
        setSnapping(true);
        snapTimer.current = window.setTimeout(() => {
          snapTimer.current = undefined;
          setSnapping(false);
        }, 300);
        onPositionChange(clampLauncherToSafeHeading(snapped, viewport()));
      }
      try {
        button.current?.releasePointerCapture?.(active.id);
      } catch {
        /* Already released. */
      }
    };
    const move = (event: PointerEvent) => {
      const active = drag.current;
      if (!active || event.pointerId !== active.id) return;
      const dx = event.clientX - active.x;
      const dy = event.clientY - active.y;
      if (!active.moved && Math.hypot(dx, dy) < 4) return;
      active.moved = true;
      if (snapTimer.current !== undefined) {
        window.clearTimeout(snapTimer.current);
        snapTimer.current = undefined;
      }
      setSnapping(false);
      active.next = clampLauncherToSafeHeading(
        { x: active.origin.x + dx, y: active.origin.y + dy },
        viewport(),
      );
      setPreview(active.next);
    };
    const end = (event: PointerEvent) => finish(event);
    const cancel = (event: PointerEvent) => finish(event, true);
    const blur = () => finish(undefined, true);
    const visibility = () => {
      if (document.hidden) blur();
    };
    const target = button.current;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blur);
    target?.addEventListener("lostpointercapture", cancel);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blur);
      target?.removeEventListener("lostpointercapture", cancel);
      document.removeEventListener("visibilitychange", visibility);
      const active = drag.current;
      drag.current = undefined;
      if (active) {
        try {
          target?.releasePointerCapture?.(active.id);
        } catch {
          /* Already released. */
        }
      }
    };
  }, [onPositionChange]);

  useEffect(
    () => () => {
      if (snapTimer.current !== undefined) window.clearTimeout(snapTimer.current);
    },
    [],
  );

  const isMobile = typeof window !== "undefined" && window.innerWidth <= 640;

  const displayY = isMobile
    ? Math.min(Math.max(88, current.y), Math.max(88, window.innerHeight - 64 - 20))
    : current.y;

  const displayX = isMobile
    ? Math.min(Math.max(20, current.x), Math.max(20, window.innerWidth - 64 - 20))
    : current.x;

  const nearTop = displayY < 88;
  const pillWidth = left
    ? window.innerWidth - displayX - (nearTop ? 8 : 76)
    : displayX + (nearTop ? 56 : -12);

  const fabStyle: React.CSSProperties = isMobile
    ? {
        left: `clamp(max(20px, env(safe-area-inset-left, 0px)), ${displayX}px, calc(100vw - 64px - max(20px, env(safe-area-inset-right, 0px))))`,
        top: `clamp(88px, ${displayY}px, calc(100dvh - 64px - max(20px, env(safe-area-inset-bottom, 0px))))`,
      }
    : {
        left: current.x,
        top: current.y,
      };

  return (
    <div
      className="wa-fab-anchor"
      style={fabStyle}
      data-state={status.state}
      data-phase={status.phase}
      data-outcome={status.outcome ?? ""}
      data-tools=""
      data-side={left ? "left" : "right"}
      data-near-top={nearTop ? "" : undefined}
      data-expanded={expanded ? "" : undefined}
      data-dragging={preview ? "" : undefined}
      data-snapping={!preview && snapping ? "" : undefined}
      data-explain-ready={holdReady ? "" : undefined}
      data-hidden-tab={hiddenTab ? "" : undefined}
    >
      <style>{styles}</style>
      <div
        className="af-pill"
        hidden={expanded || !status.label}
        role="status"
        aria-live="polite"
        style={{ maxWidth: Math.max(0, Math.min(260, pillWidth)) }}
      >
        <span className="af-dot" />
        <span className="af-text">{status.label}</span>
      </div>
      <button
        ref={button}
        className="wa-fab af-btn"
        type="button"
        data-phase={status.phase}
        data-outcome={status.outcome ?? ""}
        aria-busy={status.busy}
        data-busy-cancellable
        aria-expanded={expanded}
        aria-label={
          expanded
            ? t("fab.hideProduct", { product: PRODUCT_NAME })
            : t("fab.openProduct", {
                product: PRODUCT_NAME,
                suffix: status.label
                  ? locale === "zh-CN"
                    ? `，${status.label}`
                    : `, ${status.label}`
                  : "",
              })
        }
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          const origin = positionRef.current;
          drag.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            origin,
            next: origin,
            moved: false,
          };
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch {
            drag.current = undefined;
            suppressClickUntil.current = Date.now() + 500;
          }
        }}
        onClick={() => {
          if (Date.now() >= suppressClickUntil.current) onToggle();
        }}
      >
        <span className="af-halo" aria-hidden="true" />
        <svg className="af-tile" viewBox="0 0 64 64" aria-hidden="true">
          <defs>
            <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#3B82F6" />
              <stop offset="1" stopColor="#1D4ED8" />
            </linearGradient>
          </defs>
          <rect width="64" height="64" rx="18" fill={`url(#${gradient})`} />
          <g
            className="af-corners"
            fill="none"
            stroke="#fff"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path className="af-c af-c1" d="M17 25v-8h8" />
            <path className="af-c af-c2" d="M39 17h8v8" />
            <path className="af-c af-c3" d="M47 39v8h-8" />
            <path className="af-c af-c4" d="M25 47h-8v-8" />
          </g>
          <circle className="af-core" cx="32" cy="32" r="6" fill="#FDE047" />
          <g className="af-glyph af-g-typing" fill="#FDE047">
            <circle className="af-tdot" cx="25.5" cy="32" r="2.6" />
            <circle className="af-tdot" cx="32" cy="32" r="2.6" />
            <circle className="af-tdot" cx="38.5" cy="32" r="2.6" />
          </g>
          <path
            className="af-glyph af-g-done"
            d="M25 32.5l5 5 9.5-10"
            fill="none"
            stroke="#4ADE80"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <g className="af-glyph af-g-paused" fill="#FDE047">
            <rect x="27" y="26" width="3.6" height="12" rx="1.6" />
            <rect x="33.4" y="26" width="3.6" height="12" rx="1.6" />
          </g>
        </svg>
        <span className="af-tip">{t("fab.tip", { product: PRODUCT_NAME })}</span>
      </button>
      <button
        className="af-tools"
        type="button"
        aria-label={t("fab.customToolsLabel")}
        data-tip={t("fab.customToolsTip")}
        onClick={onTools}
      >
        <Settings2 className="af-badge" aria-hidden="true" />
      </button>
      {status.approvals > 0 ? (
        <span
          className="af-approval"
          role="status"
          title={t("fab.approvalsTitle", { count: status.approvals })}
          aria-label={t("fab.approvalsAria", { count: status.approvals })}
        >
          {status.approvals > 9 ? "9+" : status.approvals}
        </span>
      ) : null}
      {holdReady ? (
        <span className="af-alt" aria-hidden="true">
          Alt
        </span>
      ) : null}
    </div>
  );
}
