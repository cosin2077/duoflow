import type { SelectionToolbarOffset } from "@duoflow/contracts";
import {
  Globe,
  Highlighter,
  MessageCircle,
  MessageSquare,
  Move,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { stickyTopHeaderClearance } from "./research-card";
import {
  clampSelectionBarRect,
  computeSelectionToolbarOffset,
  fitSelectionBar,
  SELECTION_BAR_SELECTION_GAP,
} from "./selection-bar-placement";
import { isLikelySameLanguageSelection } from "./selection-language";

type SelectionBarPosition = {
  x: number;
  y: number;
  placement: "top" | "bottom";
  alignment?: "left";
};

export interface SelectionToolbarProps {
  text: string;
  position: SelectionBarPosition;
  /** 选区 Range。未提供时读取文档当前选区（工具条自身 preventDefault，选区仍在）。 */
  range?: Range;
  offset?: SelectionToolbarOffset | null;
  speakEnabled?: boolean;
  onHighlight(): void;
  onAnnotate(): void;
  onTranslate(): void;
  onAsk(): void;
  onSpeak(): void;
  onDismiss?(): void;
  onRequestDisable?(): void;
  onOffsetChange?(offset: SelectionToolbarOffset | null): void;
  suspended?: boolean;
}

/** 选区的第一块可见矩形（视口坐标）；跨行选区取首行，工具条贴首行不会跑出屏幕。 */
function visibleRangeRect(
  range: Range | undefined,
): { left: number; top: number; bottom: number; width: number; lineHeight?: number } | undefined {
  if (typeof range?.getClientRects !== "function") return undefined;
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return undefined;
  const element =
    range.commonAncestorContainer.nodeType === 1
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement;
  const ownerDocument =
    range.startContainer.ownerDocument ??
    (range.startContainer.nodeType === 9 ? (range.startContainer as Document) : undefined);
  const computedLineHeight =
    element && ownerDocument?.defaultView
      ? Number.parseFloat(ownerDocument.defaultView.getComputedStyle(element).lineHeight)
      : Number.NaN;
  const fontSize =
    element && ownerDocument?.defaultView
      ? Number.parseFloat(ownerDocument.defaultView.getComputedStyle(element).fontSize)
      : Number.NaN;
  const lineHeight = Number.isFinite(computedLineHeight)
    ? computedLineHeight
    : Number.isFinite(fontSize)
      ? fontSize * 1.2
      : undefined;
  const wholeRange = range.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    bottom: Math.max(rect.bottom, wholeRange.bottom),
    width: rect.width,
    ...(lineHeight === undefined ? {} : { lineHeight }),
  };
}

/** 文档当前选区；没有选区时返回 undefined（`getRangeAt(0)` 会抛 IndexSizeError）。 */
function currentDocumentRange(doc: Document | undefined): Range | undefined {
  const selection = doc?.getSelection?.();
  return selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
}

const DRAG_START_THRESHOLD_PX = 3;

function isActiveVisibleModal(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (
    element.hidden ||
    element.getAttribute("aria-hidden") === "true" ||
    element.hasAttribute("inert")
  ) {
    return false;
  }
  if (element.tagName === "DIALOG" && !element.hasAttribute("open")) {
    return false;
  }
  if (element.closest("[hidden], [aria-hidden='true'], [inert]")) {
    return false;
  }
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  if (win) {
    const style = win.getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }
    if (Number.parseFloat(style.opacity) === 0 && style.pointerEvents === "none") {
      return false;
    }
    const hasRealLayout =
      doc.documentElement.getBoundingClientRect().width > 0 ||
      (doc.body?.getBoundingClientRect().width ?? 0) > 0;
    if (hasRealLayout) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
    }
  }
  return true;
}

