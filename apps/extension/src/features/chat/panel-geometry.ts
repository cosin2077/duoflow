export interface ViewportSize {
  width: number;
  height: number;
}

export interface PanelGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LauncherPosition {
  x: number;
  y: number;
}

export interface MobilePanelViewport {
  bottom: number;
  height: number;
  minHeight: number;
}

const EDGE_GAP = 12;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 320;
const DEFAULT_WIDTH = 420;
const DEFAULT_WIDTH_RATIO = 0.45;
const MAX_DEFAULT_WIDTH = 860;
const LAUNCHER_SIZE = 64;
const LAUNCHER_GAP = 24;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

/**
 * Default window width for a given viewport. Narrow windows keep the historic 420px (or the full
 * available width), wide windows let the panel use more of the page instead of staying a fixed
 * column while the header and message column sit in a sea of empty space.
 */
export function defaultPanelWidth(viewport: ViewportSize): number {
  const available = Math.max(0, viewport.width - EDGE_GAP * 2);
  const preferred = Math.min(
    Math.max(Math.round(viewport.width * DEFAULT_WIDTH_RATIO), DEFAULT_WIDTH),
    MAX_DEFAULT_WIDTH,
  );
  return Math.min(preferred, available);
}

/** True when the panel still uses a default width, so a window resize should move it along. */
export function followsDefaultPanelWidth(width: number, viewport: ViewportSize): boolean {
  return Math.abs(width - defaultPanelWidth(viewport)) <= 1;
}

/**
 * The historic fixed-width window: 420px docked to the right edge. Only that untouched layout is
 * migrated to the responsive default; a 420px window the user dragged somewhere else is kept.
 */
export function isLegacyDefaultPanel(panel: PanelGeometry, viewport: ViewportSize): boolean {
  return (
    Math.abs(panel.width - DEFAULT_WIDTH) <= 1 &&
    Math.abs(panel.x + panel.width - (viewport.width - EDGE_GAP)) <= 1
  );
}

/** Re-applies the default width while keeping the docked right and bottom edges fixed. */
export function withDefaultPanelWidth(panel: PanelGeometry, viewport: ViewportSize): PanelGeometry {
  const width = defaultPanelWidth(viewport);
  return clampPanel({ ...panel, width, x: panel.x + panel.width - width }, viewport);
}

export function calculatePageMaximized(viewport: ViewportSize): PanelGeometry {
  const inset = 8;
  return {
    x: inset,
    y: inset,
    width: Math.max(0, viewport.width - inset * 2),
    height: Math.max(0, viewport.height - inset * 2),
  };
}

export function clampPanel(panel: PanelGeometry, viewport: ViewportSize): PanelGeometry {
  const availableWidth = Math.max(0, viewport.width - EDGE_GAP * 2);
  const availableHeight = Math.max(0, viewport.height - EDGE_GAP * 2);
  const maximumWidth = availableWidth;
  const maximumHeight = availableHeight;
  const width = Math.min(Math.max(panel.width, Math.min(MIN_WIDTH, maximumWidth)), maximumWidth);
  const height = Math.min(
    Math.max(panel.height, Math.min(MIN_HEIGHT, maximumHeight)),
    maximumHeight,
  );
  return {
    x: clamp(panel.x, EDGE_GAP, viewport.width - width - EDGE_GAP),
    y: clamp(panel.y, EDGE_GAP, viewport.height - height - EDGE_GAP),
    width,
    height,
  };
}

export function createDefaultPanel(viewport: ViewportSize): PanelGeometry {
  const width = defaultPanelWidth(viewport);
  return clampPanel(
    {
      x: viewport.width - width - EDGE_GAP,
      y: EDGE_GAP,
      width,
      height: viewport.height - EDGE_GAP * 2,
    },
    viewport,
  );
}

export function clampLauncher(
  position: LauncherPosition,
  viewport: ViewportSize,
): LauncherPosition {
  const marginX = Math.min(LAUNCHER_GAP, Math.max(0, (viewport.width - LAUNCHER_SIZE) / 2));
  const marginY = Math.min(LAUNCHER_GAP, Math.max(0, (viewport.height - LAUNCHER_SIZE) / 2));
  return {
    x: clamp(position.x, marginX, Math.max(marginX, viewport.width - LAUNCHER_SIZE - marginX)),
    y: clamp(position.y, marginY, Math.max(marginY, viewport.height - LAUNCHER_SIZE - marginY)),
  };
}

