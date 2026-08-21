export interface ResearchPopoverPosition {
  x: number;
  y: number;
  placement: "top" | "bottom";
}

export function positionResearchPopover(
  bounds: Pick<DOMRect, "left" | "top" | "bottom" | "width">,
  viewportWidth: number,
): ResearchPopoverPosition {
  const halfWidth = Math.min(160, Math.max(0, viewportWidth / 2 - 8));
  const center = bounds.left + bounds.width / 2;
  const x = Math.min(Math.max(center, halfWidth + 8), viewportWidth - halfWidth - 8);
  if (bounds.top < 220) {
    return { x, y: bounds.bottom + 8, placement: "bottom" };
  }
  return { x, y: bounds.top - 8, placement: "top" };
}
