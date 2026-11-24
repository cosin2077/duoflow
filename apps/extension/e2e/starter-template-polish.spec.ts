import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("starter presets stay compact and the mini drag handle reorders deliberately", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await page.setViewportSize({ width: 320, height: 520 });
  const shell = page.locator(".wa-page-panel .wa-chat-shell");
  const chips = shell.locator(".wa-compact-starters > button");
  await expect(chips).toHaveCount(4);
  await expect(chips.first()).toBeVisible();
  await expect(shell.locator(".wa-r9-template-list")).toBeHidden();
  await expect(shell.locator(".wa-welcome-title-compact")).toBeVisible();
  await expect(shell.locator(".wa-welcome-title")).toBeHidden();
  await expect(shell.locator(".wa-welcome-hint-compact")).toBeVisible();
  await expect(shell.locator(".wa-r9-empty-hint")).toBeHidden();
  await expect.poll(async () => (await shell.boundingBox())?.x).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("starter-welcome-320x520.png") });
  const strip = shell.locator(".wa-compact-starters");
  expect(await strip.evaluate((node) => node.scrollWidth)).toBeGreaterThan(
    await strip.evaluate((node) => node.clientWidth),
  );
  await strip.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await expect(chips.last()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("starter-welcome-scrolled-320x520.png") });

  await strip.evaluate((node) => {
    node.scrollLeft = 0;
  });

  await page.setViewportSize({ width: 320, height: 320 });
  await expect(shell.locator(".wa-welcome-title-compact")).toBeVisible();
  await expect(shell.locator(".wa-welcome-hint-compact")).toBeHidden();
  await expect(shell.locator(".wa-r9-template-heading")).toBeHidden();
  await expect(chips.first()).toBeVisible();
  await expect(shell.locator(".wa-composer-card")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("starter-welcome-320x320.png") });
  await page.setViewportSize({ width: 320, height: 520 });

  await shell.getByRole("button", { name: "管理首屏预设模板" }).click();
  const dialog = page.getByRole("dialog", { name: "首屏预设模板" });
  await expect(dialog).toBeVisible();
  const heading = dialog.getByRole("heading", { name: "首屏预设模板" });
  expect(await heading.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe("none");
  const rows = dialog.locator(".wa-starter-row");
  const labelsBefore = await rows.allTextContents();
  const firstItem = dialog.locator(".wa-starter-item").first();
  await firstItem.hover();
  const grip = firstItem.getByRole("button", { name: /调整.*顺序/u });
  const gripBox = await grip.boundingBox();
  expect(gripBox?.width).toBeLessThanOrEqual(22);
  await grip.click();
  expect(await rows.allTextContents()).toEqual(labelsBefore);

  const start = await grip.boundingBox();
  const third = await dialog.locator(".wa-starter-item").nth(2).boundingBox();
  if (!start || !third) throw new Error("drag geometry unavailable");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(third.x + third.width / 2, third.y + third.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await rows.allTextContents())[2]).toBe(labelsBefore[0]);
  await expect(dialog.locator('[aria-live="polite"].wa-sr-only')).toContainText("已移至");
  await expect(dialog.locator('[aria-live="polite"].wa-sr-only')).toHaveCSS("position", "absolute");
  await page.screenshot({ path: testInfo.outputPath("starter-dialog-320x520.png") });
});

test("wider short panels show four presets in two compact columns", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await page.setViewportSize({ width: 720, height: 520 });
  await page.getByRole("button", { name: "最大化对话面板" }).click();
  const grid = page.locator(".wa-page-panel .wa-r9-template-list");
  await expect(grid.locator(":scope > button")).toHaveCount(4);
  await expect
    .poll(async () => {
      const columns = await grid.evaluate((node) => getComputedStyle(node).gridTemplateColumns);
      return columns.split(" ").length;
    })
    .toBe(2);
  await page.screenshot({ path: testInfo.outputPath("starter-welcome-720x520.png") });
});

test("a compact starter sends the same prompt as the full card", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: "快捷预设已执行" });
  const page = extension.page;
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await page.setViewportSize({ width: 320, height: 520 });
  const panel = page.locator(".wa-page-panel");
  await panel.locator(".wa-compact-starters").getByRole("button", { name: "总结当前页" }).click();
  await expect(panel.locator(".wa-message-assistant .wa-message-content")).toContainText(
    "快捷预设已执行",
  );
  await expect(panel.locator(".wa-compact-starters")).toHaveCount(0);
});

test("the floating page panel stops shrinking before the composer becomes cramped", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const panel = page.locator(".wa-page-panel");
  const handle = panel.locator('[data-edge="se"]');
  const bounds = await handle.boundingBox();
  if (!bounds) throw new Error("panel resize handle missing");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 1600, bounds.y - 1600, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const box = await panel.boundingBox();
      return box ? [Math.round(box.width), Math.round(box.height)] : null;
    })
    .toEqual([400, 600]);
  await expect(panel.locator(".wa-welcome-title")).toBeVisible();
  await expect(panel.locator(".wa-composer-card")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("page-panel-min-400x600.png") });
});