export function snapLauncher(position: LauncherPosition, viewport: ViewportSize): LauncherPosition {
  const margin = Math.max(0, Math.min(LAUNCHER_GAP, (viewport.width - LAUNCHER_SIZE) / 2));
  return clampLauncher(
    {
      ...position,
      x:
        position.x + LAUNCHER_SIZE / 2 < viewport.width / 2
          ? margin
          : viewport.width - LAUNCHER_SIZE - margin,
    },
    viewport,
  );
}

export function createDefaultLauncher(viewport: ViewportSize): LauncherPosition {
  return clampLauncher(
    {
      x: viewport.width - LAUNCHER_SIZE - LAUNCHER_GAP,
      y: viewport.height - LAUNCHER_SIZE - LAUNCHER_GAP,
    },
    viewport,
  );
}

export function mobileKeyboardPanelViewport(
  layoutHeight: number,
  viewport: { offsetTop: number; height: number } | null | undefined,
): MobilePanelViewport | undefined {
  if (!viewport) return undefined;
  const bottom = Math.max(0, layoutHeight - (viewport.offsetTop + viewport.height));
  if (bottom <= 1) return undefined;
  const height = Math.max(240, Math.round(viewport.height - 16));
  return { bottom, height, minHeight: height };
}

/** Bottom-sheet sizing: the peek height, the expanded height, and the dismiss threshold. */
export const SHEET_PEEK_VH = 88;
export const SHEET_EXPANDED_VH = 100;
/** Dragging past this fraction of the peek height dismisses the sheet. */
export const SHEET_DISMISS_RATIO = 0.28;

export interface SheetDragResolution {
  /** Resolved height in dvh units. */
  height: number;
  /** True when the gesture should close the sheet instead of resizing it. */
  dismiss: boolean;
}

/**
 * Resolve a finished sheet drag. `deltaY` is positive when the finger moved down.
 * Dragging down past the dismiss threshold closes; otherwise the sheet snaps to the
 * nearer of peek and expanded.
 */
export function resolveSheetDrag(
  startHeightVh: number,
  deltaY: number,
  viewportHeight: number,
): SheetDragResolution {
  const deltaVh = viewportHeight > 0 ? (deltaY / viewportHeight) * 100 : 0;
  const height = startHeightVh - deltaVh;
  if (startHeightVh - height >= startHeightVh * SHEET_DISMISS_RATIO) {
    return { height, dismiss: true };
  }
  const midpoint = (SHEET_PEEK_VH + SHEET_EXPANDED_VH) / 2;
  return { height: height >= midpoint ? SHEET_EXPANDED_VH : SHEET_PEEK_VH, dismiss: false };
}

/** Live height while the finger is down, clamped so the sheet stays usable and on-screen. */
export function clampSheetDragHeight(
  startHeightVh: number,
  deltaY: number,
  viewportHeight: number,
) {
  const deltaVh = viewportHeight > 0 ? (deltaY / viewportHeight) * 100 : 0;
  return Math.min(SHEET_EXPANDED_VH, Math.max(30, startHeightVh - deltaVh));
}

export function moveLauncher(
  position: LauncherPosition,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize,
): LauncherPosition {
  return clampLauncher({ x: position.x + deltaX, y: position.y + deltaY }, viewport);
}

export function movePanel(
  panel: PanelGeometry,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize,
): PanelGeometry {
  return clampPanel({ ...panel, x: panel.x + deltaX, y: panel.y + deltaY }, viewport);
}

export type ResizeDirection = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
export const PANEL_RESIZE_DIRECTIONS: readonly ResizeDirection[] = [
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
  "nw",
];

export function resizePanel(
  panel: PanelGeometry,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize,
  direction: ResizeDirection = "se",
): PanelGeometry {
  const initial = clampPanel(panel, viewport);
  const right = initial.x + initial.width;
  const bottom = initial.y + initial.height;
  const minimumWidth = Math.min(MIN_WIDTH, viewport.width - EDGE_GAP * 2);
  const minimumHeight = Math.min(MIN_HEIGHT, viewport.height - EDGE_GAP * 2);
  const x = direction.includes("w")
    ? clamp(initial.x + deltaX, EDGE_GAP, right - minimumWidth)
    : initial.x;
  const y = direction.includes("n")
    ? clamp(initial.y + deltaY, EDGE_GAP, bottom - minimumHeight)
    : initial.y;
  const nextRight = direction.includes("e")
    ? clamp(right + deltaX, x + minimumWidth, viewport.width - EDGE_GAP)
    : right;
  const nextBottom = direction.includes("s")
    ? clamp(bottom + deltaY, y + minimumHeight, viewport.height - EDGE_GAP)
    : bottom;
  return { x, y, width: nextRight - x, height: nextBottom - y };
}
