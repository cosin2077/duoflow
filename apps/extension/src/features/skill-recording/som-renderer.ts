import type { DomElementCategory, DomSetElement, PointerTraceEvent } from "./types";

export interface FrameOverlaySpec {
  /** Frame identifier shown on HUD badge, e.g. "F01" */
  frameLabel: string;
  /** Timestamp in ms relative to recording start */
  timestampMs: number;
  /** Optional short event caption shown on HUD badge, e.g. "L-CLICK [14]" */
  caption?: string;
  /** Captured CSS viewport dimensions used to un-letterbox tabCapture video frames */
  viewport?: { width: number; height: number };
  /** Simplified DOM elements visible at this timestamp */
  elements: DomSetElement[];
  /** Highlighted active element ID (hovered / clicked / typed) */
  activeElementId?: number;
  /** Trailing pointer events up to timestampMs (ordered oldest -> newest) */
  pointerTrail: PointerTraceEvent[];
  /** Primary action event at/near this frame, if any */
  actionEvent?: PointerTraceEvent;
}

interface CategoryStyle {
  stroke: string;
  fill: string;
  badgeBg: string;
}

const CATEGORY_STYLES: Record<DomElementCategory, CategoryStyle> = {
  button: {
    stroke: "rgba(37, 99, 235, 0.88)",
    fill: "rgba(37, 99, 235, 0.08)",
    badgeBg: "#2563eb",
  },
  link: {
    stroke: "rgba(5, 150, 105, 0.88)",
    fill: "rgba(5, 150, 105, 0.08)",
    badgeBg: "#059669",
  },
  input: {
    stroke: "rgba(124, 58, 237, 0.88)",
    fill: "rgba(124, 58, 237, 0.08)",
    badgeBg: "#7c3aed",
  },
  menu: {
    stroke: "rgba(217, 119, 6, 0.9)",
    fill: "rgba(217, 119, 6, 0.09)",
    badgeBg: "#d97706",
  },
  item: {
    stroke: "rgba(13, 148, 136, 0.85)",
    fill: "rgba(13, 148, 136, 0.07)",
    badgeBg: "#0d9488",
  },
  other: {
    stroke: "rgba(71, 85, 105, 0.78)",
    fill: "rgba(71, 85, 105, 0.06)",
    badgeBg: "#475569",
  },
};

const ACTIVE_STYLE: CategoryStyle = {
  stroke: "rgba(239, 68, 68, 0.96)",
  fill: "rgba(239, 68, 68, 0.14)",
  badgeBg: "#dc2626",
};

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsOverlap(a: RectBox, b: RectBox): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

function placeBadge(
  box: RectBox,
  badgeW: number,
  badgeH: number,
  canvasW: number,
  canvasH: number,
  placed: RectBox[],
): RectBox {
  const candidates: RectBox[] = [
    { x: box.x, y: Math.max(2, box.y - badgeH - 1), w: badgeW, h: badgeH },
    { x: box.x + 2, y: box.y + 2, w: badgeW, h: badgeH },
    {
      x: Math.max(2, box.x + box.w - badgeW),
      y: Math.max(2, box.y - badgeH - 1),
      w: badgeW,
      h: badgeH,
    },
    { x: box.x, y: Math.min(canvasH - badgeH - 2, box.y + box.h + 1), w: badgeW, h: badgeH },
    { x: Math.max(2, box.x + box.w - badgeW - 2), y: box.y + 2, w: badgeW, h: badgeH },
  ];
  for (const candidate of candidates) {
    const clamped: RectBox = {
      x: Math.max(2, Math.min(canvasW - badgeW - 2, candidate.x)),
      y: Math.max(2, Math.min(canvasH - badgeH - 2, candidate.y)),
      w: badgeW,
      h: badgeH,
    };
    if (!placed.some((existing) => rectsOverlap(existing, clamped))) {
      return clamped;
    }
  }
  return {
    x: Math.max(2, Math.min(canvasW - badgeW - 2, box.x)),
    y: Math.max(2, Math.min(canvasH - badgeH - 2, box.y)),
    w: badgeW,
    h: badgeH,
  };
}

function drawCursorArrow(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  scale = 1,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 18);
  ctx.lineTo(5, 13.5);
  ctx.lineTo(9.5, 21);
  ctx.lineTo(12.2, 19.4);
  ctx.lineTo(7.8, 12);
  ctx.lineTo(14, 12);
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = "#0f172a";
  ctx.stroke();
  ctx.restore();
}

