import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

async function selectText(page: import("@playwright/test").Page, selector: string): Promise<void> {
  await page.locator(".wa-fab").waitFor({ state: "attached" });
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Selection target is missing: ${selector}`);
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 1, y, { steps: 8 });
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
  await page.setViewportSize({ width: 320, height: 700 });
  await selectText(page, "#selection");

  const toolbar = page.getByRole("toolbar", { name: "选中文本：Select this toolbar passage" });
  await expect(toolbar).toBeVisible();
  await expect(page.locator("#site-overlay")).toBeVisible();
  expect(await toolbar.evaluate((element) => element.matches(":popover-open"))).toBe(true);
  const bounds = await toolbar.boundingBox();
  if (!bounds) throw new Error("Selection toolbar has no browser geometry");
  expect(bounds.x).toBeGreaterThanOrEqual(8);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(312);
  const buttons = toolbar.getByRole("button");
  await expect(buttons).toHaveCount(5);
  for (const button of await buttons.all()) {
    const rect = await button.boundingBox();
    expect(rect?.x).toBeGreaterThanOrEqual(8);
    expect((rect?.x ?? 320) + (rect?.width ?? 1)).toBeLessThanOrEqual(312);
  }
  expect(bounds.y).toBeGreaterThanOrEqual(8);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(692);
  await page.screenshot({ path: testInfo.outputPath("selection-toolbar-top-layer.png") });

  await toolbar.getByRole("button", { name: "高亮", exact: true }).click();
  await expect(page.locator("mark[data-web-assist-annotation-v3]")).toBeVisible();
  await expect.poll(() => extension.annotations(page.url())).toHaveLength(1);
  await expect(page.locator("mark[data-web-assist-highlight]")).toHaveCount(0);
});

test("enters the selection toolbar with Tab and dismisses it with Escape", async ({
  extension,
}) => {
  const { page } = extension;
  await selectText(page, "h1");
  const toolbar = page.getByRole("toolbar", { name: /选中文本/ });
  await expect(toolbar).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(toolbar.getByRole("button", { name: "高亮" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(toolbar.getByRole("button", { name: "注释" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toolbar).toBeHidden();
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

test("places the toolbar above the selection by default without covering adjacent text", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  await page.route("**/selection-above-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <style>
          body { margin: 0; font: 16px/24px sans-serif; }
          #selected, #next { position: absolute; left: 24px; height: 24px; white-space: nowrap; }
          #selected { top: 320px; }
          #next { top: 344px; }
        </style>
        <div id="selected">Select this text above the toolbar</div>
        <div id="next">Adjacent text line remains unobscured</div>`,
    }),
  );
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto(`${providerServer.primaryUrl}/selection-above-fixture`);
  await selectText(page, "#selected");
  const toolbar = page.locator(".wa-sel-bar");
  await expect(toolbar).toBeVisible();
  const selectedText = await page.evaluate(() => window.getSelection()?.toString());
  if (!selectedText) throw new Error("The fixture text was not selected");
  await expect(toolbar).toHaveAttribute("aria-label", `选中文本：${selectedText.slice(0, 80)}`);
  const adjacent = await page.evaluate(() => {
    const selection = window.getSelection()?.getRangeAt(0)?.getBoundingClientRect();
    const next = document.querySelector<HTMLElement>("#next")?.getBoundingClientRect();
    if (!selection || !next) throw new Error("Selection placement geometry is missing");
    return { selection, next };
  });
  const bar = await toolbar.boundingBox();
  if (!bar) throw new Error("Selection toolbar has no browser geometry");
  expect(bar.y + bar.height).toBeLessThanOrEqual(adjacent.selection.top - 8);
  expect(bar.y + bar.height).toBeLessThanOrEqual(adjacent.next.top);
  await page.screenshot({ path: testInfo.outputPath("selection-toolbar-above.png") });
});

test("flips below only when needed and leaves the selected row's next line clear", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  await page.route("**/selection-below-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <style>
          body { margin: 0; font: 16px/24px sans-serif; }
          #selected, #next { position: absolute; left: 24px; height: 24px; white-space: nowrap; }
          #selected { top: 8px; }
          #next { top: 32px; }
        </style>
        <div id="selected">Select this text near the top edge</div>
        <div id="next">Adjacent text line remains unobscured</div>`,
    }),
  );
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto(`${providerServer.primaryUrl}/selection-below-fixture`);
  await selectText(page, "#selected");
  const toolbar = page.locator(".wa-sel-bar");
  await expect(toolbar).toBeVisible();
  await expect(toolbar).toHaveAttribute(
    "aria-label",
    "选中文本：Select this text near the top edge",
  );
  const geometry = await page.evaluate(() => {
    const selection = window.getSelection()?.getRangeAt(0)?.getBoundingClientRect();
    const selected = document.querySelector<HTMLElement>("#selected");
    const next = document.querySelector<HTMLElement>("#next")?.getBoundingClientRect();
    if (!selection || !selected || !next)
      throw new Error("Selection placement geometry is missing");
    return {
      selection,
      next,
      lineHeight: Number.parseFloat(getComputedStyle(selected).lineHeight),
      viewportHeight: innerHeight,
    };
  });
  const bar = await toolbar.boundingBox();
  if (!bar) throw new Error("Selection toolbar has no browser geometry");
  expect(bar.y).toBeGreaterThanOrEqual(geometry.selection.bottom + geometry.lineHeight + 8);
  expect(bar.y).toBeGreaterThanOrEqual(geometry.next.bottom);
  expect(bar.y + bar.height).toBeLessThanOrEqual(geometry.viewportHeight - 12);
  await page.screenshot({ path: testInfo.outputPath("selection-toolbar-below.png") });
});

test("removes the selection toolbar when the page panel closes or maximizes", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  await page.route("**/selection-panel-cleanup-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <style>body { margin: 0; font: 16px/24px sans-serif; } #selection { margin: 240px 24px; width: max-content; }</style>
        <p id="selection">Selection toolbar must leave with the page panel</p>`,
    }),
  );
  await page.goto(`${providerServer.primaryUrl}/selection-panel-cleanup-fixture`);
  const launcher = page.getByRole("button", { name: "打开 Web Assist" });
  await expect(launcher).toBeVisible();
  await launcher.click();
  const panel = page.locator(".wa-page-panel");
  await expect(panel).toBeVisible();

  await selectText(page, "#selection");
  const toolbar = page.locator(".wa-sel-bar");
  await expect(toolbar).toBeVisible();
  await expect(panel.locator(".wa-selection-context-bar")).toContainText(
    "Selection toolbar must leave with the page panel",
  );

  await panel.getByRole("button", { name: "关闭 Web Assist" }).click();
  await expect(toolbar).toHaveCount(0);
  await expect(page.locator(".wa-selection-context-bar")).toHaveCount(0);
  await page.mouse.wheel(0, 80);
  await expect(toolbar).toHaveCount(0);

  await launcher.click();
  await expect(panel).toBeVisible();
  // Closing the panel clears its context, but the browser can retain the native
  // selection. Collapse it before dragging again so Chromium starts a fresh
  // selection rather than dragging the already-selected text.
  await page.locator("#selection").click();
  await selectText(page, "#selection");
  await expect(toolbar).toBeVisible();
  await panel.getByRole("button", { name: "最大化对话面板" }).click();
  await expect(panel).toHaveClass(/is-maximized/u);
  await expect(toolbar).toHaveCount(0);
  await expect(panel.locator(".wa-selection-context-bar")).toHaveCount(0);
});
