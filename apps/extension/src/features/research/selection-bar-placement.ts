/**
 * 选区工具条的视口适配（WA-054）。
 *
 * 工具条在 WXT shadow host 内，host 的 z-index 形成层叠上下文，站点浮层（例如 Ketch 同意横幅）
 * 可以盖住它。仅提高内部 z-index 无效，所以工具条改用 Popover 进入 top layer；进入 top layer
 * 后它不受宿主层叠上下文约束，也就必须自己保证不越出视口。
 */
export const SELECTION_BAR_EDGE_GAP = 12;
export const SELECTION_BAR_SELECTION_GAP = 8;

export interface SelectionBarFit {
  x: number;
  y: number;
  placement: "top" | "bottom";
}

/**
 * 计算工具条的固定定位坐标。
 *
 * 定位模型沿用 `.wa-sel-bar` 的既有样式：`is-top` 用 `translateY(-100%)`，所以 top 方式的 `y`
 * 是工具条**底边**；bottom 方式的 `y` 是**顶边**。两种方式都离视口各边至少 12px。
 *
 * 首选位置放不下时翻到选区的另一侧；两侧都放不下就保持在首选侧并夹进视口。
 */
export function fitSelectionBar(
  preferred: { x: number; y: number; placement: "top" | "bottom" },
  selection: { left: number; top: number; bottom: number; width: number; lineHeight?: number },
  viewport: { width: number; height: number; topInset?: number },
  bar: { width: number; height: number },
): SelectionBarFit {
  const gap = SELECTION_BAR_EDGE_GAP;
  const topGap = Math.max(gap, (viewport.topInset ?? 0) + 6);
  const selectionGap = SELECTION_BAR_SELECTION_GAP;
  const height = Math.max(0, bar.height);
  const maxX = Math.max(gap, viewport.width - bar.width - gap);
  const x = Math.min(Math.max(preferred.x, gap), maxX);

  // top 方式：工具条底边在选区上边之上；bottom 方式：顶边在选区下边之下。
  const clampTopY = (bottomEdge: number) =>
    Math.min(
      Math.max(bottomEdge, topGap + height),
      Math.max(topGap + height, viewport.height - gap),
    );
  const clampBottomY = (topEdge: number) =>
    Math.min(Math.max(topEdge, topGap), Math.max(topGap, viewport.height - height - gap));

  const above: SelectionBarFit = {
    x,
    y: clampTopY(selection.top - selectionGap),
    placement: "top",
  };
  const below: SelectionBarFit = {
    x,
    y: clampBottomY(selection.bottom + (selection.lineHeight ?? 0) + selectionGap),
    placement: "bottom",
  };

  const fitsAbove =
    selection.top - selectionGap - height >= topGap &&
    selection.top - selectionGap <= viewport.height - gap;
  const fitsBelow =
    selection.bottom + (selection.lineHeight ?? 0) + selectionGap >= topGap &&
    selection.bottom + (selection.lineHeight ?? 0) + selectionGap + height <= viewport.height - gap;

  if (preferred.placement === "top" && fitsAbove) return above;
  if (fitsBelow) return below;
  if (fitsAbove) return above;
  return preferred.placement === "top" ? above : below;
}
