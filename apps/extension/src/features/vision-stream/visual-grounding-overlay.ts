/**
 * Pure 2D Canvas visual grounding overlay renderer shared by:
 * - Service Worker `OffscreenCanvas` (`take_screenshot` zero-flicker Set-of-Marks & grid)
 * - Offscreen Document `<canvas>` (`offscreen-hub.ts` Live video stream on-demand SoM & grid)
 *
 * Drawing always happens on the model-bound image copy AFTER sensitive pixel redaction
 * and AFTER frame-diff computation, so it causes zero DOM mutation, zero page flicker,
 * and zero OpenDive diff noise.
 */

export type VisualMarkCategory = "close" | "input" | "button" | "link";

export interface VisualMarkRect {
  idx: number;
  x: number;
  y: number;
  width: number;
  height: number;
  category: VisualMarkCategory;
  label?: string | undefined;
}

export interface VisualCanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisualGroundingSnapshot {
  documentId: string;
  revision: number;
  viewportWidth: number;
  viewportHeight: number;
  hasCanvas: boolean;
  hasForegroundModal: boolean;
  canvasRects: VisualCanvasRect[];
  marks: VisualMarkRect[];
}

export interface VisualOverlayOptions {
  marks?: readonly VisualMarkRect[] | undefined;
  drawCoordinateGrid?: boolean | undefined;
  canvasRects?: readonly VisualCanvasRect[] | undefined;
  viewportWidth: number;
  viewportHeight: number;
}

const CATEGORY_COLORS: Record<VisualMarkCategory, { stroke: string; fill: string; badge: string }> =
  {
    close: {
      stroke: "rgba(239, 68, 68, 0.95)",
      fill: "rgba(239, 68, 68, 0.10)",
      badge: "#dc2626",
    },
    input: {
      stroke: "rgba(22, 163, 74, 0.92)",
      fill: "rgba(22, 163, 74, 0.08)",
      badge: "#15803d",
    },
    button: {
      stroke: "rgba(37, 99, 235, 0.92)",
      fill: "rgba(37, 99, 235, 0.08)",
      badge: "#1d4ed8",
    },
    link: {
      stroke: "rgba(234, 88, 12, 0.90)",
      fill: "rgba(234, 88, 12, 0.07)",
      badge: "#c2410c",
    },
  };

