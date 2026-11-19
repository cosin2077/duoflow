import { X } from "lucide-react";
import {
  type CSSProperties,
  type PointerEventHandler,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useState,
} from "react";
import type { ResearchPopoverPosition } from "./floating-position";

export function ResearchCardHeader({
  title,
  children,
  closeLabel,
  onClose,
  onPointerDown,
}: {
  title: string;
  children?: ReactNode;
  closeLabel: string;
  onClose(): void;
  onPointerDown?: PointerEventHandler<HTMLElement>;
}) {
  return (
    <header className="wa-research-card-header" onPointerDown={onPointerDown}>
      <h2>{title}</h2>
      <span className="wa-research-card-actions">
        {children}
        <button
          type="button"
          className="wa-research-card-close"
          aria-label={closeLabel}
          data-tip="关闭"
          onClick={onClose}
        >
          <X aria-hidden="true" size={15} />
        </button>
      </span>
    </header>
  );
}

const CARD_GUTTER = 8;

/** Keep the card and its controls inside the visible viewport as content grows. */
export function useResearchCardPosition(
  ref: RefObject<HTMLElement | null>,
  { x, y, alignment, placement }: ResearchPopoverPosition,
  anchorRange?: Range,
  movedByUser?: RefObject<boolean>,
) {
  const [measured, setMeasured] = useState<{
    left: number;
    top: number;
    availableWidth: number;
    availableHeight: number;
  }>();
  useLayoutEffect(() => {
    const card = ref.current;
    const view = card?.ownerDocument.defaultView;
    if (!card || !view) return;
    const viewport = view.visualViewport;

    const update = () => {
      const { width, height } = card.getBoundingClientRect();
      const leftEdge = (viewport?.offsetLeft ?? 0) + CARD_GUTTER;
      const topEdge = (viewport?.offsetTop ?? 0) + CARD_GUTTER;
      const availableWidth = Math.max(0, (viewport?.width ?? view.innerWidth) - CARD_GUTTER * 2);
      const availableHeight = Math.max(0, (viewport?.height ?? view.innerHeight) - CARD_GUTTER * 2);
      const rightEdge = leftEdge + availableWidth;
      const bottomEdge = topEdge + availableHeight;
      let left = alignment === "left" ? x : x - width / 2;
      let top = alignment === "left" || placement === "bottom" ? y : y - height;
      if (!movedByUser?.current && typeof anchorRange?.getClientRects === "function") {
        const anchor = Array.from(anchorRange.getClientRects()).findLast(
          (rect) =>
            rect.width > 0 &&
            rect.height > 0 &&
            rect.right > leftEdge &&
            rect.left < rightEdge &&
            rect.bottom > topEdge &&
            rect.top < bottomEdge,
        );
        if (anchor) {
          const below = anchor.bottom + CARD_GUTTER;
          const above = anchor.top - CARD_GUTTER - height;
          left = anchor.left;
          top = below + height <= bottomEdge || above < topEdge ? below : above;
        }
      }
      left = Math.min(Math.max(leftEdge, left), Math.max(leftEdge, rightEdge - width));
      top = Math.min(Math.max(topEdge, top), Math.max(topEdge, bottomEdge - height));
      setMeasured((previous) =>
        previous?.left === left &&
        previous.top === top &&
        previous.availableWidth === availableWidth &&
        previous.availableHeight === availableHeight
          ? previous
          : { left, top, availableWidth, availableHeight },
      );
    };

    update();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(card);
    view.addEventListener("resize", update);
    if (anchorRange) card.ownerDocument.addEventListener("scroll", update, true);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      observer?.disconnect();
      view.removeEventListener("resize", update);
      if (anchorRange) card.ownerDocument.removeEventListener("scroll", update, true);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [alignment, anchorRange, movedByUser, placement, ref, x, y]);
  return measured
    ? ({
        left: measured.left,
        top: measured.top,
        transform: "none",
        "--wa-research-available-width": `${measured.availableWidth}px`,
        "--wa-research-available-height": `${measured.availableHeight}px`,
      } as CSSProperties)
    : { left: x, top: y };
}
