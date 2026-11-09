import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { fitSelectionBar } from "./selection-bar-placement";
import { translationActionLabel } from "./selection-language";

export interface SelectionToolbarProps {
  text: string;
  position: { x: number; y: number; placement: "top" | "bottom"; alignment?: "left" };
  /** 选区 Range。未提供时读取文档当前选区（工具条自身 preventDefault，选区仍在）。 */
  range?: Range;
  speakEnabled?: boolean;
  onHighlight(): void;
  onAnnotate(): void;
  onTranslate(): void;
  onAsk(): void;
  onSpeak(): void;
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
}: SelectionToolbarProps) {
  // 中文选区不会得到译文，只输出释义，按钮与结果标题都必须如实标注。
  const translateLabel = translationActionLabel(text);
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
  const effectiveRange = range ?? currentDocumentRange(view?.document);
  const selectionRect = visibleRangeRect(effectiveRange);
  const fitted =
    selectionRect && barSize && view
      ? fitSelectionBar(
          position,
          selectionRect,
          { width: view.innerWidth, height: view.innerHeight },
          barSize,
        )
      : undefined;
  const placement = fitted?.placement ?? position.placement;
  // fitSelectionBar returns the bottom edge for `top`; left alignment disables the CSS
  // translateY(-100%), so convert that edge to the top coordinate expected by this component.
  const fittedTop =
    fitted?.placement === "top" && position.alignment === "left"
      ? fitted.y - (barSize?.height ?? 0)
      : fitted?.y;
  const reset = position.alignment === "left" ? { transform: "none" } : undefined;

  return (
    <div
      ref={barRef}
      id="wa-sel-bar"
      popover="manual"
      className={`wa-sel-bar is-${placement}${position.alignment === "left" ? " is-left" : ""}`}
      role="toolbar"
      aria-label={`选中文本：${text.slice(0, 80)}`}
      style={{
        // popover 默认居中并带 margin；显式覆盖，保持组件原有的固定定位语义。
        inset: "auto",
        margin: 0,
        // 左对齐时 `.is-top.is-left` 会叠加 translateY(-100%)；用内联 transform 覆盖，
        // 让两种方式的 `y` 都表示「工具条顶边」，翻转到选区上方时不会压住选中文字。
        ...reset,
        left: fitted?.x ?? position.x,
        top: fittedTop ?? position.y,
      }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        title="用配置的高亮颜色高亮选中文本（颜色可在设置中修改）"
        onClick={onHighlight}
      >
        <SelectionIcon>
          <path d="m9 11-6 6v3h9l3-3" />
          <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
        </SelectionIcon>
        <span>高亮</span>
      </button>
      <button type="button" title="高亮并添加注释" onClick={onAnnotate}>
        <SelectionIcon>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </SelectionIcon>
        <span>注释</span>
      </button>
      <button
        type="button"
        title={
          translateLabel === "解释"
            ? "选区已是中文：解释含义而不是翻译（必要时联网验证，按域名持久化）"
            : "翻译选中文本并解释含义（必要时联网验证，按域名持久化）"
        }
        onClick={onTranslate}
      >
        <SelectionIcon>
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </SelectionIcon>
        <span>{translateLabel}</span>
      </button>
      <button
        type="button"
        title="基于选中内容对话（inline），并留下段落标记，之后 hover 可继续对话"
        onClick={onAsk}
      >
        <SelectionIcon>
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </SelectionIcon>
        <span>问 Agent</span>
      </button>
      {speakEnabled ? (
        <button
          type="button"
          title="朗读选中文本（经本地 server 的 tts 能力，edge-tts 免费语音）"
          onClick={onSpeak}
        >
          <SelectionIcon>
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
          </SelectionIcon>
          <span>朗读</span>
        </button>
      ) : null}
    </div>
  );
}