export function SelectionBar({
  ariaLabel,
  range,
  position,
  offset,
  children,
  id,
  className = "",
  focusPrimary = false,
  suspended = false,
  onDismiss,
  onOffsetChange,
}: {
  ariaLabel: string;
  position?: SelectionBarPosition;
  offset?: SelectionToolbarOffset | null | undefined;
  id?: string;
  range?: Range | undefined;
  children: ReactNode;
  className?: string;
  focusPrimary?: boolean;
  suspended?: boolean;
  onDismiss?: (() => void) | undefined;
  onOffsetChange?: ((offset: SelectionToolbarOffset | null) => void) | undefined;
}) {
  const { t } = useI18n();
  const barRef = useRef<HTMLDivElement>(null);
  const [barSize, setBarSize] = useState<{ width: number; height: number }>();
  const [dragPosition, setDragPosition] = useState<{ x: number; y: number }>();
  const [, setViewportTick] = useState(0);
  const dragCleanupRef = useRef<(() => void) | undefined>(undefined);
  const onOffsetChangeRef = useRef(onOffsetChange);
  onOffsetChangeRef.current = onOffsetChange;

  // Popover 的 top layer 不受 shadow host 的层叠上下文约束（WA-054），
  // 但它也随之脱离普通文档流的可见性；显示与隐藏都要显式驱动。
  // 当存在上层模态弹窗（suspended=true）时主动退出 top layer，避免浮在遮罩层之上。
  useLayoutEffect(() => {
    const element = barRef.current;
    if (!element) return;
    if (suspended) {
      if (typeof element.hidePopover === "function" && element.matches(":popover-open")) {
        try {
          element.hidePopover();
        } catch {
          // 忽略已卸载元素。
        }
      }
      return;
    }
    const show = () => {
      if (typeof element.showPopover !== "function" || element.matches(":popover-open")) return;
      try {
        element.showPopover();
      } catch {
        // 老的宿主实现没有 popover 支持时退回普通定位。
      }
    };
    show();
    return () => {
      if (typeof element.hidePopover === "function" && element.matches(":popover-open")) {
        try {
          element.hidePopover();
        } catch {
          // 元素已随宿主移除。
        }
      }
    };
  }, [suspended]);

  useLayoutEffect(() => {
    if (focusPrimary && !suspended) {
      const firstAction =
        barRef.current?.querySelector<HTMLButtonElement>("button:not(.wa-sel-bar-drag)") ??
        barRef.current?.querySelector<HTMLButtonElement>("button");
      firstAction?.focus({ preventScroll: true });
    }
  }, [focusPrimary, suspended]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const element = barRef.current;
    if (!element || !position) return;
    const doc = element.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    let rafId: number | undefined;
    const schedule = () => {
      if (rafId !== undefined) return;
      rafId = win.requestAnimationFrame(() => {
        rafId = undefined;
        setViewportTick((tick) => tick + 1);
      });
    };
    doc.addEventListener("scroll", schedule, { capture: true, passive: true });
    win.addEventListener("resize", schedule, { passive: true });
    win.visualViewport?.addEventListener("scroll", schedule, { passive: true });
    win.visualViewport?.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (rafId !== undefined) win.cancelAnimationFrame(rafId);
      doc.removeEventListener("scroll", schedule, true);
      win.removeEventListener("resize", schedule);
      win.visualViewport?.removeEventListener("scroll", schedule);
      win.visualViewport?.removeEventListener("resize", schedule);
    };
  }, [position]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || !onDismiss || suspended) return;
    const doc = bar.ownerDocument;
    const rootNode = bar.getRootNode();
    const hasOpenModal = () => {
      if (rootNode instanceof ShadowRoot) {
        const shadowModals = rootNode.querySelectorAll('[aria-modal="true"]');
        for (const modal of shadowModals) {
          if (isActiveVisibleModal(modal)) return true;
        }
      }
      const docModals = doc.querySelectorAll('[aria-modal="true"]');
      for (const modal of docModals) {
        if (isActiveVisibleModal(modal)) return true;
      }
      return false;
    };
    let enteredFromPage = false;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (hasOpenModal()) return;
      const fromBar = event.composedPath().includes(bar);
      const fromPage = doc.activeElement === doc.body || doc.activeElement === doc.documentElement;
      if (event.key === "Escape" && (fromBar || fromPage)) {
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
        return;
      }
      if (event.key === "Tab" && !event.shiftKey && fromPage && !enteredFromPage) {
        const first =
          bar.querySelector<HTMLButtonElement>("button:not(.wa-sel-bar-drag)") ??
          bar.querySelector<HTMLButtonElement>("button");
        if (!first) return;
        event.preventDefault();
        enteredFromPage = true;
        first.focus({ preventScroll: true });
      }
    };
    doc.addEventListener("keydown", onKeyDown);
    return () => doc.removeEventListener("keydown", onKeyDown);
  }, [onDismiss, suspended]);

  // 先量一次真实尺寸，翻转判断和底边间距才准确；文案或按钮变化引起的宽高变化由 ResizeObserver 兜住。
  useLayoutEffect(() => {
    const element = barRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      setBarSize((active) =>
        active?.width === rect.width && active.height === rect.height
          ? active
          : { width: rect.width, height: rect.height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const view = barRef.current?.ownerDocument.defaultView;
  const effectiveRange = position ? (range ?? currentDocumentRange(view?.document)) : undefined;
  const selectionRect = visibleRangeRect(effectiveRange);
  const fitted =
    position && selectionRect && barSize && view
      ? fitSelectionBar(
          position,
          selectionRect,
          {
            width: view.innerWidth,
            height: view.innerHeight,
            topInset: stickyTopHeaderClearance(view.document),
          },
          barSize,
          offset,
        )
      : undefined;
  const placement = dragPosition
    ? "bottom"
    : (fitted?.placement ?? position?.placement ?? "bottom");
  // fitSelectionBar returns the bottom edge for `top`; left alignment disables the CSS
  // translateY(-100%), so convert that edge to the top coordinate expected by this component.
  const fittedTop =
    fitted?.placement === "top" && position?.alignment === "left"
      ? fitted.y - (barSize?.height ?? 0)
      : fitted?.y;
  const resolvedLeft = dragPosition?.x ?? fitted?.x ?? position?.x;
  const resolvedTop = dragPosition?.y ?? fittedTop ?? position?.y;
  const reset = position?.alignment === "left" || dragPosition ? { transform: "none" } : undefined;
  const dragging = dragPosition !== undefined;

  const startDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !onOffsetChangeRef.current) return;
    const bar = barRef.current;
    const win = bar?.ownerDocument.defaultView;
    if (!bar || !win) return;
    event.preventDefault();
    event.stopPropagation();

    dragCleanupRef.current?.();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const rect = bar.getBoundingClientRect();
    const originLeft = rect.width > 0 || rect.left !== 0 ? rect.left : (resolvedLeft ?? 0);
    const originTop = rect.height > 0 || rect.top !== 0 ? rect.top : (resolvedTop ?? 0);
    const width = rect.width || barSize?.width || 0;
    const height = rect.height || barSize?.height || 0;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    let moved = false;
    let lastPosition: { x: number; y: number } | undefined;

    try {
      handle.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic events or unsupported environments may reject pointer capture.
    }

    const cleanup = () => {
      win.removeEventListener("pointermove", onPointerMove);
      win.removeEventListener("pointerup", onPointerUp);
      win.removeEventListener("pointercancel", onPointerCancel);
      try {
        if (handle.hasPointerCapture?.(pointerId)) {
          handle.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors when the handle unmounted mid-drag.
      }
      dragCleanupRef.current = undefined;
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const deltaX = moveEvent.clientX - startClientX;
      const deltaY = moveEvent.clientY - startClientY;
      if (!moved && Math.hypot(deltaX, deltaY) < DRAG_START_THRESHOLD_PX) return;
      moved = true;
      const clamped = clampSelectionBarRect(
        originLeft + deltaX,
        originTop + deltaY,
        {
          width: win.innerWidth,
          height: win.innerHeight,
          topInset: stickyTopHeaderClearance(win.document),
        },
        { width, height },
      );
      lastPosition = clamped;
      setDragPosition(clamped);
    };

    const finishDrag = (commit: boolean) => {
      cleanup();
      setDragPosition(undefined);
      if (!commit || !moved || !lastPosition) return;
      const liveRange = range ?? currentDocumentRange(win.document);
      const liveSelectionRect =
        visibleRangeRect(liveRange) ??
        (position
          ? {
              left: position.x,
              top:
                position.placement === "top"
                  ? position.y + SELECTION_BAR_SELECTION_GAP
                  : Math.max(0, position.y - SELECTION_BAR_SELECTION_GAP - 20),
              bottom:
                position.placement === "top"
                  ? position.y + SELECTION_BAR_SELECTION_GAP + 20
                  : position.y - SELECTION_BAR_SELECTION_GAP,
              width: 0,
            }
          : undefined);
      if (!liveSelectionRect) return;
      const nextOffset = computeSelectionToolbarOffset(lastPosition, liveSelectionRect, {
        width,
        height,
      });
      onOffsetChangeRef.current?.(nextOffset);
    };

    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      finishDrag(true);
    };

    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      finishDrag(false);
    };

    dragCleanupRef.current = cleanup;
    win.addEventListener("pointermove", onPointerMove);
    win.addEventListener("pointerup", onPointerUp);
    win.addEventListener("pointercancel", onPointerCancel);
  };

  return (
    <div
      ref={barRef}
      id={id}
      popover="manual"
      hidden={suspended}
      className={`wa-sel-bar is-${placement}${position?.alignment === "left" ? " is-left" : ""}${dragging ? " is-dragging" : ""} ${className}`}
      data-custom-offset={offset ? "true" : undefined}
      role="toolbar"
      aria-label={ariaLabel}
      style={{
        // popover 默认居中并带 margin；显式覆盖，保持组件原有的固定定位语义。
        inset: "auto",
        margin: 0,
        // 左对齐时 `.is-top.is-left` 会叠加 translateY(-100%)；用内联 transform 覆盖，
        // 让两种方式的 `y` 都表示「工具条顶边」，翻转到选区上方时不会压住选中文字。
        ...reset,
        ...(position || dragPosition
          ? { left: resolvedLeft, top: resolvedTop }
          : {
              left: "max(12px, env(safe-area-inset-left))",
              bottom: "max(12px, env(safe-area-inset-bottom))",
            }),
      }}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const buttons = [...event.currentTarget.querySelectorAll("button:not(:disabled)")];
        const current = buttons.indexOf(event.target as HTMLButtonElement);
        if (current < 0 || buttons.length === 0) return;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : (current + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
        event.preventDefault();
        (buttons[next] as HTMLButtonElement | undefined)?.focus({ preventScroll: true });
      }}
      onPointerDown={(event) => {
        // Keep the live host selection intact across toolbar gaps/padding; only allow selecting
        // text inside the speech preview span itself.
        if (!(event.target as Element | null)?.closest(".wa-selection-speech-text")) {
          event.preventDefault();
        }
      }}
    >
      {onOffsetChange ? (
        <button
          type="button"
          className="wa-sel-bar-drag"
          aria-label={t("selection.dragToolbarAria")}
          title={t("selection.dragToolbarTitle")}
          onPointerDown={startDrag}
          onClick={(event) => {
            event.stopPropagation();
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onOffsetChange(null);
          }}
          onKeyDown={(event) => {
            if ((event.key === "Enter" || event.key === " ") && offset) {
              event.preventDefault();
              event.stopPropagation();
              onOffsetChange(null);
            }
          }}
        >
          <Move size={10} strokeWidth={2.2} aria-hidden="true" />
        </button>
      ) : null}
      {children}
    </div>
  );
}

