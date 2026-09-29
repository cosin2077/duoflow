import { describe, expect, it } from "vitest";

import { boundedScreenshotRenderScale, MAX_SCREENSHOT_HEIGHT } from "./screenshot-limits";

describe("screenshot render limits", () => {
  it("keeps the preferred scale when the capture fits the canvas budget", () => {
    expect(boundedScreenshotRenderScale(1_280, 800, 1.5)).toBe(1.5);
  });

  it("caps both the longest canvas edge and total pixels", () => {
    const scale = boundedScreenshotRenderScale(20_000, 20_000, 1);
    const width = Math.ceil(20_000 * scale);
    const height = Math.ceil(20_000 * scale);

    expect(width).toBeLessThanOrEqual(16_384);
    expect(height).toBeLessThanOrEqual(16_384);
    expect(width * height).toBeLessThanOrEqual(16_000_000);
  });

  it("matches the upstream full-page and element height limit", () => {
    expect(MAX_SCREENSHOT_HEIGHT).toBe(20_000);
  });
});
