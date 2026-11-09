import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

const reviewRoot = resolve(process.cwd(), "../../docs/reviews/fix-inpage-panel");

async function capture(page: import("@playwright/test").Page, name: string): Promise<void> {
  await mkdir(reviewRoot, { recursive: true });
  await page.screenshot({ path: resolve(reviewRoot, name), fullPage: false });
}

test("side panel uses a consistent unconfigured status and settings surface", async ({
  extension,
  providerServer,
}) => {
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  const status = sidepanel.locator(".wa-r9-run-state");
  await expect(status).toContainText("未连接模型");
  await expect(status).not.toContainText("就绪");
  await expect(status.locator("i")).toHaveCSS("background-color", "rgb(217, 119, 6)");
  await capture(sidepanel, "sidepanel-empty-400.png");

  await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
  await sidepanel.getByRole("menuitem", { name: "设置" }).click();
  await expect(sidepanel.locator(".wa-settings-sidepanel")).toBeVisible();
  await capture(sidepanel, "sidepanel-settings.png");
  await sidepanel.close();

  await extension.configureProvider(providerServer.primaryUrl);
  const configured = await extension.openExtensionPage("sidepanel.html");
  await expect(configured.locator(".wa-r9-template-list > button").first()).toBeVisible();
  await capture(configured, "sidepanel-empty-configured-400.png");
});

test("page panel shares R11 empty state, sized icons, and compact header actions", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.setViewportSize({ width: 400, height: 860 });
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = page.locator(".wa-page-panel");
  await expect(panel).toBeVisible();
  const template = panel.locator(".wa-r9-template-list > button").first();
  await expect(template).toBeVisible();
  await expect(template).toHaveCSS("display", "flex");
  const templateLayout = await template.evaluate((button) => {
    const icon = button.querySelector("svg");
    const label = button.querySelector("span");
    if (!icon || !label) throw new Error("Quick-start icon or label is missing");
    const iconBox = icon.getBoundingClientRect();
    const labelBox = label.getBoundingClientRect();
    return {
      gap: Number.parseFloat(getComputedStyle(button).columnGap),
      iconWidth: iconBox.width,
      separation: labelBox.left - iconBox.right,
    };
  });
  expect(templateLayout.iconWidth).toBe(16);
  expect(templateLayout.gap).toBeGreaterThanOrEqual(8);
  expect(templateLayout.separation).toBeGreaterThanOrEqual(templateLayout.gap);
  await capture(page, "page-empty-400.png");

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(template).toBeVisible();
  await capture(page, "page-empty-320.png");

  const header = panel.locator(".wa-chat-header");
  const iconButtons = header.locator("button");
  const iconMetrics = await iconButtons.evaluateAll((buttons) =>
    buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      const icon = button.querySelector("svg");
      const iconRect = icon?.getBoundingClientRect();
      return {
        name: button.getAttribute("aria-label"),
        width: rect.width,
        height: rect.height,
        iconWidth: iconRect?.width,
        iconHeight: iconRect?.height,
      };
    }),
  );
  expect(iconMetrics.length).toBeGreaterThan(0);
  for (const metric of iconMetrics) {
    expect(metric.width, metric.name ?? "header button").toBe(32);
    expect(metric.height, metric.name ?? "header button").toBe(32);
    if (metric.iconWidth !== undefined) {
      expect(metric.iconWidth, metric.name ?? "header icon").toBe(16);
      expect(metric.iconHeight, metric.name ?? "header icon").toBe(16);
    }
  }
  await capture(page, "page-header-320.png");
  const moreButton = header.getByRole("button", { name: "更多对话操作" });
  await moreButton.hover();
  const duplicateTooltip = await moreButton.evaluate((button) =>
    getComputedStyle(button, "::after").content,
  );
  expect(duplicateTooltip).toBe("none");
  await capture(page, "page-header-hover-320.png");

  await moreButton.click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: "更多操作" }).click();
  const markdown = menu.getByRole("menuitem", { name: "导出会话为 Markdown" });
  const json = menu.getByRole("menuitem", { name: "导出会话为 JSON" });
  const files = menu.getByRole("menuitem", { name: "打开文件工作区" });
  const compact = menu.getByRole("menuitem", { name: "压缩上下文" });
  await expect(markdown).toBeDisabled();
  await expect(json).toBeDisabled();
  await expect(files).toBeDisabled();
  await expect(compact).toBeDisabled();
  for (const item of [markdown, json, files, compact]) {
    await expect(item.locator("svg")).toHaveJSProperty("clientWidth", 16);
    await expect(item.locator("svg")).toHaveJSProperty("clientHeight", 16);
  }
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();

  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await page.getByRole("menuitem", { name: "打开设置" }).click();
  const pageSettings = page.getByRole("dialog", { name: "页面设置" });
  await expect(pageSettings).toBeVisible();
  await capture(page, "page-settings.png");
  await pageSettings.getByRole("button", { name: "关闭", exact: true }).click();

  await page.setViewportSize({ width: 1280, height: 900 });
  await panel.getByRole("button", { name: "最大化对话面板" }).click();
  await expect(panel).toHaveClass(/is-maximized/u);
  await capture(page, "page-maximized.png");

  await page.locator(".wa-chat-header").getByRole("button", { name: "最小化为迷你条" }).click();
  await expect(page.locator("[data-mini-hud]")).toBeVisible();
  await capture(page, "page-mini-hud.png");
});
