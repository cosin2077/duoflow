export const MAX_SCREENSHOT_HEIGHT = 20_000;

const MAX_CANVAS_DIMENSION = 16_384;
const MAX_CANVAS_PIXELS = 16_000_000;

export function boundedScreenshotRenderScale(
  width: number,
  height: number,
  preferredScale: number,
): number {
  const sourceWidth = Math.max(1, Number.isFinite(width) ? width : 1);
  const sourceHeight = Math.max(1, Number.isFinite(height) ? height : 1);
  const preferred = Math.max(Number.EPSILON, Number.isFinite(preferredScale) ? preferredScale : 1);
  const fits = (scale: number) => {
    const canvasWidth = Math.max(1, Math.ceil(sourceWidth * scale));
    const canvasHeight = Math.max(1, Math.ceil(sourceHeight * scale));
    return (
      canvasWidth <= MAX_CANVAS_DIMENSION &&
      canvasHeight <= MAX_CANVAS_DIMENSION &&
      canvasWidth * canvasHeight <= MAX_CANVAS_PIXELS
    );
  };
  if (fits(preferred)) return preferred;

  let low = 0;
  let high = preferred;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  return Math.max(Number.EPSILON, low);
}