export function SelectionToolbar({
  text,
  position,
  range,
  offset,
  speakEnabled = false,
  onHighlight,
  onAnnotate,
  onTranslate,
  onAsk,
  onSpeak,
  onDismiss,
  onRequestDisable,
  onOffsetChange,
  suspended = false,
}: SelectionToolbarProps) {
  const { t, locale } = useI18n();
  // 同语言选区不会得到译文，只输出释义，按钮与结果标题都必须如实标注。
  const isExplain = isLikelySameLanguageSelection(text, locale);
  const translateLabel = isExplain ? t("selection.explain") : t("selection.translate");
  return (
    <SelectionBar
      id="wa-sel-bar"
      ariaLabel={t("selection.barAria", { text: text.slice(0, 80) })}
      position={position}
      range={range}
      offset={offset}
      suspended={suspended}
      onDismiss={onDismiss}
      onOffsetChange={onOffsetChange}
    >
      <button type="button" onClick={onHighlight}>
        <Highlighter size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{t("selection.highlight")}</span>
      </button>
      <button type="button" onClick={onAnnotate}>
        <MessageSquare size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{t("selection.note")}</span>
      </button>
      <button type="button" onClick={onTranslate}>
        {isExplain ? (
          <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Globe size={14} strokeWidth={1.75} aria-hidden="true" />
        )}
        <span>{translateLabel}</span>
      </button>
      <button type="button" onClick={onAsk}>
        <MessageCircle size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>{t("selection.askAgent")}</span>
      </button>
      {speakEnabled ? (
        <button type="button" onClick={onSpeak}>
          <Volume2 size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{t("selection.speak")}</span>
        </button>
      ) : null}
      {onRequestDisable ? (
        <button
          type="button"
          className="wa-sel-bar-disable"
          aria-label={t("selection.disableToolbarAria")}
          title={t("selection.disableToolbarAria")}
          onClick={(event) => {
            event.stopPropagation();
            onRequestDisable();
          }}
        >
          <X size={11} strokeWidth={2.25} aria-hidden="true" />
        </button>
      ) : null}
    </SelectionBar>
  );
}
