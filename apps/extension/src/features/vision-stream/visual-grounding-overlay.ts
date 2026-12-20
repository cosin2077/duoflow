/**
 * Pure 2D Canvas progressive visual grounding renderer shared by:
 * - Service Worker `OffscreenCanvas` (`take_screenshot` Level 0 overview & Level 1 zoomed region)
 * - Offscreen Document `<canvas>` (`offscreen-hub.ts` Live stream Level 0 macro regions + anchors)
 *
 * Drawing always happens on the model-bound image copy AFTER sensitive pixel redaction
 * and AFTER frame-diff computation, causing zero DOM mutation, zero page flicker,
 * and zero OpenDive diff noise.
 */

export type VisualMarkCategory = "close" | "input" | "button" | "link";
export type VisualDisclosureLevel = "overview" | "detail";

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

export interface VisualRegionRect {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  markCount: number;
}

export interface VisualGroundingSnapshot {
  documentId: string;
  revision: number;
  viewportWidth: number;
  viewportHeight: number;
  level?: VisualDisclosureLevel | undefined;
  hasCanvas: boolean;
  hasForegroundModal: boolean;
  totalForegroundMarks?: number | undefined;
  canvasRects: VisualCanvasRect[];
  regions?: VisualRegionRect[] | undefined;
  cropViewportRect?: VisualCanvasRect | undefined;
  marks: VisualMarkRect[];
}

