import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

export const reviewRoot = resolve(process.cwd(), "../../docs/reviews/r11-sidepanel-polish");

/** Exact-size references only: never rescale a design to conceal layout errors. */
export async function compareDesign(page: Page, name: string, round: string) {
  const directory = resolve(reviewRoot, round, name);
  await mkdir(directory, { recursive: true });
  const source = resolve(process.env.R11_DESIGN_DIR ?? "/tmp/r9-design", `${name}.png`);
  const reference = await access(source).then(
    () => source,
    () => resolve(reviewRoot, "baseline", name, "design.png"),
  );
  if (reference !== resolve(directory, "design.png"))
    await copyFile(reference, resolve(directory, "design.png"));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve(directory, "real.png"), animations: "disabled" });
  const geometry = await page
    .locator(
      ".wa-conversation-list, .wa-conversation-row, .wa-conversation-item, .wa-action-popover, .wa-chat-header, .wa-composer-card, .wa-message, .wa-message-bubble, .wa-message-shot-box, .wa-execution-trace, .wa-execution-trace-body, .wa-message-actions",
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
  if (name === "C-settings") {
    const fields = await page
      .locator(".wa-provider-form input, .wa-set-body, .wa-provider-form .wa-set-group")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const style = getComputedStyle(element);
          const root = element.getRootNode();
          const styles = root instanceof ShadowRoot ? [...root.querySelectorAll("style")] : [];
          const matching = styles.flatMap((sheet) =>
            [...(sheet.sheet?.cssRules ?? [])].flatMap((rule) => {
              if (!(rule instanceof CSSStyleRule)) return [];
              try {
                return element.matches(rule.selectorText) &&
                  (rule.style.background || rule.style.backgroundColor || rule.style.display)
                  ? [rule.cssText]
                  : [];
              } catch {
                return [];
              }
            }),
          );
          return {
            tag: element.tagName,
            className: element.className,
            id: element.id,
            hidden: element.hasAttribute("hidden"),
            background: style.backgroundColor,
            display: style.display,
            rect: element.getBoundingClientRect().toJSON(),
            matching,
          };
        }),
      );
    await writeFile(resolve(directory, "settings-geometry.json"), JSON.stringify(fields, null, 2));
  }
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
      if (name.startsWith("C-settings")) {
        await expect
          .poll(() =>
            page.locator('.wa-set-tabs [aria-current="page"]').evaluate((element) => {
              const rect = element.getBoundingClientRect();
              const parent = element.parentElement?.getBoundingClientRect();
              return Boolean(
                parent && rect.left >= parent.left - 1 && rect.right <= parent.right + 1,
              );
            }),
          )
          .toBe(true);
      }
      if (name === "C-settings-interaction") {
        const labelHeights = await page
          .locator(".wa-r11-quick-row > span")
          .evaluateAll((elements) =>
            elements.map((element) => element.getBoundingClientRect().height),
          );
        expect(labelHeights).toHaveLength(3);
        for (const height of labelHeights) expect(height).toBeLessThanOrEqual(24);
      }
      await page.locator(".wa-page-toast.is-leaving").first().waitFor({ state: "hidden" });
      await page.screenshot({
        path: resolve(directory, `${name}-${colorScheme}-${width}.png`),
        animations: "disabled",
      });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (overflow) throw new Error(`${name} overflows at ${width}/${colorScheme}`);
      await page.locator(".wa-page-toast.is-leaving").first().waitFor({ state: "hidden" });
      const clippedControls = await page
        .locator("button:visible, input:visible, textarea:visible")
        .evaluateAll((elements) =>
          elements.flatMap((element) => {
            const rect = element.getBoundingClientRect();
            if (rect.left >= -1 && rect.right <= innerWidth + 1) return [];
            for (let parent = element.parentElement; parent; parent = parent.parentElement) {
              if (["auto", "scroll"].includes(getComputedStyle(parent).overflowX)) return [];
            }
            return [
              {
                name: element.getAttribute("aria-label") ?? element.textContent?.trim(),
                left: rect.left,
                right: rect.right,
              },
            ];
          }),
        );
      if (clippedControls.length)
        throw new Error(
          `${name} clipped controls at ${width}/${colorScheme}: ${JSON.stringify(clippedControls)}`,
        );
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 400, height: 820 });
}

export async function inspectKeyboard(page: Page, name: string, round: string) {
  const directory = resolve(reviewRoot, round, "interaction");
  await mkdir(directory, { recursive: true });
  const focusOrder = [];
  for (let index = 0; index < 12; index++) {
    await page.keyboard.press("Tab");
    focusOrder.push(
      await page.evaluate(() => {
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (!(active instanceof HTMLElement)) return null;
        const style = getComputedStyle(active);
        return {
          tag: active.tagName,
          name: active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 80),
          rect: active.getBoundingClientRect().toJSON(),
          outline: style.outline,
          shadow: style.boxShadow,
        };
      }),
    );
  }
  await writeFile(
    resolve(directory, `${name}-tab-order.json`),
    JSON.stringify(focusOrder, null, 2),
  );
  await page.screenshot({
    path: resolve(directory, `${name}-keyboard-focus.png`),
    animations: "disabled",
  });
}
