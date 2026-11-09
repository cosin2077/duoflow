export interface ResearchPopoverPosition {
  x: number;
  y: number;
  placement: "top" | "bottom";
  alignment?: "left";
}

export function positionResearchPopover(
  bounds: Pick<DOMRect, "left" | "top" | "bottom" | "width">,
  viewportWidth: number,
  options?: { alignment: "left"; width: number; preferAbove?: boolean },
): ResearchPopoverPosition {
  const x = (() => {
    if (options?.alignment === "left") {
      const width = Math.min(options.width, Math.max(0, viewportWidth - 16));
      return Math.min(Math.max(bounds.left, 8), Math.max(8, viewportWidth - width - 8));
    }
    const halfWidth = Math.min(160, Math.max(0, viewportWidth / 2 - 8));
    const center = bounds.left + bounds.width / 2;
    return Math.min(Math.max(center, halfWidth + 8), viewportWidth - halfWidth - 8);
  })();
  const position = options?.alignment === "left" ? { x, alignment: options.alignment } : { x };
  if (bounds.top < 220 && !options?.preferAbove) {
    return { ...position, y: bounds.bottom + 8, placement: "bottom" };
  }
  return { ...position, y: bounds.top - 8, placement: "top" };
}

export interface FloatingRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(left: FloatingRectangle, right: FloatingRectangle): boolean {
  return (
    left.x < right.x + right.width &&
    left.x + left.width > right.x &&
    left.y < right.y + right.height &&
    left.y + left.height > right.y
  );
}

export function avoidFloatingOverlap(
  floating: FloatingRectangle,
  occupied: FloatingRectangle,
  viewport: { width: number; height: number },
  gap = 8,
): FloatingRectangle {
  if (!overlaps(floating, occupied)) return floating;
  const maxX = Math.max(gap, viewport.width - floating.width - gap);
  const maxY = Math.max(gap, viewport.height - floating.height - gap);
  const candidates = [
    { ...floating, x: occupied.x - floating.width - gap },
    { ...floating, x: occupied.x + occupied.width + gap },
    { ...floating, y: occupied.y - floating.height - gap },
    { ...floating, y: occupied.y + occupied.height + gap },
  ].filter(({ x, y }) => x >= gap && x <= maxX && y >= gap && y <= maxY);
  return (
    candidates.sort(
      (left, right) =>
        Math.hypot(left.x - floating.x, left.y - floating.y) -
        Math.hypot(right.x - floating.x, right.y - floating.y),
    )[0] ?? floating
  );
}
