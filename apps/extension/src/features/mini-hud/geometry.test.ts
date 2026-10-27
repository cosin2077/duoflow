import { describe, expect, it } from "vitest";
import { clampMiniPosition, miniAnswerPosition, miniAnswerWidth } from "./geometry";

describe("mini HUD geometry", () => {
  it("keeps the answer above the composer and clamps both to the viewport", () => {
    const viewport = { width: 1200, height: 800 };
    const position = clampMiniPosition({ left: 2000, bottom: 2000 }, viewport, 360, 50);
    expect(position).toEqual({ left: 832, bottom: 742 });
    expect(
      miniAnswerPosition({ position, viewport, answerHeight: 240, composerHeight: 50 }),
    ).toEqual({ left: 832, top: 8 });
    expect(clampMiniPosition({ left: -50, bottom: -50 }, viewport, 360, 50)).toEqual({
      left: 8,
      bottom: 8,
    });
  });
  it("shrinks to fit narrow viewports", () => {
    expect(miniAnswerWidth(1200)).toBe(360);
    expect(miniAnswerWidth(320)).toBe(304);
    expect(miniAnswerWidth(10)).toBe(0);
  });
});
