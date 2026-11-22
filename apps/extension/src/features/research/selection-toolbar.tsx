import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { stickyTopHeaderClearance } from "./research-card";
import { fitSelectionBar } from "./selection-bar-placement";
import { translationActionLabel } from "./selection-language";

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
  speakEnabled?: boolean;
  onHighlight(): void;
  onAnnotate(): void;
  onTranslate(): void;
  onAsk(): void;
  onSpeak(): void;
  onDismiss?(): void;
}

const ICON_PROPS = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  focusable: false,
};

function SelectionIcon({ children }: { children: ReactNode }) {
  // biome-ignore lint/a11y/noSvgWithoutTitle: Decorative icon is aria-hidden; visible button text provides its name.
  return <svg {...ICON_PROPS}>{children}</svg>;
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

export function SelectionBar({
  ariaLabel,
  range,
  position,
  children,
  id,
  className = "",
  focusPrimary = false,
  onDismiss,
}: {
  ariaLabel: string;
  position?: SelectionBarPosition;
  id?: string;
  range?: Range | undefined;
  children: ReactNode;
  className?: string;
  focusPrimary?: boolean;
  onDismiss?: (() => void) | undefined;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [barSize, setBarSize] = useState<{ width: number; height: number }>();

  // Popover 的 top layer 不受 shadow host 的层叠上下文约束（WA-054），
  // 但它也随之脱离普通文档流的可见性；显示与隐藏都要显式驱动。
  useLayoutEffect(() => {
    const element = barRef.current;
    if (!element) return;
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
  }, []);

  useLayoutEffect(() => {
    if (focusPrimary) barRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [focusPrimary]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || !onDismiss) return;
    const doc = bar.ownerDocument;
    let enteredFromPage = false;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const fromBar = event.composedPath().includes(bar);
      const fromPage = doc.activeElement === doc.body || doc.activeElement === doc.documentElement;
      if (event.key === "Escape" && (fromBar || fromPage)) {
        event.preventDefault();
        onDismiss();
        return;
      }
      if (event.key === "Tab" && !event.shiftKey && fromPage && !enteredFromPage) {
        const first = bar.querySelector<HTMLButtonElement>("button");
        if (!first) return;
        event.preventDefault();
        enteredFromPage = true;
        first.focus({ preventScroll: true });
      }
    };
    doc.addEventListener("keydown", onKeyDown);
    return () => doc.removeEventListener("keydown", onKeyDown);
  }, [onDismiss]);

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
        )
      : undefined;
  const placement = fitted?.placement ?? position?.placement ?? "bottom";
  // fitSelectionBar returns the bottom edge for `top`; left alignment disables the CSS
  // translateY(-100%), so convert that edge to the top coordinate expected by this component.
  const fittedTop =
    fitted?.placement === "top" && position?.alignment === "left"
      ? fitted.y - (barSize?.height ?? 0)
      : fitted?.y;
  const reset = position?.alignment === "left" ? { transform: "none" } : undefined;

  return (
    <div
      ref={barRef}
      id={id}
      popover="manual"
      className={`wa-sel-bar is-${placement}${position?.alignment === "left" ? " is-left" : ""} ${className}`}
      role="toolbar"
      aria-label={ariaLabel}
      style={{
        // popover 默认居中并带 margin；显式覆盖，保持组件原有的固定定位语义。
        inset: "auto",
        margin: 0,
        // 左对齐时 `.is-top.is-left` 会叠加 translateY(-100%)；用内联 transform 覆盖，
        // 让两种方式的 `y` 都表示「工具条顶边」，翻转到选区上方时不会压住选中文字。
        ...reset,
        ...(position
          ? { left: fitted?.x ?? position.x, top: fittedTop ?? position.y }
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
      {children}
    </div>
  );
}

export function SelectionToolbar({
  text,
  position,
  range,
  speakEnabled = false,
  onHighlight,
  onAnnotate,
  onTranslate,
  onAsk,
  onSpeak,
  onDismiss,
}: SelectionToolbarProps) {
  const { t } = useI18n();
  // 中文选区不会得到译文，只输出释义，按钮与结果标题都必须如实标注。
  const isExplain = translationActionLabel(text) === "解释";
  const translateLabel = isExplain ? t("selection.explain") : t("selection.translate");
  return (
    <SelectionBar
      id="wa-sel-bar"
      ariaLabel={t("selection.barAria", { text: text.slice(0, 80) })}
      position={position}
      range={range}
      onDismiss={onDismiss}
    >
      <button type="button" onClick={onHighlight}>
        <SelectionIcon>
          <path d="m9 11-6 6v3h9l3-3" />
          <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
        </SelectionIcon>
        <span>{t("selection.highlight")}</span>
      </button>
      <button type="button" onClick={onAnnotate}>
        <SelectionIcon>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </SelectionIcon>
        <span>{t("selection.note")}</span>
      </button>
      <button type="button" onClick={onTranslate}>
        <SelectionIcon>
          {isExplain ? (
            <>
              <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
              <path d="M20 3v4" />
              <path d="M22 5h-4" />
            </>
          ) : (
            <>
              <circle cx="12" cy="12" r="10" />
              <path d="M2 12h20" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </>
          )}
        </SelectionIcon>
        <span>{translateLabel}</span>
      </button>
      <button type="button" onClick={onAsk}>
        <SelectionIcon>
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </SelectionIcon>
        <span>{t("selection.askAgent")}</span>
      </button>
      {speakEnabled ? (
        <button type="button" onClick={onSpeak}>
          <SelectionIcon>
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
          </SelectionIcon>
          <span>{t("selection.speak")}</span>
        </button>
      ) : null}
    </SelectionBar>
  );
}
