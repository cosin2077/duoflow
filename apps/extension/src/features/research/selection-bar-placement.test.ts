import { describe, expect, it } from "vitest";

import {
  clampSelectionBarRect,
  computeSelectionToolbarOffset,
  fitSelectionBar,
  SELECTION_BAR_EDGE_GAP,
  SELECTION_BAR_SELECTION_GAP,
  SELECTION_BAR_SNAP_THRESHOLD,
} from "./selection-bar-placement";

const viewport = { width: 1200, height: 800 };
const bar = { width: 320, height: 28 };
/** `is-top` 用 translateY(-100%) 时 y 是底边，其余情况 y 是顶边。 */
const topEdge = (fit: { y: number; placement: "top" | "bottom" }, height: number) =>
  fit.placement === "top" ? fit.y - height : fit.y;
const bottomEdge = (fit: { y: number; placement: "top" | "bottom" }, height: number) =>
  fit.placement === "top" ? fit.y : fit.y + height;

describe("selection toolbar placement", () => {
  it("keeps the preferred placement when it already fits", () => {
    const fit = fitSelectionBar(
      { x: 300, y: 200, placement: "top" },
      { left: 300, top: 208, bottom: 260, width: 200 },
      viewport,
      bar,
    );

    expect(fit.placement).toBe("top");
    expect(fit.x).toBe(300);
    expect(bottomEdge(fit, bar.height)).toBe(208 - SELECTION_BAR_SELECTION_GAP);
  });

  it("flips above the selection when the bottom placement would overflow", () => {
    // Selection sits just above the viewport bottom: the Ketch banner scenario.
    const selection = { left: 200, top: 700, bottom: 760, width: 300 };
    const fit = fitSelectionBar({ x: 200, y: 768, placement: "bottom" }, selection, viewport, bar);

    expect(fit.placement).toBe("top");
    // At least 8px below the bar's bottom edge, and above the selection.
    expect(bottomEdge(fit, bar.height)).toBeLessThanOrEqual(
      selection.top - SELECTION_BAR_SELECTION_GAP,
    );
  });

  it("reserves one text line plus an 8px gap when it must render below", () => {
    const selection = { left: 200, top: 20, bottom: 40, width: 160, lineHeight: 24 };
    const fit = fitSelectionBar({ x: 200, y: 48, placement: "bottom" }, selection, viewport, bar);

    expect(fit.placement).toBe("bottom");
    expect(topEdge(fit, bar.height)).toBe(selection.bottom + selection.lineHeight + 8);
  });

  it("never leaves less than 12px to the viewport bottom", () => {
    for (const placement of ["top", "bottom"] as const) {
      const fit = fitSelectionBar(
        { x: 10, y: 795, placement },
        { left: 10, top: 770, bottom: 830, width: 100 },
        viewport,
        bar,
      );
      expect(viewport.height - bottomEdge(fit, bar.height)).toBeGreaterThanOrEqual(
        SELECTION_BAR_EDGE_GAP,
      );
    }
  });

  it("clamps horizontally into the viewport", () => {
    const left = fitSelectionBar(
      { x: -40, y: 300, placement: "top" },
      { left: 0, top: 320, bottom: 360, width: 50 },
      viewport,
      bar,
    );
    const right = fitSelectionBar(
      { x: 1180, y: 300, placement: "top" },
      { left: 1100, top: 320, bottom: 360, width: 80 },
      viewport,
      bar,
    );

    expect(left.x).toBeGreaterThanOrEqual(SELECTION_BAR_EDGE_GAP);
    expect(right.x + bar.width).toBeLessThanOrEqual(viewport.width - SELECTION_BAR_EDGE_GAP);
  });

  it("stays inside the viewport when neither side can fit", () => {
    // Tiny viewport: no room above or below, so both edges must still be within 12px.
    const small = { width: 400, height: 120 };
    const fit = fitSelectionBar(
      { x: 100, y: 60, placement: "bottom" },
      { left: 100, top: 40, bottom: 80, width: 100 },
      small,
      bar,
    );

    expect(topEdge(fit, bar.height)).toBeGreaterThanOrEqual(SELECTION_BAR_EDGE_GAP);
    expect(fit.x).toBeGreaterThanOrEqual(SELECTION_BAR_EDGE_GAP);
    expect(fit.x + bar.width).toBeLessThanOrEqual(small.width - SELECTION_BAR_EDGE_GAP);
  });

  it("flips below a sticky top header when topInset leaves no room above the selection (#24)", () => {
    const fit = fitSelectionBar(
      { x: 200, y: 62, placement: "top" },
      { left: 200, top: 70, bottom: 92, width: 180, lineHeight: 22 },
      { width: 1200, height: 800, topInset: 56 },
      bar,
    );

    expect(fit.placement).toBe("bottom");
    expect(topEdge(fit, bar.height)).toBeGreaterThanOrEqual(92);
  });

  it("applies a remembered top-anchored relative offset to subsequent selections", () => {
    const selection = { left: 260, top: 380, bottom: 404, width: 180, lineHeight: 24 };
    const fit = fitSelectionBar({ x: 260, y: 372, placement: "top" }, selection, viewport, bar, {
      anchor: "top",
      dx: 90,
      dy: -48,
    });

    expect(fit.placement).toBe("top");
    expect(fit.x).toBe(260 + 90);
    expect(topEdge(fit, bar.height)).toBe(
      selection.top - SELECTION_BAR_SELECTION_GAP - bar.height - 48,
    );
  });

  it("applies a remembered bottom-anchored relative offset below the selection", () => {
    const selection = { left: 200, top: 300, bottom: 324, width: 180, lineHeight: 24 };
    const fit = fitSelectionBar({ x: 200, y: 292, placement: "top" }, selection, viewport, bar, {
      anchor: "bottom",
      dx: -40,
      dy: 16,
    });

    expect(fit.placement).toBe("bottom");
    expect(fit.x).toBe(160);
    expect(topEdge(fit, bar.height)).toBe(
      selection.bottom + selection.lineHeight + SELECTION_BAR_SELECTION_GAP + 16,
    );
  });

  it("clamps offset-adjusted positions inside viewport margins and below sticky headers", () => {
    const selection = { left: 1080, top: 40, bottom: 64, width: 100, lineHeight: 24 };
    const fit = fitSelectionBar(
      { x: 1080, y: 32, placement: "top" },
      selection,
      { width: 1200, height: 800, topInset: 56 },
      bar,
      { anchor: "top", dx: 300, dy: -200 },
    );

    expect(fit.x).toBe(1200 - bar.width - SELECTION_BAR_EDGE_GAP);
    expect(topEdge(fit, bar.height)).toBe(56 + 6);
  });

  it("falls back to non-overlapping placement when a remembered drag offset would cover a new selection", () => {
    const selection = { left: 260, top: 380, bottom: 404, width: 220, lineHeight: 24 };
    const fit = fitSelectionBar({ x: 260, y: 372, placement: "top" }, selection, viewport, bar, {
      anchor: "top",
      dx: 0,
      dy: 52,
    });
    const barTop = topEdge(fit, bar.height);
    const barBottom = barTop + bar.height;
    const overlapsVertically = barTop < selection.bottom && barBottom > selection.top;
    expect(overlapsVertically).toBe(false);
  });

  it("computes top and bottom relative offsets and snaps small nudges back to default", () => {
    const selection = { left: 200, top: 300, bottom: 324, width: 180, lineHeight: 24 };
    const defaultTop = selection.top - SELECTION_BAR_SELECTION_GAP - bar.height;

    expect(
      computeSelectionToolbarOffset(
        { x: 200 + SELECTION_BAR_SNAP_THRESHOLD, y: defaultTop },
        selection,
        bar,
      ),
    ).toBeNull();

    expect(computeSelectionToolbarOffset({ x: 280, y: defaultTop - 44 }, selection, bar)).toEqual({
      anchor: "top",
      dx: 80,
      dy: -44,
    });

    const defaultBelowTop = selection.bottom + selection.lineHeight + SELECTION_BAR_SELECTION_GAP;
    expect(
      computeSelectionToolbarOffset({ x: 150, y: defaultBelowTop + 12 }, selection, bar),
    ).toEqual({ anchor: "bottom", dx: -50, dy: 12 });

    expect(clampSelectionBarRect(-50, 900, viewport, bar)).toEqual({
      x: SELECTION_BAR_EDGE_GAP,
      y: viewport.height - bar.height - SELECTION_BAR_EDGE_GAP,
    });
  });
});
