import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

async function selectText(page: import("@playwright/test").Page, selector: string): Promise<void> {
  await page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Selection target is missing: ${selector}`);
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 3, y, { steps: 8 });
  await page.mouse.up();
}

test.beforeEach(async ({ extension, providerServer }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.page.waitForLoadState("domcontentloaded");
  const pageUrl = new URL("/basic", providerServer.primaryUrl).href;
  if (extension.page.url() !== pageUrl) {
    await extension.page.goto(pageUrl, { waitUntil: "domcontentloaded" });
  }
  await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
  await check();
});

test("selection toolbar stays above a host overlay and inside a narrow viewport", async ({
  extension,
  providerServer,
}, testInfo) => {
  expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  const page = extension.page;
  await page.route("**/selection-toolbar-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <style>
          body { margin: 0; font: 16px/1.4 sans-serif; }
          #selection { position: absolute; left: 16px; top: 640px; white-space: nowrap; }
        </style>
        <p id="selection">Select this toolbar passage</p>
        <script>
          document.addEventListener("pointerup", () => {
            setTimeout(() => {
              const overlay = document.createElement("div");
              overlay.id = "site-overlay";
              overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:transparent";
              document.body.append(overlay);
            }, 0);
          }, { once: true });
        </script>`,
    }),
  );
  await page.goto(`${providerServer.primaryUrl}/selection-toolbar-fixture`);
  await page.setViewportSize({ width: 360, height: 700 });
  await selectText(page, "#selection");

  const toolbar = page.getByRole("toolbar", { name: "选中文本：Select this toolbar passage" });
  await expect(toolbar).toBeVisible();
  await expect(page.locator("#site-overlay")).toBeVisible();
  expect(await toolbar.evaluate((element) => element.matches(":popover-open"))).toBe(true);
  const bounds = await toolbar.boundingBox();
  if (!bounds) throw new Error("Selection toolbar has no browser geometry");
  expect(bounds.x).toBeGreaterThanOrEqual(8);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(352);
  expect(bounds.y).toBeGreaterThanOrEqual(8);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(692);
  await page.screenshot({ path: testInfo.outputPath("selection-toolbar-top-layer.png") });

  await toolbar.getByRole("button", { name: "高亮", exact: true }).click();
  await expect(page.locator("mark[data-web-assist-annotation-v3]")).toBeVisible();
  await expect.poll(() => extension.annotations(page.url())).toHaveLength(1);
});

test("selection toolbar follows a selected range while the document scrolls", async ({
  extension,
  providerServer,
}, testInfo) => {
  expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  const page = extension.page;
  await page.route("**/selection-scroll-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <style>
          body { margin: 0; min-height: 1800px; font: 16px/1.4 sans-serif; }
          #selection { position: absolute; left: 24px; top: 520px; white-space: nowrap; }
        </style>
        <p id="selection">Keep this toolbar attached to the selected passage</p>`,
    }),
  );
  await page.goto(`${providerServer.primaryUrl}/selection-scroll-fixture`);
  await page.setViewportSize({ width: 800, height: 600 });
  await selectText(page, "#selection");

  const toolbar = page.getByRole("toolbar", {
    name: "选中文本：Keep this toolbar attached to the selected passage",
  });
  await expect(toolbar).toBeVisible();
  const initial = await toolbar.boundingBox();
  if (!initial) throw new Error("Selection toolbar has no initial browser geometry");

  await page.mouse.wheel(0, 200);

  await expect.poll(async () => (await toolbar.boundingBox())?.y).toBeLessThan(initial.y - 100);
  const selectionTop = await page.evaluate(
    () => window.getSelection()?.getRangeAt(0)?.getBoundingClientRect().top,
  );
  const moved = await toolbar.boundingBox();
  if (!moved || selectionTop === undefined)
    throw new Error("Scrolled selection geometry is missing");
  expect(moved.y + moved.height).toBeLessThanOrEqual(selectionTop);
  await page.screenshot({ path: testInfo.outputPath("selection-toolbar-after-scroll.png") });
});