export interface VisualOverlayOptions {
  marks?: readonly VisualMarkRect[] | undefined;
  regions?: readonly VisualRegionRect[] | undefined;
  drawCoordinateGrid?: boolean | undefined;
  canvasRects?: readonly VisualCanvasRect[] | undefined;
  /** When rendering a Level 1 zoomed region crop, specifies the CSS viewport sub-rect represented by this canvas. */
  cropViewportRect?: VisualCanvasRect | undefined;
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

function formatNormTick(value: number, step: number): string {
  const decimals = step < 0.09 ? 2 : 1;
  return value.toFixed(decimals);
}

/**
 * Draws subtle dashed macro region outlines (`R1 顶部栏 · 12`, `R2 左侧栏 · 8`, etc.)
 * for Level 0 progressive visual disclosure without obscuring interior page content
 * or colliding with SoM badges / Canvas coordinate ticks.
 */
export function drawMacroRegionsOverlay(
  ctx: Any2DContext,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  regions: readonly VisualRegionRect[],
  avoidRects: readonly { x: number; y: number; w: number; h: number }[] = [],
): void {
  if (regions.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) return;
  const sx = width / viewportWidth;
  const sy = height / viewportHeight;
  const fontSize = Math.max(10, Math.min(12, Math.round(width / 110)));
  const pillH = Math.round(fontSize * 1.55);

  ctx.save();
  try {
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const placedPills: Array<{ x: number; y: number; w: number; h: number }> = [];

    for (const region of regions) {
      const x = Math.max(1, Math.min(width - 4, Math.round(region.x * sx)));
      const y = Math.max(1, Math.min(height - 4, Math.round(region.y * sy)));
      const right = Math.max(
        x + 4,
        Math.min(width - 1, Math.round((region.x + region.width) * sx)),
      );
      const bottom = Math.max(
        y + 4,
        Math.min(height - 1, Math.round((region.y + region.height) * sy)),
      );
      const w = right - x;
      const h = bottom - y;
      if (w < 40 || h < 28) continue;

      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.58)";
      ctx.lineWidth = 1.25;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
      ctx.setLineDash([]);

      const countSuffix = region.markCount > 0 ? ` · ${region.markCount}` : "";
      const tagText = `${region.id} ${region.label}${countSuffix}`;
      const pillW = Math.min(w - 4, Math.ceil(ctx.measureText(tagText).width) + 12);
      if (pillW < 28) continue;

      const isCanvasRegion = region.label.includes("画板") || region.markCount === 0;
      const clampPos = (cx: number, cy: number) => ({
        x: Math.max(2, Math.min(width - pillW - 2, Math.round(cx))),
        y: Math.max(2, Math.min(height - pillH - 2, Math.round(cy))),
        w: pillW,
        h: pillH,
      });
      const topLeft = clampPos(x + 4, y + 4);
      const topCenter = clampPos(x + (w - pillW) / 2, y + 4);
      const topRight = clampPos(x + w - pillW - 4, y + 4);
      const bottomLeft = clampPos(x + 4, y + h - pillH - 4);
      const bottomCenter = clampPos(x + (w - pillW) / 2, y + h - pillH - 4);
      const bottomRight = clampPos(x + w - pillW - 4, y + h - pillH - 4);

      const candidates = isCanvasRegion
        ? [bottomCenter, bottomRight, bottomLeft, topCenter, topRight, topLeft]
        : [topLeft, bottomLeft, topCenter, bottomCenter, topRight, bottomRight];

      const collides = (cand: { x: number; y: number; w: number; h: number }) =>
        placedPills.some((prev) => rectsOverlap(cand, prev)) ||
        avoidRects.some((obs) => rectsOverlap(cand, obs));

      const chosen =
        candidates.find((cand) => !collides(cand)) ??
        candidates.find((cand) => !placedPills.some((prev) => rectsOverlap(cand, prev))) ??
        candidates[0]!;
      placedPills.push(chosen);

      drawRoundedPill(ctx, chosen.x, chosen.y, chosen.w, chosen.h, 4);
      ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
      ctx.fill();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.82)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#f1f5f9";
      ctx.fillText(tagText, chosen.x + 6, chosen.y + chosen.h / 2 + 0.5);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draws a normalized viewport-coordinate ruler grid:
 * - In Level 0 with `<canvas>` rects: clips grid lines strictly inside `<canvas>` regions
 *   with crisp viewport `0..1` edge ticks right on the canvas borders (zero clutter on surrounding DOM).
 * - In Level 1 zoomed region (`cropViewportRect`): draws adaptive `0.05`/`0.02` fine grid lines
 *   labeled with **exact full-viewport 0..1 coordinates** along top, left, and right edges so
 *   the model reads exact `click_at(x, y, space="normalized")` coordinates with zero math!
 */
export function drawCoordinateGridOverlay(
  ctx: Any2DContext,
  width: number,
  height: number,
  options: {
    canvasRects?: readonly VisualCanvasRect[] | undefined;
    cropViewportRect?: VisualCanvasRect | undefined;
    viewportWidth?: number | undefined;
    viewportHeight?: number | undefined;
  } = {},
): { gridStep: number } {
  if (width < 120 || height < 120) return { gridStep: 0.1 };
  const vw = options.viewportWidth || width;
  const vh = options.viewportHeight || height;
  const crop = options.cropViewportRect;

  // Determine normalized viewport span represented by this image
  const normX0 = crop ? Math.max(0, crop.x / vw) : 0;
  const normX1 = crop ? Math.min(1, (crop.x + crop.width) / vw) : 1;
  const normY0 = crop ? Math.max(0, crop.y / vh) : 0;
  const normY1 = crop ? Math.min(1, (crop.y + crop.height) / vh) : 1;
  const spanX = Math.max(0.01, normX1 - normX0);
  const spanY = Math.max(0.01, normY1 - normY0);
  const maxSpan = Math.max(spanX, spanY);
  const step = crop ? (maxSpan <= 0.28 ? 0.02 : maxSpan <= 0.65 ? 0.05 : 0.1) : 0.1;

  const drawTicksInBox = (
    boxX: number,
    boxY: number,
    boxW: number,
    boxH: number,
    bx0: number,
    bx1: number,
    by0: number,
    by1: number,
  ) => {
    const startX = Math.ceil((bx0 + 1e-6) / step) * step;
    const startY = Math.ceil((by0 + 1e-6) / step) * step;
    const xTicks: number[] = [];
    for (let v = startX; v < bx1 - 1e-6; v = Number((v + step).toFixed(4))) {
      xTicks.push(v);
    }
    const yTicks: number[] = [];
    for (let v = startY; v < by1 - 1e-6; v = Number((v + step).toFixed(4))) {
      yTicks.push(v);
    }

    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    for (const vx of xTicks) {
      const px = Math.round(boxX + ((vx - bx0) / (bx1 - bx0)) * boxW) + 0.5;
      ctx.strokeStyle = "rgba(15, 23, 42, 0.22)";
      ctx.beginPath();
      ctx.moveTo(px + 1, boxY);
      ctx.lineTo(px + 1, boxY + boxH);
      ctx.stroke();
      const major = Math.abs(Math.round(vx * 10) - vx * 10) < 1e-3;
      ctx.strokeStyle = major ? "rgba(56, 189, 248, 0.44)" : "rgba(56, 189, 248, 0.26)";
      ctx.beginPath();
      ctx.moveTo(px, boxY);
      ctx.lineTo(px, boxY + boxH);
      ctx.stroke();
    }
    for (const vy of yTicks) {
      const py = Math.round(boxY + ((vy - by0) / (by1 - by0)) * boxH) + 0.5;
      ctx.strokeStyle = "rgba(15, 23, 42, 0.22)";
      ctx.beginPath();
      ctx.moveTo(boxX, py + 1);
      ctx.lineTo(boxX + boxW, py + 1);
      ctx.stroke();
      const major = Math.abs(Math.round(vy * 10) - vy * 10) < 1e-3;
      ctx.strokeStyle = major ? "rgba(56, 189, 248, 0.44)" : "rgba(56, 189, 248, 0.26)";
      ctx.beginPath();
      ctx.moveTo(boxX, py);
      ctx.lineTo(boxX + boxW, py);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const fontSize = Math.max(10, Math.min(12, Math.round(width / 105)));
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const pillW = Math.round(fontSize * (step < 0.09 ? 3.1 : 2.5));
    const pillH = Math.round(fontSize * 1.45);

    const drawTickPill = (px: number, py: number, text: string) => {
      drawRoundedPill(ctx, px, py, pillW, pillH, 4);
      ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
      ctx.fill();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.88)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(text, px + pillW / 2, py + pillH / 2 + 0.5);
    };

    for (const vx of xTicks) {
      const cx = Math.round(boxX + ((vx - bx0) / (bx1 - bx0)) * boxW);
      const tx = Math.max(boxX + 2, Math.min(boxX + boxW - pillW - 2, cx - Math.round(pillW / 2)));
      drawTickPill(tx, boxY + 2, formatNormTick(vx, step));
    }
    for (const vy of yTicks) {
      const cy = Math.round(boxY + ((vy - by0) / (by1 - by0)) * boxH);
      const ty = Math.max(
        boxY + pillH + 6,
        Math.min(boxY + boxH - pillH - 2, cy - Math.round(pillH / 2)),
      );
      const text = formatNormTick(vy, step);
      // Left edge tick
      drawTickPill(boxX + 2, ty, text);
      // Right edge tick (eliminates horizontal eye-tracking drift on wide screens)
      if (boxW >= pillW * 4) {
        drawTickPill(boxX + boxW - pillW - 2, ty, text);
      }
    }
  };

  ctx.save();
  try {
    // In Level 0 (no crop) when specific <canvas> boxes exist, scope the grid cleanly INSIDE
    // those <canvas> boxes so surrounding DOM text/nav stays 100% crisp and uncluttered.
    if (!crop && options.canvasRects && options.canvasRects.length > 0) {
      const sx = width / vw;
      const sy = height / vh;
      for (const rect of options.canvasRects) {
        const bx = Math.max(0, Math.round(rect.x * sx));
        const by = Math.max(0, Math.round(rect.y * sy));
        const bw = Math.min(width - bx, Math.max(1, Math.round(rect.width * sx)));
        const bh = Math.min(height - by, Math.max(1, Math.round(rect.height * sy)));
        if (bw < 100 || bh < 80) continue;
        ctx.strokeStyle = "rgba(56, 189, 248, 0.70)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
        drawTicksInBox(
          bx,
          by,
          bw,
          bh,
          rect.x / vw,
          (rect.x + rect.width) / vw,
          rect.y / vh,
          (rect.y + rect.height) / vh,
        );
      }
    } else {
      drawTicksInBox(0, 0, width, height, normX0, normX1, normY0, normY1);
    }
  } finally {
    ctx.restore();
  }
  return { gridStep: step };
}

/**
 * Draws color-coded Set-of-Marks bounding boxes and numbered `#idx` pills aligned 1:1
 * with `page_snapshot` / `click_element` indices. Supports both full-viewport frames
 * and Level 1 zoomed region crops (`cropViewportRect`).
 */
export function drawSetOfMarksOverlay(
  ctx: Any2DContext,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  marks: readonly VisualMarkRect[],
  cropViewportRect?: VisualCanvasRect | undefined,
): void {
  if (marks.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) return;
  const originX = cropViewportRect?.x ?? 0;
  const originY = cropViewportRect?.y ?? 0;
  const srcW = cropViewportRect?.width ?? viewportWidth;
  const srcH = cropViewportRect?.height ?? viewportHeight;
  if (srcW <= 0 || srcH <= 0) return;

  const scaleX = width / srcW;
  const scaleY = height / srcH;
  const fontSize = Math.max(10, Math.min(14, Math.round(width / (cropViewportRect ? 82 : 105))));
  const badgeHeight = Math.round(fontSize * 1.48);

  ctx.save();
  try {
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    const scaledMarks: Array<{
      mark: VisualMarkRect;
      x: number;
      y: number;
      w: number;
      h: number;
    }> = [];
    for (const mark of marks) {
      const rawLeft = (mark.x - originX) * scaleX;
      const rawTop = (mark.y - originY) * scaleY;
      const rawRight = (mark.x + mark.width - originX) * scaleX;
      const rawBottom = (mark.y + mark.height - originY) * scaleY;
      if (rawRight <= 1 || rawBottom <= 1 || rawLeft >= width - 1 || rawTop >= height - 1) {
        continue;
      }
      const x = Math.max(0, Math.min(width - 2, Math.round(rawLeft)));
      const y = Math.max(0, Math.min(height - 2, Math.round(rawTop)));
      const right = Math.max(x + 2, Math.min(width, Math.round(rawRight)));
      const bottom = Math.max(y + 2, Math.min(height, Math.round(rawBottom)));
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

    const placedBadges: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const item of scaledMarks) {
      const text = `${item.mark.idx}`;
      const textW = Math.max(fontSize, Math.ceil(ctx.measureText(text).width));
      const badgeW = textW + 8;
      const palette = CATEGORY_COLORS[item.mark.category] ?? CATEGORY_COLORS.button;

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
): { gridStep?: number } {
  let gridStep: number | undefined;
  if (!options.cropViewportRect && options.regions && options.regions.length > 0) {
    const sx = options.viewportWidth > 0 ? width / options.viewportWidth : 1;
    const sy = options.viewportHeight > 0 ? height / options.viewportHeight : 1;
    const avoidRects: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const m of options.marks ?? []) {
      const mx = Math.round(m.x * sx);
      const my = Math.round(m.y * sy);
      const mw = Math.max(12, Math.round(m.width * sx));
      const mh = Math.max(12, Math.round(m.height * sy));
      // Reserve both the mark box and its badge overhang above top-left
      avoidRects.push({ x: Math.max(0, mx - 4), y: Math.max(0, my - 22), w: mw + 8, h: mh + 26 });
    }
    if (options.drawCoordinateGrid && options.canvasRects) {
      for (const c of options.canvasRects) {
        const cx = Math.round(c.x * sx);
        const cy = Math.round(c.y * sy);
        const cw = Math.round(c.width * sx);
        const ch = Math.round(c.height * sy);
        // Reserve top and left/right coordinate tick strips inside canvases
        avoidRects.push({ x: cx, y: cy, w: cw, h: 24 });
        avoidRects.push({ x: cx, y: cy, w: 38, h: ch });
        avoidRects.push({ x: Math.max(cx, cx + cw - 38), y: cy, w: 38, h: ch });
      }
    }
    drawMacroRegionsOverlay(
      ctx,
      width,
      height,
      options.viewportWidth,
      options.viewportHeight,
      options.regions,
      avoidRects,
    );
  }
  if (options.drawCoordinateGrid) {
    gridStep = drawCoordinateGridOverlay(ctx, width, height, {
      canvasRects: options.canvasRects,
      cropViewportRect: options.cropViewportRect,
      viewportWidth: options.viewportWidth,
      viewportHeight: options.viewportHeight,
    }).gridStep;
  }
  if (options.marks && options.marks.length > 0) {
    drawSetOfMarksOverlay(
      ctx,
      width,
      height,
      options.viewportWidth,
      options.viewportHeight,
      options.marks,
      options.cropViewportRect,
    );
  }
  return gridStep === undefined ? {} : { gridStep };
}
