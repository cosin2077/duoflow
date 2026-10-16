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
const MIN_WIDTH = 320;
const MIN_HEIGHT = 360;
const DEFAULT_WIDTH = 400;
const DEFAULT_HEIGHT = 640;
const DEFAULT_PANEL_VIEWPORT_RATIO = 0.7;
const PANEL_ENTRY_SCALE = 0.97;
const PANEL_LAUNCHER_GAP = 12;
const LAUNCHER_SIZE = 64;
const LAUNCHER_GAP = 24;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

function cssPixel(value: number): number {
  return Math.round(value * 10) / 10;
}

export function clampPanel(panel: PanelGeometry, viewport: ViewportSize): PanelGeometry {
  const availableWidth = Math.max(0, viewport.width - EDGE_GAP * 2);
  const availableHeight = Math.max(0, viewport.height - EDGE_GAP * 2);
  const width = Math.min(
    Math.max(panel.width, Math.min(MIN_WIDTH, availableWidth)),
    availableWidth,
  );
  const height = Math.min(
    Math.max(panel.height, Math.min(MIN_HEIGHT, availableHeight)),
    availableHeight,
  );
  return {
    x: clamp(panel.x, EDGE_GAP, viewport.width - width - EDGE_GAP),
    y: clamp(panel.y, EDGE_GAP, viewport.height - height - EDGE_GAP),
    width,
    height,
  };
}

export function createDefaultPanel(viewport: ViewportSize): PanelGeometry {
  const width = Math.min(DEFAULT_WIDTH, Math.max(0, viewport.width - LAUNCHER_GAP * 2));
  const height = Math.min(DEFAULT_HEIGHT, viewport.height * DEFAULT_PANEL_VIEWPORT_RATIO);
  const launcher = createDefaultLauncher(viewport);
  const openingWidth = width * PANEL_ENTRY_SCALE;
  const openingHeight = height * PANEL_ENTRY_SCALE;
  const marginX = openingWidth >= viewport.width - 4 ? 0 : 8;
  const marginY = openingHeight >= viewport.height - 4 ? 0 : 8;
  let x = launcher.x + LAUNCHER_SIZE - openingWidth;
  if (x < marginX) x = launcher.x;
  let y = launcher.y - openingHeight - PANEL_LAUNCHER_GAP;
  if (y < marginY) y = launcher.y + LAUNCHER_SIZE + PANEL_LAUNCHER_GAP;
  return {
    x: cssPixel(clamp(x, marginX, viewport.width - openingWidth - marginX)),
    y: cssPixel(clamp(y, marginY, viewport.height - openingHeight - marginY)),
    width,
    height,
  };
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

export function resizePanel(
  panel: PanelGeometry,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize,
): PanelGeometry {
  const maximumWidth = Math.max(0, viewport.width - panel.x - EDGE_GAP);
  const maximumHeight = Math.max(0, viewport.height - panel.y - EDGE_GAP);
  return {
    ...panel,
    width: clamp(panel.width + deltaX, Math.min(MIN_WIDTH, maximumWidth), maximumWidth),
    height: clamp(panel.height + deltaY, Math.min(MIN_HEIGHT, maximumHeight), maximumHeight),
  };
}