type Any2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function drawRoundedPill(
  ctx: Any2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Draws a lightweight 0.1 normalized coordinate ruler grid across the frame (0.1 .. 0.9)
 * with high-contrast dual-stroke lines and crisp edge labels readable on both light and dark UIs.
 */
export function drawCoordinateGridOverlay(
  ctx: Any2DContext,
  width: number,
  height: number,
  options: {
    canvasRects?: readonly VisualCanvasRect[] | undefined;
    viewportWidth?: number | undefined;
    viewportHeight?: number | undefined;
  } = {},
): void {
  if (width < 120 || height < 120) return;
  ctx.save();
  try {
    // 1. Subtle 10x10 normalized grid lines (0.1 .. 0.9)
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    for (let i = 1; i <= 9; i += 1) {
      const frac = i / 10;
      const x = Math.round(frac * width) + 0.5;
      const y = Math.round(frac * height) + 0.5;

      // Subtle dark shadow + cyan highlight for visibility on both white and dark pages
      ctx.strokeStyle = "rgba(15, 23, 42, 0.22)";
      ctx.beginPath();
      ctx.moveTo(x + 1, 0);
      ctx.lineTo(x + 1, height);
      ctx.moveTo(0, y + 1);
      ctx.lineTo(width, y + 1);
      ctx.stroke();

      ctx.strokeStyle = i === 5 ? "rgba(56, 189, 248, 0.45)" : "rgba(56, 189, 248, 0.30)";
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 2. Highlight detected <canvas> region boundary if provided
    if (
      options.canvasRects &&
      options.canvasRects.length > 0 &&
      options.viewportWidth &&
      options.viewportHeight
    ) {
      const sx = width / options.viewportWidth;
      const sy = height / options.viewportHeight;
      ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
      ctx.lineWidth = 1.5;
      for (const rect of options.canvasRects) {
        ctx.strokeRect(
          Math.round(rect.x * sx) + 0.5,
          Math.round(rect.y * sy) + 0.5,
          Math.max(1, Math.round(rect.width * sx)),
          Math.max(1, Math.round(rect.height * sy)),
        );
      }
    }

    // 3. Crisp 0.1..0.9 ruler tick pills along top & left edges
    const fontSize = Math.max(10, Math.min(12, Math.round(width / 115)));
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const pillW = Math.round(fontSize * 2.5);
    const pillH = Math.round(fontSize * 1.45);

    for (let i = 1; i <= 9; i += 1) {
      const label = `0.${i}`;
      const x = Math.round((i / 10) * width);
      const y = Math.round((i / 10) * height);

      // Top X-axis label
      const tx = Math.max(2, Math.min(width - pillW - 2, x - Math.round(pillW / 2)));
      drawRoundedPill(ctx, tx, 2, pillW, pillH, 4);
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fill();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(label, tx + pillW / 2, 2 + pillH / 2 + 0.5);

      // Left Y-axis label
      const ty = Math.max(pillH + 6, Math.min(height - pillH - 2, y - Math.round(pillH / 2)));
      drawRoundedPill(ctx, 2, ty, pillW, pillH, 4);
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fill();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(label, 2 + pillW / 2, ty + pillH / 2 + 0.5);

      // Right Y-axis label (prevents horizontal eye-tracking drift on right-hand targets)
      const rx = Math.max(2, width - pillW - 2);
      drawRoundedPill(ctx, rx, ty, pillW, pillH, 4);
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fill();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(label, rx + pillW / 2, ty + pillH / 2 + 0.5);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draws color-coded Set-of-Marks bounding boxes and numbered `#idx` pills aligned 1:1
 * with `page_snapshot` / `click_element` indices. Uses greedy badge collision avoidance
 * so labels stay crisp without covering element centers.
 */
export function drawSetOfMarksOverlay(
  ctx: Any2DContext,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  marks: readonly VisualMarkRect[],
): void {
  if (marks.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) return;
  const scaleX = width / viewportWidth;
  const scaleY = height / viewportHeight;
  const fontSize = Math.max(10, Math.min(13, Math.round(width / 105)));
  const badgeHeight = Math.round(fontSize * 1.48);

  ctx.save();
  try {
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    // Pass 1: draw subtle bounding boxes so all badges sit cleanly on top in Pass 2
    const scaledMarks: Array<{
      mark: VisualMarkRect;
      x: number;
      y: number;
      w: number;
      h: number;
    }> = [];
    for (const mark of marks) {
      const x = Math.max(0, Math.min(width - 2, Math.round(mark.x * scaleX)));
      const y = Math.max(0, Math.min(height - 2, Math.round(mark.y * scaleY)));
      const right = Math.max(x + 2, Math.min(width, Math.round((mark.x + mark.width) * scaleX)));
      const bottom = Math.max(y + 2, Math.min(height, Math.round((mark.y + mark.height) * scaleY)));
      const w = right - x;
      const h = bottom - y;
      if (w < 4 || h < 4) continue;
      scaledMarks.push({ mark, x, y, w, h });

      const palette = CATEGORY_COLORS[mark.category] ?? CATEGORY_COLORS.button;
      ctx.fillStyle = palette.fill;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = palette.stroke;
      ctx.lineWidth = mark.category === "close" ? 2 : 1.5;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
    }

    // Pass 2: place compact numbered badges with collision avoidance
    const placedBadges: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const item of scaledMarks) {
      const text = `${item.mark.idx}`;
      const textW = Math.max(fontSize, Math.ceil(ctx.measureText(text).width));
      const badgeW = textW + 8;
      const palette = CATEGORY_COLORS[item.mark.category] ?? CATEGORY_COLORS.button;

      // Prefer outside top-left, then outside top-right, then outside bottom-left, then inside top-left
      const candidates = [
        { x: item.x, y: item.y - badgeHeight - 1 },
        { x: item.x + item.w - badgeW, y: item.y - badgeHeight - 1 },
        { x: item.x - badgeW - 1, y: item.y },
        { x: item.x + item.w + 1, y: item.y },
        { x: item.x, y: item.y + item.h + 1 },
        { x: item.x, y: item.y },
      ].map((pos) => ({
        x: Math.max(1, Math.min(width - badgeW - 1, Math.round(pos.x))),
        y: Math.max(1, Math.min(height - badgeHeight - 1, Math.round(pos.y))),
        w: badgeW,
        h: badgeHeight,
      }));

      const chosen =
        candidates.find((cand) => !placedBadges.some((prev) => rectsOverlap(cand, prev))) ??
        candidates[0]!;
      placedBadges.push(chosen);

      drawRoundedPill(ctx, chosen.x, chosen.y, chosen.w, chosen.h, 4);
      ctx.fillStyle = palette.badge;
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = 1.25;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, chosen.x + chosen.w / 2, chosen.y + chosen.h / 2 + 0.5);
    }
  } finally {
    ctx.restore();
  }
}

export function drawVisualGroundingOverlays(
  ctx: Any2DContext,
  width: number,
  height: number,
  options: VisualOverlayOptions,
): void {
  if (options.drawCoordinateGrid) {
    drawCoordinateGridOverlay(ctx, width, height, {
      canvasRects: options.canvasRects,
      viewportWidth: options.viewportWidth,
      viewportHeight: options.viewportHeight,
    });
  }
  if (options.marks && options.marks.length > 0) {
    drawSetOfMarksOverlay(
      ctx,
      width,
      height,
      options.viewportWidth,
      options.viewportHeight,
      options.marks,
    );
  }
}
