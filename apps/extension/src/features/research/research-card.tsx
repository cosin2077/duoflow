import { X } from "lucide-react";
import {
  type CSSProperties,
  type PointerEventHandler,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ResearchPopoverPosition } from "./floating-position";
import { type OverlapCandidate, overlapCandidateLabel } from "./overlap-candidates";

export function OverlapCandidateBar({
  candidates,
  activeId,
  activeSource,
  onSelect,
}: {
  candidates?: readonly OverlapCandidate[] | undefined;
  activeId?: string | undefined;
  activeSource: "v3" | "research";
  onSelect?: ((candidate: OverlapCandidate) => void) | undefined;
}) {
  if (!candidates || candidates.length <= 1 || !onSelect) return null;
  return (
    <fieldset className="wa-overlap-targets" aria-label="重叠标注目标">
      {candidates.map((candidate) => {
        const active = candidate.source === activeSource && candidate.id === activeId;
        return (
          <button
            key={`${candidate.source}:${candidate.id}`}
            type="button"
            className="wa-overlap-target"
            data-wa-overlap-target={candidate.id}
            data-wa-overlap-source={candidate.source}
            aria-pressed={active}
            onClick={() => {
              if (!active) onSelect(candidate);
            }}
          >
            {overlapCandidateLabel(candidate)}
          </button>
        );
      })}
    </fieldset>
  );
}

const stickyClearanceCache = new WeakMap<Document, { ts: number; value: number }>();

/** Probe a visible host sticky/fixed top banner height so floating cards do not collide with it. */
export function stickyTopHeaderClearance(doc: Document): number {
  const view = doc.defaultView;
  if (!view?.getComputedStyle) return 0;
  const now = Date.now();
  const cached = stickyClearanceCache.get(doc);
  if (cached && now - cached.ts < 120) return cached.value;
  let clearance = 0;
  const candidates = doc.querySelectorAll<HTMLElement>("header, nav, [role='banner']");
  for (const el of candidates) {
    if (el.closest("[data-web-assist-root],.wa-root,[data-web-assist-annotation-card]")) continue;
    const style = view.getComputedStyle(el);
    if (style.position !== "fixed" && style.position !== "sticky") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < view.innerWidth * 0.5) continue;
    if (rect.top <= 4 && rect.bottom > 0 && rect.bottom <= 120) {
      clearance = Math.max(clearance, Math.ceil(rect.bottom));
    }
  }
  stickyClearanceCache.set(doc, { ts: now, value: clearance });
  return clearance;
}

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
  // Preserve the last valid anchor rect across transient DOM mark-wrapping mutations (e.g. when a
  // streaming translation finishes and wraps <mark> into the host text node, momentarily emptying
  // anchorRange.getClientRects()), preventing the card from teleporting mid-read.
  const lastAnchorRectRef = useRef<{ left: number; top: number; bottom: number } | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    const card = ref.current;
    const view = card?.ownerDocument.defaultView;
    if (!card || !view) return;
    const viewport = view.visualViewport;

    const update = () => {
      const { width, height } = card.getBoundingClientRect();
      const stickyClearance = stickyTopHeaderClearance(card.ownerDocument);
      const leftEdge = (viewport?.offsetLeft ?? 0) + CARD_GUTTER;
      const topEdge = (viewport?.offsetTop ?? 0) + CARD_GUTTER + stickyClearance;
      const rawTopEdge = (viewport?.offsetTop ?? 0) + CARD_GUTTER;
      const availableWidth = Math.max(0, (viewport?.width ?? view.innerWidth) - CARD_GUTTER * 2);
      const availableHeight = Math.max(
        0,
        (viewport?.height ?? view.innerHeight) - CARD_GUTTER * 2 - stickyClearance,
      );
      const rightEdge = leftEdge + availableWidth;
      const bottomEdge =
        rawTopEdge + Math.max(0, (viewport?.height ?? view.innerHeight) - CARD_GUTTER * 2);
      let left = alignment === "left" ? x : x - width / 2;
      let top = alignment === "left" || placement === "bottom" ? y : y - height;
      if (!movedByUser?.current && typeof anchorRange?.getClientRects === "function") {
        let clientRects: DOMRect[] = [];
        try {
          clientRects = Array.from(anchorRange.getClientRects()).filter(
            (rect) => rect.width > 0 && rect.height > 0,
          );
        } catch {
          clientRects = [];
        }
        const visibleAnchor = clientRects.findLast(
          (rect) =>
            rect.right > leftEdge &&
            rect.left < rightEdge &&
            rect.bottom > rawTopEdge &&
            rect.top < bottomEdge,
        );
        if (visibleAnchor) {
          lastAnchorRectRef.current = {
            left: visibleAnchor.left,
            top: visibleAnchor.top,
            bottom: visibleAnchor.bottom,
          };
          const below = visibleAnchor.bottom + CARD_GUTTER;
          const above = visibleAnchor.top - CARD_GUTTER - height;
          left = visibleAnchor.left;
          top = below + height <= bottomEdge || above < topEdge ? below : above;
        } else if (clientRects.length === 0 && lastAnchorRectRef.current) {
          // Range was temporarily detached/collapsed by DOM wrapping: hold steady at last valid anchor.
          const cached = lastAnchorRectRef.current;
          const below = cached.bottom + CARD_GUTTER;
          const above = cached.top - CARD_GUTTER - height;
          left = cached.left;
          top = below + height <= bottomEdge || above < topEdge ? below : above;
        } else if (clientRects.length > 0) {
          // Anchor scrolled off-screen: anchor cleanly against the nearest safe viewport edge
          // without overlapping a host sticky header.
          const firstRect = clientRects[0];
          if (firstRect) {
            left = firstRect.left;
            top = firstRect.bottom <= rawTopEdge ? topEdge : Math.max(topEdge, bottomEdge - height);
          }
        }
      }
      const clampTopMin = movedByUser?.current ? rawTopEdge : topEdge;
      left = Math.min(Math.max(leftEdge, left), Math.max(leftEdge, rightEdge - width));
      top = Math.min(Math.max(clampTopMin, top), Math.max(clampTopMin, bottomEdge - height));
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
