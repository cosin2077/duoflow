import type { SelectionToolbarOffset } from "@duoflow/contracts";

/**
 * 选区工具条的视口适配（WA-054）。
 *
 * 工具条在 WXT shadow host 内，host 的 z-index 形成层叠上下文，站点浮层（例如 Ketch 同意横幅）
 * 可以盖住它。仅提高内部 z-index 无效，所以工具条改用 Popover 进入 top layer；进入 top layer
 * 后它不受宿主层叠上下文约束，也就必须自己保证不越出视口。
 */
export const SELECTION_BAR_EDGE_GAP = 12;
export const SELECTION_BAR_SELECTION_GAP = 8;
export const SELECTION_BAR_SNAP_THRESHOLD = 6;
const MAX_STORED_OFFSET = 4000;

export interface SelectionBarFit {
  x: number;
  y: number;
  placement: "top" | "bottom";
}

export interface SelectionBarSelectionRect {
  left: number;
  top: number;
  bottom: number;
  width: number;
  lineHeight?: number;
}

export interface SelectionBarViewport {
  width: number;
  height: number;
  topInset?: number;
}

export interface SelectionBarSize {
  width: number;
  height: number;
}

/** 将工具条左上角坐标约束在可视区安全边距内（同时避开顶部粘性导航栏）。 */
export function clampSelectionBarRect(
  left: number,
  top: number,
  viewport: SelectionBarViewport,
  bar: SelectionBarSize,
): { x: number; y: number } {
  const gap = SELECTION_BAR_EDGE_GAP;
  const topGap = Math.max(gap, (viewport.topInset ?? 0) + 6);
  const width = Math.max(0, bar.width);
  const height = Math.max(0, bar.height);
  const maxX = Math.max(gap, viewport.width - width - gap);
  const maxY = Math.max(topGap, viewport.height - height - gap);
  return {
    x: Math.min(Math.max(left, gap), maxX),
    y: Math.min(Math.max(top, topGap), maxY),
  };
}

/**
 * 根据拖拽松手后的工具条左上角坐标与当前选区矩形，反算相对偏移。
 * 靠近默认贴边位置（<= snapThreshold）时返回 null，表示自动吸附复位为默认定位。
 */
export function computeSelectionToolbarOffset(
  barTopLeft: { x: number; y: number },
  selection: SelectionBarSelectionRect,
  bar: SelectionBarSize,
  snapThreshold = SELECTION_BAR_SNAP_THRESHOLD,
): SelectionToolbarOffset | null {
  const height = Math.max(0, bar.height);
  const barCenterY = barTopLeft.y + height / 2;
  const selectionCenterY = (selection.top + selection.bottom) / 2;
  const anchor: SelectionToolbarOffset["anchor"] =
    barCenterY <= selectionCenterY ? "top" : "bottom";
  const referenceTop =
    anchor === "top"
      ? selection.top - SELECTION_BAR_SELECTION_GAP - height
      : selection.bottom + (selection.lineHeight ?? 0) + SELECTION_BAR_SELECTION_GAP;
  const clampDelta = (value: number) =>
    Math.min(MAX_STORED_OFFSET, Math.max(-MAX_STORED_OFFSET, Math.round(value)));
  const dx = clampDelta(barTopLeft.x - selection.left);
  const dy = clampDelta(barTopLeft.y - referenceTop);
  if (anchor === "top" && Math.hypot(dx, dy) <= snapThreshold) {
    return null;
  }
  return { anchor, dx, dy };
}

/**
 * 计算工具条的固定定位坐标。
 *
 * 定位模型沿用 `.wa-sel-bar` 的既有样式：`is-top` 用 `translateY(-100%)`，所以 top 方式的 `y`
 * 是工具条**底边**；bottom 方式的 `y` 是**顶边**。两种方式都离视口各边至少 12px。
 *
 * 首选位置放不下时翻到选区的另一侧；两侧都放不下就保持在首选侧并夹进视口。
 * 若用户通过拖拽设定了相对偏移 `offset`，则按选区锚点叠加该偏移并保证留在可视区内。
 */
export function fitSelectionBar(
  preferred: { x: number; y: number; placement: "top" | "bottom" },
  selection: SelectionBarSelectionRect,
  viewport: SelectionBarViewport,
  bar: SelectionBarSize,
  offset?: SelectionToolbarOffset | null,
): SelectionBarFit {
  const gap = SELECTION_BAR_EDGE_GAP;
  const topGap = Math.max(gap, (viewport.topInset ?? 0) + 6);
  const selectionGap = SELECTION_BAR_SELECTION_GAP;
  const height = Math.max(0, bar.height);

  if (offset) {
    const referenceTop =
      offset.anchor === "top"
        ? selection.top - selectionGap - height
        : selection.bottom + (selection.lineHeight ?? 0) + selectionGap;
    const clamped = clampSelectionBarRect(
      selection.left + offset.dx,
      referenceTop + offset.dy,
      viewport,
      bar,
    );
    const selectionRight = selection.left + Math.max(0, selection.width);
    const overlapsSelection =
      bar.width > 0 &&
      height > 0 &&
      selection.top >= topGap &&
      clamped.x < selectionRight &&
      clamped.x + bar.width > selection.left &&
      clamped.y < selection.bottom + 2 &&
      clamped.y + height > selection.top - 2;
    if (!overlapsSelection) {
      return offset.anchor === "top"
        ? { x: clamped.x, y: clamped.y + height, placement: "top" }
        : { x: clamped.x, y: clamped.y, placement: "bottom" };
    }
  }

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
