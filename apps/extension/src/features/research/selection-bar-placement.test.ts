import { describe, expect, it } from "vitest";

import {
  fitSelectionBar,
  SELECTION_BAR_EDGE_GAP,
  SELECTION_BAR_SELECTION_GAP,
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
});
