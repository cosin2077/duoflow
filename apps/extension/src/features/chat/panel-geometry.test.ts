import { describe, expect, it } from "vitest";

import {
  calculatePageMaximized,
  clampPanel,
  clampSheetDragHeight,
  createDefaultPanel,
  defaultPanelWidth,
  followsDefaultPanelWidth,
  mobileKeyboardPanelViewport,
  movePanel,
  resizePanel,
  resolveSheetDrag,
  SHEET_EXPANDED_VH,
  SHEET_PEEK_VH,
  withDefaultPanelWidth,
} from "./panel-geometry";

describe("page Agent panel geometry", () => {
  it("opens a wider window on wide viewports, docked to the right with full height", () => {
    expect(createDefaultPanel({ width: 1280, height: 900 })).toEqual({
      x: 692,
      y: 12,
      width: 576,
      height: 876,
    });
  });

  it("keeps the historic width on narrow viewports and caps the wide default", () => {
    expect(defaultPanelWidth({ width: 360, height: 900 })).toBe(336);
    expect(defaultPanelWidth({ width: 480, height: 900 })).toBe(420);
    expect(defaultPanelWidth({ width: 900, height: 900 })).toBe(420);
    expect(defaultPanelWidth({ width: 1600, height: 900 })).toBe(720);
    expect(defaultPanelWidth({ width: 2560, height: 1200 })).toBe(860);
  });

  it("follows the default width on resize only while the user has not pinned it", () => {
    const narrow = { width: 1280, height: 900 };
    const wide = { width: 1600, height: 900 };
    const defaultPanel = createDefaultPanel(narrow);

    expect(followsDefaultPanelWidth(defaultPanel.width, narrow)).toBe(true);
    expect(withDefaultPanelWidth(defaultPanel, wide)).toEqual({
      x: 548,
      y: 12,
      width: 720,
      height: 876,
    });

    const pinned = { ...defaultPanel, width: 500 };
    expect(followsDefaultPanelWidth(pinned.width, narrow)).toBe(false);
  });

  it("clamps a moved panel to every viewport edge", () => {
    const panel = { x: 856, y: 168, width: 400, height: 640 };

    expect(movePanel(panel, -2_000, -2_000, { width: 1280, height: 900 })).toEqual({
      ...panel,
      x: 12,
      y: 12,
    });
    expect(movePanel(panel, 2_000, 2_000, { width: 1280, height: 900 })).toEqual({
      ...panel,
      x: 868,
      y: 248,
    });
  });

  it("enforces minimum size and remaining viewport space while resizing", () => {
    const panel = { x: 500, y: 100, width: 400, height: 500 };

    expect(resizePanel(panel, -500, -500, { width: 1280, height: 900 })).toEqual({
      ...panel,
      width: 400,
      height: 600,
    });
    expect(resizePanel(panel, 2_000, 2_000, { width: 1280, height: 900 })).toEqual({
      ...panel,
      width: 768,
      height: 788,
    });
  });

  it("shrinks an existing panel when the viewport becomes narrower", () => {
    expect(
      clampPanel({ x: 700, y: 200, width: 500, height: 700 }, { width: 390, height: 844 }),
    ).toEqual({ x: 12, y: 132, width: 366, height: 700 });
  });

  it("uses the available viewport when the browser itself is smaller than the panel minimum", () => {
    expect(
      clampPanel({ x: 0, y: 0, width: 400, height: 600 }, { width: 320, height: 320 }),
    ).toEqual({
      x: 12,
      y: 12,
      width: 296,
      height: 296,
    });
  });

  it("lifts and resizes the mobile panel above the virtual keyboard", () => {
    expect(mobileKeyboardPanelViewport(844, { offsetTop: 0, height: 360 })).toEqual({
      bottom: 484,
      height: 344,
      minHeight: 344,
    });
  });

  it("leaves the mobile panel layout unchanged when the keyboard is closed", () => {
    expect(mobileKeyboardPanelViewport(844, { offsetTop: 0, height: 844 })).toBeUndefined();
    expect(mobileKeyboardPanelViewport(844, undefined)).toBeUndefined();
  });

  it("clamps a live sheet drag between a usable minimum and full height", () => {
    // 844px viewport: dragging up 200px from the 88dvh peek expands toward full.
    expect(clampSheetDragHeight(SHEET_PEEK_VH, -200, 844)).toBeGreaterThan(SHEET_PEEK_VH);
    expect(clampSheetDragHeight(SHEET_PEEK_VH, -200, 844)).toBeLessThanOrEqual(SHEET_EXPANDED_VH);
    // Dragging far down never collapses the sheet past the floor, so it stays grabbable.
    expect(clampSheetDragHeight(SHEET_PEEK_VH, 900, 844)).toBe(30);
  });

  it("dismisses the sheet when dragged down past the threshold", () => {
    // 88dvh peek on an 844px viewport: the dismiss threshold is ~28% of 88 = 24.6dvh ≈ 208px.
    expect(resolveSheetDrag(SHEET_PEEK_VH, 260, 844).dismiss).toBe(true);
    // A small downward nudge only snaps back, it does not close the sheet.
    expect(resolveSheetDrag(SHEET_PEEK_VH, 40, 844).dismiss).toBe(false);
  });

  it("snaps to peek or expanded when the drag does not dismiss", () => {
    expect(resolveSheetDrag(SHEET_PEEK_VH, 0, 844)).toEqual({
      height: SHEET_PEEK_VH,
      dismiss: false,
    });
    // A large upward drag resolves to the expanded height.
    expect(resolveSheetDrag(SHEET_PEEK_VH, -200, 844)).toEqual({
      height: SHEET_EXPANDED_VH,
      dismiss: false,
    });
  });

  it("maximizes with the same 8px inset on desktop and narrow viewports", () => {
    expect(calculatePageMaximized({ width: 1440, height: 900 })).toEqual({
      x: 8,
      y: 8,
      width: 1424,
      height: 884,
    });
    expect(calculatePageMaximized({ width: 320, height: 800 })).toEqual({
      x: 8,
      y: 8,
      width: 304,
      height: 784,
    });
  });

  it("resizes from every edge without moving its opposite edge", () => {
    const panel = { x: 500, y: 200, width: 500, height: 640 };
    const viewport = { width: 1440, height: 900 };
    expect(resizePanel(panel, -2000, -2000, viewport, "nw")).toEqual({
      x: 12,
      y: 12,
      width: 988,
      height: 828,
    });
    expect(resizePanel(panel, 2000, 2000, viewport, "nw")).toEqual({
      x: 600,
      y: 240,
      width: 400,
      height: 600,
    });
    expect(resizePanel(panel, 2000, 2000, viewport, "se")).toEqual({
      x: 500,
      y: 200,
      width: 928,
      height: 688,
    });
    expect(resizePanel(panel, -2000, 2000, viewport, "sw")).toEqual({
      x: 12,
      y: 200,
      width: 988,
      height: 688,
    });
    expect(resizePanel(panel, 2000, -2000, viewport, "ne")).toEqual({
      x: 500,
      y: 12,
      width: 928,
      height: 828,
    });
    for (const direction of ["n", "s"] as const) {
      expect(resizePanel(panel, 100, 30, viewport, direction)).toMatchObject({
        x: 500,
        width: 500,
      });
    }
    for (const direction of ["e", "w"] as const) {
      expect(resizePanel(panel, 30, 100, viewport, direction)).toMatchObject({
        y: 200,
        height: 640,
      });
    }
  });

  it("allows the entire viewport minus the 12px gutter, beyond the former caps", () => {
    const viewport = { width: 1440, height: 1000 };
    const initial = { x: 12, y: 12, width: 400, height: 400 };
    expect(resizePanel(initial, 2000, 2000, viewport)).toEqual({
      x: 12,
      y: 12,
      width: 1416,
      height: 976,
    });
    expect(clampPanel({ x: 0, y: 0, width: 2000, height: 2000 }, viewport)).toEqual({
      x: 12,
      y: 12,
      width: 1416,
      height: 976,
    });
  });

  it("re-clamps an out-of-bounds panel after viewport resize or restore (WA-030)", () => {
    // Panel positioned beyond right edge is clamped to edge gap
    const outOfBounds = { x: 1200, y: 100, width: 400, height: 600 };
    const clamped = clampPanel(outOfBounds, { width: 1024, height: 768 });
    expect(clamped.x).toBe(1024 - 400 - 12); // 612
    expect(clamped.y).toBe(100);
  });
});
