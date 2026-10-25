import { describe, expect, it } from "vitest";

import { miniAnswerPosition, miniAnswerWidth } from "./geometry";

const viewport = { width: 1200, height: 800 };
const answer = { width: 360, height: 240 };

describe("miniAnswerPosition", () => {
  it("centers on the fab and sits above it", () => {
    // FAB 中心 x = 600 + 32 = 632；居中后 left = 632 - 180 = 452（未触发 clamp）
    expect(miniAnswerPosition({ launcher: { x: 600, y: 600 }, viewport, answer })).toEqual({
      left: 452,
      top: 348,
    });
  });

  it("clamps to the viewport margin on the right edge", () => {
    // FAB 中心 x = 1190 + 32 = 1222；rawLeft = 1042，超出 1200 - 360 - 8 = 832
    expect(miniAnswerPosition({ launcher: { x: 1190, y: 600 }, viewport, answer }).left).toBe(832);
  });

  it("never places the answer above the viewport margin", () => {
    // FAB 中心 x = 40 + 32 = 72；rawLeft = -108 → clamp 到 8；top = 60 - 12 - 240 < 0 → clamp 到 8
    expect(miniAnswerPosition({ launcher: { x: 40, y: 60 }, viewport, answer })).toEqual({
      left: 8,
      top: 8,
    });
  });
});

describe("miniAnswerWidth", () => {
  it("keeps the design width on wide viewports and shrinks with gutters on narrow ones", () => {
    expect(miniAnswerWidth(1200)).toBe(360);
    expect(miniAnswerWidth(480)).toBe(360);
    expect(miniAnswerWidth(320)).toBe(304);
  });
});
