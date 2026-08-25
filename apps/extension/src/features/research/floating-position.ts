export interface ResearchPopoverPosition {
  x: number;
  y: number;
  placement: "top" | "bottom";
  alignment?: "left";
}

export function positionResearchPopover(
  bounds: Pick<DOMRect, "left" | "top" | "bottom" | "width">,
  viewportWidth: number,
  options?: { alignment: "left"; width: number },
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
  if (bounds.top < 220) {
    return { ...position, y: bounds.bottom + 8, placement: "bottom" };
  }
  return { ...position, y: bounds.top - 8, placement: "top" };
}
