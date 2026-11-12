import type { Page, TestInfo } from "@playwright/test";
import type { ExtensionHarness } from "./fixtures/extension";
import { expect, test } from "./fixtures/extension";

async function exerciseSearchSettings(extension: ExtensionHarness, page: Page, testInfo: TestInfo) {
  if (page.url().includes("sidepanel.html")) {
    const group = page.getByRole("region", { name: "联网搜索" });
    const control = group.getByRole("combobox", { name: "搜索服务" });
    for (const provider of ["Tavily", "Brave", "AnySearch", "SearXNG"]) {
      await control.click();
      await page.getByRole("option", { name: provider, exact: true }).click();
      await expect(control).toHaveText(provider);
      const bounds = await control.boundingBox();
      if (!bounds) throw new Error("Search provider selector missing");
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    }
    await expect(group.getByRole("textbox", { name: "SearXNG 地址" })).toBeVisible();
    await group.screenshot({ path: testInfo.outputPath("search-sidepanel.png") });
    return;
  }
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型", exact: true })
    .click();
  const group = page.getByRole("group", { name: "联网搜索" });
  await group
    .getByRole("radiogroup", { name: "搜索服务" })
    .locator("label")
    .filter({ hasText: "AnySearch" })
    .click();
  const choices = group.locator(".wa-search-protocol[role='radiogroup']");
  const endpoint = group.getByText("默认 https://api.anysearch.com/v1/search");
  const secret = group.locator(".wa-secret-textarea");
  const actions = group.locator(".wa-provider-actions");
  const testButton = group.getByRole("button", { name: "测试搜索" });
  const description = group.locator(".wa-search-description");
  const keyFeedback = group.locator(".wa-search-key-feedback");
  const boxes = await Promise.all(
    [choices, endpoint, secret, keyFeedback, actions, testButton, description].map((locator) =>
      locator.boundingBox(),
    ),
  );
  if (boxes.some((box) => box === null)) throw new Error("Search controls are missing");
  const [choicesBox, endpointBox, secretBox, feedbackBox, actionsBox, buttonBox, descriptionBox] =
    boxes;
  if (
    !choicesBox ||
    !endpointBox ||
    !secretBox ||
    !feedbackBox ||
    !actionsBox ||
    !buttonBox ||
    !descriptionBox
  )
    throw new Error("Search controls are missing");
  expect(endpointBox.y).toBeGreaterThanOrEqual(choicesBox.y + choicesBox.height - 1);
  expect(secretBox.y).toBeGreaterThanOrEqual(endpointBox.y + endpointBox.height - 1);
  expect(feedbackBox.y).toBeGreaterThanOrEqual(secretBox.y + secretBox.height - 1);
  expect(buttonBox.y).toBeGreaterThanOrEqual(feedbackBox.y + feedbackBox.height - 1);
  expect(Math.abs(buttonBox.x - actionsBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(buttonBox.x - secretBox.x)).toBeLessThanOrEqual(1);
  if ((page.viewportSize()?.width ?? 0) >= 1200) {
    expect(descriptionBox.x + descriptionBox.width).toBeLessThanOrEqual(choicesBox.x);
  } else {
    expect(descriptionBox.y + descriptionBox.height).toBeLessThanOrEqual(choicesBox.y);
  }
  expect(buttonBox.width).toBeGreaterThanOrEqual(60);
  expect(buttonBox.width).toBeLessThan(actionsBox.width);
  expect(buttonBox.height).toBeGreaterThanOrEqual(32);
  await group.screenshot({ path: testInfo.outputPath("search-options.png") });
  for (const provider of ["Tavily", "Brave", "AnySearch", "SearXNG"] as const) {
    const option = group
      .getByRole("radiogroup", { name: "搜索服务" })
      .locator("label")
      .filter({ hasText: provider });
    await option.click();
    await expect(group.getByRole("radio", { name: provider })).toBeChecked();
    await expect
      .poll(async () => {
        const settings = await extension.rpc<{ services: { search: { provider: string } } }>(
          "settings.get",
          {},
        );
        return settings.services.search.provider;
      })
      .toBe(provider.toLowerCase());
  }
  await expect(group.getByRole("textbox", { name: "SearXNG 地址" })).toBeVisible();
  await expect(page.getByText("全局配置保存失败，请重试")).toHaveCount(0);
}

test("keeps search provider controls readable and non-overlapping at every options width", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  try {
    for (const width of [360, 805, 1280]) {
      await options.setViewportSize({ width, height: 900 });
      await exerciseSearchSettings(extension, options, testInfo);
    }
  } finally {
    await options.close();
  }
});

test("keeps search provider controls readable in the narrow side panel", async ({
  extension,
}, testInfo) => {
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel.setViewportSize({ width: 340, height: 900 });
    await sidepanel.bringToFront();
    await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
    await sidepanel.getByRole("menuitem", { name: "设置", exact: true }).click();
    await sidepanel
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "模型", exact: true })
      .click();
    await exerciseSearchSettings(extension, sidepanel, testInfo);
  } finally {
    await sidepanel.close();
  }
});
