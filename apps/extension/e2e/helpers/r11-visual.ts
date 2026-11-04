import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

export const reviewRoot = resolve(process.cwd(), "../../docs/reviews/r11-sidepanel-polish");

/** Exact-size references only: never rescale a design to conceal layout errors. */
export async function compareDesign(page: Page, name: string, round: string) {
  const directory = resolve(reviewRoot, round, name);
  await mkdir(directory, { recursive: true });
  await copyFile(
    resolve(process.env.R11_DESIGN_DIR ?? "/tmp/r9-design", `${name}.png`),
    resolve(directory, "design.png"),
  );
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve(directory, "real.png"), animations: "disabled" });
  const geometry = await page
    .locator(
      ".wa-conversation-list, .wa-conversation-row, .wa-conversation-item, .wa-action-popover, .wa-chat-header, .wa-composer-card",
    )
    .evaluateAll((elements) =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        return {
          className: element.className,
          rect: element.getBoundingClientRect().toJSON(),
          display: style.display,
          minHeight: style.minHeight,
          padding: style.padding,
          margin: style.margin,
          gap: style.gap,
          alignContent: style.alignContent,
          justifyContent: style.justifyContent,
          font: style.font,
        };
      }),
    );
  await writeFile(resolve(directory, "geometry.json"), JSON.stringify(geometry, null, 2));
  const design = PNG.sync.read(await readFile(resolve(directory, "design.png")));
  const real = PNG.sync.read(await readFile(resolve(directory, "real.png")));
  if (design.width !== real.width || design.height !== real.height)
    throw new Error(`Reference dimensions differ for ${name}`);
  const { width, height } = design;
  const diff = new PNG({ width, height });
  const changed = pixelmatch(design.data, real.data, diff.data, width, height, { threshold: 0.1 });
  const overlay = new PNG({ width, height });
  const pair = new PNG({ width: width * 2, height });
  for (let y = 0; y < height; y++) {
    design.data.copy(pair.data, y * width * 8, y * width * 4, (y + 1) * width * 4);
    real.data.copy(pair.data, y * width * 8 + width * 4, y * width * 4, (y + 1) * width * 4);
  }
  for (let i = 0; i < overlay.data.length; i++)
    overlay.data[i] = Math.round(((design.data[i] ?? 0) + (real.data[i] ?? 0)) / 2);
  await Promise.all([
    writeFile(resolve(directory, "diff.png"), PNG.sync.write(diff)),
    writeFile(resolve(directory, "overlay.png"), PNG.sync.write(overlay)),
    writeFile(resolve(directory, "side-by-side.png"), PNG.sync.write(pair)),
    writeFile(
      resolve(directory, "metrics.json"),
      JSON.stringify({ width, height, changed, ratio: changed / (width * height) }, null, 2),
    ),
  ]);
}

export async function captureWidths(
  page: Page,
  name: string,
  round: string,
  prepare?: () => Promise<void>,
) {
  const directory = resolve(reviewRoot, round, "responsive");
  await mkdir(directory, { recursive: true });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [320, 360, 400]) {
      await page.setViewportSize({ width, height: 820 });
      await prepare?.();
      await page.screenshot({
        path: resolve(directory, `${name}-${colorScheme}-${width}.png`),
        animations: "disabled",
      });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (overflow) throw new Error(`${name} overflows at ${width}/${colorScheme}`);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 400, height: 820 });
}
