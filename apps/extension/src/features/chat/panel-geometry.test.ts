import { describe, expect, it } from "vitest";

import {
  clampPanel,
  createDefaultPanel,
  mobileKeyboardPanelViewport,
  movePanel,
  resizePanel,
} from "./panel-geometry";

describe("page Agent panel geometry", () => {
  it("matches the upstream desktop panel size and FAB-relative opening position", () => {
    expect(createDefaultPanel({ width: 1280, height: 900 })).toEqual({
      x: 868,
      y: 188.9,
      width: 400,
      height: 630,
    });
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
      width: 320,
      height: 360,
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
});
