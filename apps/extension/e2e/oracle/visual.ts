import { writeFile } from "node:fs/promises";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

export interface PixelDiffResult {
  differentPixels: number;
  differenceRatio: number;
  height: number;
  width: number;
}

function paddedPng(source: PNG, width: number, height: number): PNG {
  const output = new PNG({ width, height, colorType: 6 });
  output.data.fill(0);
  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      const sourceOffset = (y * source.width + x) * 4;
      const outputOffset = (y * width + x) * 4;
      source.data.copy(output.data, outputOffset, sourceOffset, sourceOffset + 4);
    }
  }
  return output;
}

export async function comparePngBuffers({
  actual,
  diffPath,
  expected,
}: {
  actual: Buffer;
  diffPath: string;
  expected: Buffer;
}): Promise<PixelDiffResult> {
  const expectedPng = PNG.sync.read(expected);
  const actualPng = PNG.sync.read(actual);
  const width = Math.max(expectedPng.width, actualPng.width);
  const height = Math.max(expectedPng.height, actualPng.height);
  const normalizedExpected = paddedPng(expectedPng, width, height);
  const normalizedActual = paddedPng(actualPng, width, height);
  const diff = new PNG({ width, height });
  const differentPixels = pixelmatch(
    normalizedExpected.data,
    normalizedActual.data,
    diff.data,
    width,
    height,
    { threshold: 0.1, includeAA: false },
  );
  await writeFile(diffPath, PNG.sync.write(diff));
  return {
    differentPixels,
    differenceRatio: differentPixels / (width * height),
    width,
    height,
  };
}
