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

const EDGE_GAP = 12;
const DEFAULT_RIGHT_GAP = 24;
const LAUNCHER_CLEARANCE = 92;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 360;
const DEFAULT_WIDTH = 400;
const DEFAULT_HEIGHT = 640;
const LAUNCHER_SIZE = 54;
const LAUNCHER_GAP = 24;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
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
  const width = Math.min(DEFAULT_WIDTH, Math.max(0, viewport.width - EDGE_GAP * 2));
  const height = Math.min(DEFAULT_HEIGHT, Math.max(0, viewport.height - EDGE_GAP * 2));
  return clampPanel(
    {
      x: viewport.width - width - DEFAULT_RIGHT_GAP,
      y: viewport.height - height - LAUNCHER_CLEARANCE,
      width,
      height,
    },
    viewport,
  );
}

export function clampLauncher(
  position: LauncherPosition,
  viewport: ViewportSize,
): LauncherPosition {
  return {
    x: clamp(position.x, EDGE_GAP, viewport.width - LAUNCHER_SIZE - EDGE_GAP),
    y: clamp(position.y, EDGE_GAP, viewport.height - LAUNCHER_SIZE - EDGE_GAP),
  };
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
