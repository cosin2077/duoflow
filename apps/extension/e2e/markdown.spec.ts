import { chromium } from "@playwright/test";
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
      await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
      await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("MARKDOWN_TABLE");
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      const region = extension.page.locator(".wa-table-scroll");
      await expect(region.locator("table")).toBeVisible();
      const cells = (selector: string, target: import("@playwright/test").Page) =>
        target.locator(`${selector} th, ${selector} td`).evaluateAll((items) =>
          items.map((item) => ({
            text: item.textContent,
            align: (item as HTMLElement).style.textAlign || "left",
          })),
        );
      expect(await cells(".wa-table-scroll", extension.page)).toEqual(
        await cells(".pc-table-scroll", page),
      );
      await expect.poll(() => extension.runStatuses()).toContain("completed");
      await region.focus();
      await expect(region).toBeFocused();
      const layout = await region.evaluate((element) => ({
        client: element.clientWidth,
        scroll: element.scrollWidth,
        page: element.ownerDocument.documentElement.scrollWidth,
        viewport: element.ownerDocument.defaultView?.innerWidth,
      }));
      expect(layout.scroll).toBeGreaterThan(layout.client);
      expect(layout.page).toBeLessThanOrEqual(layout.viewport ?? width);
      await region.press("ArrowRight");
      await expect.poll(() => region.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
      await extension.page.screenshot({ path: testInfo.outputPath(`markdown-${width}.png`) });
    } finally {
      await upstream.close();
      await browser.close();
    }
  });
}
