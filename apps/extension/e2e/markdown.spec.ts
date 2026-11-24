import { PRODUCT_NAME } from "@web-assist/brand";
import { chromium, type Locator } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import { buildUpstreamInitScript, readUpstreamOracle } from "./oracle/upstream";

for (const width of [360, 1280]) {
  test(`renders the same safe table at ${width}px with keyboard scroll containment`, async ({
    extension,
    providerServer,
  }, testInfo) => {
    const oracle = await readUpstreamOracle();
    const browser = await chromium.launch({ headless: true, channel: "chromium" });
    const upstream = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await upstream.newPage();
      await page.addInitScript({
        content: buildUpstreamInitScript(oracle.source, {
          storage: {
            wa_settings: {
              apiBase: `${providerServer.primaryUrl}/v1`,
              apiKey: "fixture",
              model: "e2e-agent",
            },
          },
        }),
      });
      await page.goto(`${providerServer.primaryUrl}/basic`);
      await page.locator("#webassist-fab").click();
      await page.locator("#pc-input").fill("MARKDOWN_TABLE");
      await page.locator("#pc-send").click();
      await expect(page.locator(".pc-table-scroll table")).toBeVisible();
      await extension.configureProvider(providerServer.primaryUrl);
      await extension.page.setViewportSize({ width, height: 900 });
      await extension.page.goto(`${providerServer.primaryUrl}/basic`);
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      await extension.page
        .getByRole("combobox", { name: "给 Agent 的指令" })
        .fill("MARKDOWN_TABLE");
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      const region = extension.page.locator(".wa-table-scroll");
      await expect(region.locator("table")).toBeVisible();
      const cells = (target: Locator) =>
        target.locator("th, td").evaluateAll((items) =>
          items.map((item) => ({
            text: item.textContent,
            align: (item as HTMLElement).style.textAlign || "left",
          })),
        );
      expect(await cells(region)).toEqual(await cells(page.locator(".pc-table-scroll")));
      await expect.poll(() => extension.runStatuses()).toContain("completed");
      await region.focus();
      await expect(region).toBeFocused();
      const layout = await region.evaluate((element) => ({
        client: element.clientWidth,
        scroll: element.scrollWidth,
        page: element.ownerDocument.documentElement.scrollWidth,
        viewport: element.ownerDocument.defaultView?.innerWidth,
      }));
      // Long words wrap in a three-column table; a genuinely wide table must
      // still remain keyboard-scrollable within the panel.
      expect(layout.scroll).toBe(layout.client);
      expect(layout.page).toBeLessThanOrEqual(layout.viewport ?? width);
      await page.locator("#pc-input").fill("MARKDOWN_WIDE_TABLE");
      await page.locator("#pc-send").click();
      await expect(page.locator(".pc-table-scroll table")).toHaveCount(2);
      await extension.page
        .getByRole("combobox", { name: "给 Agent 的指令" })
        .fill("MARKDOWN_WIDE_TABLE");
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      const wideRegion = extension.page.locator(".wa-table-scroll").last();
      await expect(extension.page.locator(".wa-table-scroll table")).toHaveCount(2);
      expect(await cells(wideRegion)).toEqual(await cells(page.locator(".pc-table-scroll").last()));
      await wideRegion.focus();
      await expect(wideRegion).toBeFocused();
      const wideLayout = await wideRegion.evaluate((element) => ({
        client: element.clientWidth,
        scroll: element.scrollWidth,
        page: element.ownerDocument.documentElement.scrollWidth,
        viewport: element.ownerDocument.defaultView?.innerWidth,
      }));
      expect(wideLayout.scroll).toBeGreaterThan(wideLayout.client);
      expect(wideLayout.page).toBeLessThanOrEqual(wideLayout.viewport ?? width);
      await wideRegion.press("ArrowRight");
      await expect
        .poll(() => wideRegion.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);
      await extension.page.screenshot({ path: testInfo.outputPath(`markdown-${width}.png`) });
    } finally {
      await upstream.close();
      await browser.close();
    }
  });
}
