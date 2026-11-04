import { describe, expect, it } from "vitest";
import {
  anchorToPosition,
  clampMiniPosition,
  MINI_VIEWPORT_MARGIN,
  miniAnswerPosition,
  miniAnswerWidth,
  positionToAnchor,
} from "./geometry";

describe("mini HUD geometry", () => {
  it("keeps the answer above the composer and clamps both to the viewport", () => {
    const viewport = { width: 1200, height: 800 };
    const position = clampMiniPosition({ left: 2000, bottom: 2000 }, viewport, 360, 50);
    expect(position).toEqual({ left: 824, bottom: 734 });
    // HUD clamped near the very top: the answer flips below the composer (R8 #2).
    expect(
      miniAnswerPosition({ position, viewport, answerHeight: 240, composerHeight: 50 }),
    ).toEqual({ left: 824, top: 78, below: true });
    // HUD docked at the bottom edge: the answer stays above with room to spare.
    expect(
      miniAnswerPosition({
        position: { left: 824, bottom: 16 },
        viewport,
        answerHeight: 240,
        composerHeight: 50,
      }),
    ).toEqual({ left: 824, top: 482, below: false });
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

    // When focused input is near top-left (no room above or to the left), shifts to the right.
    // Composer top = 800 - 400 - 50 = 350, so the card still fits above (room = 350 - 12 - 240 = 98).
    const shiftedRight = miniAnswerPosition({
      position: { left: 50, bottom: 400 },
      viewport,
      answerHeight: 240,
      composerHeight: 50,
      focusedRect: { top: 160, bottom: 210, left: 20, right: 150 },
    });
    // Card spans y 98..338 which overlaps the input at 160..210; roomAbove < 0, roomLeft < 0;
    // shifts right: 150 + 12 = 162
    expect(shiftedRight.left).toBe(162);
  });

  it("flips the answer below the composer when there is no room above (R8 #2)", () => {
    const viewport = { width: 1200, height: 400 };
    // Dragged to the top edge: composer sits at the top margin (clamped position).
    const position = { left: 400, bottom: 400 - MINI_VIEWPORT_MARGIN - 50 };
    const flipped = miniAnswerPosition({
      position,
      viewport,
      answerHeight: 240,
      composerHeight: 50,
    });
    expect(flipped.below).toBe(true);
    expect(flipped.top).toBe(MINI_VIEWPORT_MARGIN + 50 + 12);
    // Enough room above keeps the card above the composer.
    const roomy = miniAnswerPosition({
      position: { left: 400, bottom: 50 },
      viewport: { width: 1200, height: 800 },
      answerHeight: 240,
      composerHeight: 50,
    });
    expect(roomy.below).toBe(false);
    // Below placement clamps to the viewport: composer bottom + gap would overflow.
    const clampedBelow = miniAnswerPosition({
      position: { left: 400, bottom: 300 },
      viewport: { width: 1200, height: 330 },
      answerHeight: 240,
      composerHeight: 50,
    });
    expect(clampedBelow.below).toBe(true);
    expect(clampedBelow.top + 240).toBeLessThanOrEqual(330);
  });
});
