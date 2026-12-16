import { describe, expect, it } from "vitest";
import { createStream, cropPixels, type Pixels } from "./index";

function makeSolidPixels(width: number, height: number, r: number, g: number, b: number): Pixels {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = 255;
  }
  return { width, height, rgba };
}

describe("@opendive/stream core", () => {
  it("crops a padded region of interest within frame bounds", () => {
    const pixels = makeSolidPixels(100, 80, 10, 20, 30);
    const crop = cropPixels(pixels, { x: 10, y: 12, width: 20, height: 15 }, 8);
    expect(crop.rect).toEqual({ x: 2, y: 4, width: 36, height: 31 });
    expect(crop.pixels.width).toBe(36);
    expect(crop.pixels.height).toBe(31);
    expect(crop.pixels.rgba.length).toBe(36 * 31 * 4);
    expect(crop.pixels.rgba[0]).toBe(10);
    expect(crop.pixels.rgba[1]).toBe(20);
    expect(crop.pixels.rgba[2]).toBe(30);
  });

  it("emits keyframe, suppresses identical frames, and detects real chromatic changes", async () => {
    const stream = createStream({ sourceId: "unit-test", maxFps: 1000 });

    const blue = makeSolidPixels(64, 64, 24, 96, 220);
    stream.push(blue, 100);
    const first = await stream.frames.next();
    expect(first.done).toBe(false);
    expect(first.value?.salient).toBe(true);

    // Identical frame should be suppressed.
    stream.push(blue, 200);
    expect(stream.stats.unchanged).toBe(1);

    // Distinct chromatic frame should emit.
    const white = makeSolidPixels(64, 64, 250, 250, 250);
    stream.push(white, 300);
    const second = await stream.frames.next();
    expect(second.done).toBe(false);
    expect(second.value?.changedAreaRatio).toBeGreaterThan(0.5);

    stream.close();
  });
});