function drawActionTag(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  bgColor: string,
  canvasW: number,
  canvasH: number,
): void {
  ctx.save();
  ctx.font = "700 11px -apple-system, BlinkMacSystemFont, sans-serif";
  const textW = ctx.measureText(label).width;
  const padX = 6;
  const w = Math.ceil(textW + padX * 2);
  const h = 18;
  // Flip tag to the left of the cursor when near the right edge so it never covers the cursor/target.
  const desiredX = x + 16 + w <= canvasW - 4 ? x + 16 : x - w - 12;
  const bx = Math.max(4, Math.min(canvasW - w - 4, desiredX));
  const by = Math.max(4, Math.min(canvasH - h - 4, y - 10));
  drawRoundedRect(ctx, bx, by, w, h, 4);
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(label, bx + padX, by + h / 2 + 0.5);
  ctx.restore();
}

/**
 * Renders privacy redactions, color-coded Set-of-Mark (SoM) element boxes + numbered badges,
 * mouse comet trail, action indicators, and top-left HUD onto an already-painted video frame.
 */
export function renderSomAndPointerOverlay(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  overlay: FrameOverlaySpec,
): void {
  const placedBadges: RectBox[] = [
    // Reserve top-left HUD zone so element badges do not collide with the timestamp pill.
    { x: 0, y: 0, w: Math.min(340, width * 0.45), h: 34 },
  ];

  // 1. Privacy mask over sensitive inputs FIRST so no pixels leak.
  for (const el of overlay.elements) {
    if (!el.sensitive) continue;
    const x = Math.round(el.rect.x * width);
    const y = Math.round(el.rect.y * height);
    const w = Math.max(8, Math.round(el.rect.w * width));
    const h = Math.max(8, Math.round(el.rect.h * height));
    ctx.save();
    drawRoundedRect(ctx, x - 2, y - 2, w + 4, h + 4, 4);
    ctx.fillStyle = "#0f172a";
    ctx.fill();
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = "#fde68a";
    ctx.font = "700 10px monospace";
    ctx.textBaseline = "middle";
    if (w >= 44) {
      ctx.fillText("REDACTED", x + 6, y + h / 2);
    }
    ctx.restore();
  }

  // 2. Sort so active element renders last (on top) and never gets hidden.
  const sortedElements = [...overlay.elements].sort((a, b) => {
    const aActive = a.id === overlay.activeElementId || a.focused ? 1 : 0;
    const bActive = b.id === overlay.activeElementId || b.focused ? 1 : 0;
    return aActive - bActive;
  });

  ctx.save();
  ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textBaseline = "middle";

  for (const el of sortedElements) {
    if (el.sensitive) continue;
    const x = Math.round(el.rect.x * width);
    const y = Math.round(el.rect.y * height);
    const w = Math.round(el.rect.w * width);
    const h = Math.round(el.rect.h * height);
    if (w < 4 || h < 4 || x + w < 0 || y + h < 0 || x > width || y > height) continue;

    const isActive = el.id === overlay.activeElementId || el.focused === true;
    const style = isActive ? ACTIVE_STYLE : (CATEGORY_STYLES[el.category] ?? CATEGORY_STYLES.other);

    // Translucent tinted box + crisp outline
    drawRoundedRect(ctx, x, y, w, h, 3);
    ctx.fillStyle = style.fill;
    ctx.fill();
    ctx.lineWidth = isActive ? 2.4 : 1.3;
    ctx.strokeStyle = style.stroke;
    ctx.stroke();

    // Numbered pill badge with collision avoidance
    const label = `${el.id}`;
    const textW = ctx.measureText(label).width;
    const badgeW = Math.max(18, Math.ceil(textW + 8));
    const badgeH = 16;
    const badge = placeBadge({ x, y, w, h }, badgeW, badgeH, width, height, placedBadges);
    placedBadges.push(badge);

    drawRoundedRect(ctx, badge.x, badge.y, badge.w, badge.h, 3);
    ctx.fillStyle = style.badgeBg;
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, badge.x + (badge.w - textW) / 2, badge.y + badge.h / 2 + 0.5);
  }
  ctx.restore();

  // 3. Mouse comet trail (past ~450ms movement points)
  const trailPoints = overlay.pointerTrail.filter(
    (pt) => typeof pt.x === "number" && typeof pt.y === "number",
  );
  if (trailPoints.length >= 2) {
    ctx.save();
    for (let i = 1; i < trailPoints.length; i += 1) {
      const prev = trailPoints[i - 1];
      const curr = trailPoints[i];
      if (
        !prev ||
        !curr ||
        prev.x === undefined ||
        prev.y === undefined ||
        curr.x === undefined ||
        curr.y === undefined
      ) {
        continue;
      }
      const progress = i / (trailPoints.length - 1);
      ctx.beginPath();
      ctx.moveTo(prev.x * width, prev.y * height);
      ctx.lineTo(curr.x * width, curr.y * height);
      ctx.strokeStyle = `rgba(244, 63, 94, ${(0.18 + progress * 0.65).toFixed(2)})`;
      ctx.lineWidth = 1.5 + progress * 2;
      ctx.lineCap = "round";
      ctx.stroke();

      // Speed/dwell dots along path
      ctx.beginPath();
      ctx.arc(curr.x * width, curr.y * height, 1.8 + progress * 1.8, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(244, 63, 94, ${(0.25 + progress * 0.6).toFixed(2)})`;
      ctx.fill();
    }
    ctx.restore();
  }

  // 4. Drag vector arrow (if drag_end event present)
  const action = overlay.actionEvent;
  if (
    action?.kind === "drag_end" &&
    action.fromX !== undefined &&
    action.fromY !== undefined &&
    action.x !== undefined &&
    action.y !== undefined
  ) {
    const sx = action.fromX * width;
    const sy = action.fromY * height;
    const ex = action.x * width;
    const ey = action.y * height;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([6, 4]);
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.strokeStyle = "#f97316";
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(sx, sy, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#f97316";
    ctx.fill();
    ctx.restore();
  }

  // 5. Current pointer position + action ripple/glyph
  const latestPoint =
    action && action.x !== undefined && action.y !== undefined ? action : trailPoints.at(-1);

  if (latestPoint && latestPoint.x !== undefined && latestPoint.y !== undefined) {
    const px = latestPoint.x * width;
    const py = latestPoint.y * height;

    if (action) {
      ctx.save();
      if (action.kind === "click") {
        ctx.beginPath();
        ctx.arc(px, py, 14, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(239, 68, 68, 0.24)";
        ctx.fill();
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = "#ef4444";
        ctx.stroke();
        drawActionTag(ctx, px, py, "L-CLICK", "#dc2626", width, height);
      } else if (action.kind === "dblclick") {
        for (const r of [11, 18]) {
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#dc2626";
          ctx.stroke();
        }
        drawActionTag(ctx, px, py, "DBL-CLICK", "#b91c1c", width, height);
      } else if (action.kind === "right_click") {
        ctx.beginPath();
        ctx.arc(px, py, 14, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(147, 51, 234, 0.22)";
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = "#9333ea";
        ctx.stroke();
        drawActionTag(ctx, px, py, "R-CLICK", "#7e22ce", width, height);
      } else if (action.kind === "hover") {
        ctx.beginPath();
        ctx.setLineDash([4, 3]);
        ctx.arc(px, py, 16, 0, Math.PI * 2);
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = "#f59e0b";
        ctx.stroke();
        const dwellLabel = action.dwellMs
          ? `HOVER ${(action.dwellMs / 1000).toFixed(1)}s`
          : "HOVER";
        drawActionTag(ctx, px, py, dwellLabel, "#d97706", width, height);
      } else if (action.kind === "drag_end" || action.kind === "drag_start") {
        ctx.beginPath();
        ctx.arc(px, py, 12, 0, Math.PI * 2);
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = "#f97316";
        ctx.stroke();
        drawActionTag(
          ctx,
          px,
          py,
          action.kind === "drag_start" ? "DRAG START" : "DRAG END",
          "#ea580c",
          width,
          height,
        );
      }
      ctx.restore();
    }

    drawCursorArrow(ctx, px, py, 1.05);
  }

  // 6. Top-left HUD badge: Frame ID + timestamp + short caption
  ctx.save();
  const hudText = overlay.caption
    ? `${overlay.frameLabel} · ${formatSeconds(overlay.timestampMs)} · ${overlay.caption}`
    : `${overlay.frameLabel} · ${formatSeconds(overlay.timestampMs)}`;
  ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textW = ctx.measureText(hudText).width;
  const hudW = Math.min(width - 16, Math.ceil(textW + 18));
  const hudH = 24;
  drawRoundedRect(ctx, 8, 8, hudW, hudH, 6);
  ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(hudText, 17, 8 + hudH / 2 + 0.5, hudW - 18);
  ctx.restore();
}

/**
 * Composes 2..6 already-rendered frame canvases/bitmaps into a compact 2-column filmstrip grid
 * so continuous micro-interactions (hover reveals, drags) consume only 1 VLM image slot.
 */
export function composeFilmstrip(
  frames: readonly CanvasImageSource[],
  tileWidth: number,
  tileHeight: number,
): HTMLCanvasElement | OffscreenCanvas {
  const cols = frames.length <= 1 ? 1 : 2;
  const rows = Math.max(1, Math.ceil(frames.length / cols));
  const gap = 6;
  const totalW = cols * tileWidth + (cols + 1) * gap;
  const totalH = rows * tileHeight + (rows + 1) * gap;

  const canvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(totalW, totalH)
      : (() => {
          const el = document.createElement("canvas");
          el.width = totalW;
          el.height = totalH;
          return el;
        })();

  const ctx = canvas.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) return canvas;

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, totalW, totalH);

  frames.forEach((frame, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = gap + col * (tileWidth + gap);
    const y = gap + row * (tileHeight + gap);
    ctx.drawImage(frame, x, y, tileWidth, tileHeight);
  });

  return canvas;
}
