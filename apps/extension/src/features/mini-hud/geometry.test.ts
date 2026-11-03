import { describe, expect, it } from "vitest";
import {
  anchorToPosition,
  clampMiniPosition,
  miniAnswerPosition,
  miniAnswerWidth,
  positionToAnchor,
} from "./geometry";

describe("mini HUD geometry", () => {
  it("keeps the answer above the composer and clamps both to the viewport", () => {
    const viewport = { width: 1200, height: 800 };
    const position = clampMiniPosition({ left: 2000, bottom: 2000 }, viewport, 360, 50);
    expect(position).toEqual({ left: 824, bottom: 734 });
    expect(
      miniAnswerPosition({ position, viewport, answerHeight: 240, composerHeight: 50 }),
    ).toEqual({ left: 824, top: 16 });
    expect(clampMiniPosition({ left: -50, bottom: -50 }, viewport, 360, 50)).toEqual({
      left: 16,
      bottom: 16,
    });
  });

  it("shrinks to fit narrow viewports", () => {
    expect(miniAnswerWidth(1200)).toBe(500);
    expect(miniAnswerWidth(320)).toBe(288);
    expect(miniAnswerWidth(10)).toBe(0);
  });

  it("converts position to relative viewport anchor and back (WA-052)", () => {
    // Right-anchored position on 1200px viewport
    // answerWidth = 360. left = 800 -> rightOffset = 1200 - 800 - 360 = 40
    const anchor = positionToAnchor({ left: 800, bottom: 24 }, 1200, 360);
    expect(anchor).toEqual({ side: "right", offsetX: 40, bottom: 24 });

    // When applied to a 1920px viewport, stays 40px from the right edge
    const restored1920 = anchorToPosition(anchor, 1920, 360);
    expect(restored1920).toEqual({ left: 1920 - 40 - 360, bottom: 24 });

    // Left-anchored position
    const leftAnchor = positionToAnchor({ left: 50, bottom: 24 }, 1200, 360);
    expect(leftAnchor).toEqual({ side: "left", offsetX: 50, bottom: 24 });
    const restoredLeft = anchorToPosition(leftAnchor, 1920, 360);
    expect(restoredLeft).toEqual({ left: 50, bottom: 24 });
  });

  it("avoids focused input on expand when there is an overlap (WA-061)", () => {
    const viewport = { width: 1200, height: 800 };
    const position = { left: 400, bottom: 50 };
    // Normal position: top = 800 - 50 - 50 - 12 - 240 = 448
    const normal = miniAnswerPosition({
      position,
      viewport,
      answerHeight: 240,
      composerHeight: 50,
    });
    expect(normal.top).toBe(448);

    // Focused input in the middle of where answer card would be: top 450, bottom 490, left 420, right 600
    const shifted = miniAnswerPosition({
      position,
      viewport,
      answerHeight: 240,
      composerHeight: 50,
      focusedRect: { top: 450, bottom: 490, left: 420, right: 600 },
    });
    // Shifts above the focused input: 450 - 12 - 240 = 198
    expect(shifted.top).toBe(198);

    // When focused input is near top-left (no room above or to the left), shifts to the right
    const shiftedRight = miniAnswerPosition({
      position: { left: 50, bottom: 500 },
      viewport,
      answerHeight: 240,
      composerHeight: 50,
      focusedRect: { top: 10, bottom: 60, left: 20, right: 150 },
    });
    // roomAbove is negative; roomLeft is 20 - 360 - 12 < 0; shifts right: 150 + 12 = 162
    expect(shiftedRight.left).toBe(162);
  });
});
