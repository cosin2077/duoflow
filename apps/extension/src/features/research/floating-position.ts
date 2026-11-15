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

export function clampResearchCard<
  T extends { position: ResearchPopoverPosition; size?: { width: number; height: number } },
>(
  current: T,
  defaults: {
    width: number;
    height: number;
    minWidth: number;
    minHeight: number;
    maxWidth: number;
  },
  viewport = { width: window.innerWidth, height: window.innerHeight },
): T {
  const minimumWidth = Math.min(defaults.minWidth, Math.max(0, viewport.width - 16));
  const minimumHeight = Math.min(defaults.minHeight, Math.max(0, viewport.height - 16));
  const width = current.size
    ? Math.min(
        Math.max(minimumWidth, current.size.width),
        Math.min(defaults.maxWidth, Math.max(minimumWidth, viewport.width - 16)),
      )
    : defaults.width;
  const height = current.size
    ? Math.min(
        Math.max(minimumHeight, current.size.height),
        Math.max(minimumHeight, viewport.height - 16),
      )
    : defaults.height;
  // `.is-top` shifts the card up by its own height. Measure from the top edge so
  // that shift cannot leave the card above the viewport.
  const left =
    current.position.alignment === "left" ? current.position.x : current.position.x - width / 2;
  const top =
    current.position.alignment === "left" || current.position.placement === "bottom"
      ? current.position.y
      : current.position.y - height;
  const position: ResearchPopoverPosition = {
    x: Math.min(Math.max(8, left), Math.max(8, viewport.width - width - 8)),
    y: Math.min(Math.max(8, top), Math.max(8, viewport.height - height - 8)),
    placement: "bottom",
    alignment: "left",
  };
  return {
    ...current,
    position,
    ...(current.size === undefined ? {} : { size: { width, height } }),
  };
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
