import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test.use({ deviceScaleFactor: 2 });

const optionsTabs = [
  "Agent 安全护栏",
  "模型与 API 引擎",
  "斜杠指令与技能",
  "通用与数据管理",
] as const;
const sideTabs = ["模型与接口", "Agent 安全", "快捷指令", "自动化通用"] as const;
const optionsSections = ["capabilities", "provider", "slash-commands", "extension-state"] as const;
const sideSections = ["provider", "capabilities", "slash-commands", "extension-state"] as const;
const nav = (page: Page) => page.getByRole("navigation", { name: "设置分类" });

async function assertWidth(page: Page, selector: string) {
  expect(
    await page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1);
}

async function openSideSettings(page: Page) {
  await page.getByRole("button", { name: "更多对话操作" }).click();
  await page.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(page.getByRole("heading", { name: "快捷配置" })).toBeVisible();
}

test("reference settings render at the supplied sizes in both themes", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 1440, height: 1000 });
  await expect(nav(options).getByRole("button")).toHaveCount(4);
  await isolateSidepanelEditorPort(extension.page);
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 380, height: 820 });
  await openSideSettings(side);
  await expect(nav(side).getByRole("button")).toHaveCount(4);
  const openFullSettings = side.getByRole("button", { name: "在新标签页打开完整设置" });
  const [fullSettings] = await Promise.all([
    side.context().waitForEvent("page"),
    openFullSettings.click(),
  ]);
  await expect(fullSettings).toHaveURL(/options\.html\?focus=model$/);
  await expect(nav(fullSettings).getByRole("button", { name: optionsTabs[1] })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await fullSettings.close();

  for (const theme of ["dark", "light"] as const) {
    await options.emulateMedia({ colorScheme: theme });
    await side.emulateMedia({ colorScheme: theme });
    for (const [index, label] of optionsTabs.entries()) {
      await nav(options).getByRole("button", { name: label, exact: true }).click();
      await expect(
        options.locator(`[data-settings-section="${optionsSections[index]}"]`),
      ).toBeVisible();
      await assertWidth(options, ".wa-settings-options");
      await options.screenshot({
        path: testInfo.outputPath(`options-${theme}-${index + 1}.png`),
        animations: "disabled",
      });
    }
    for (const [index, label] of sideTabs.entries()) {
      await nav(side).getByRole("button", { name: label, exact: true }).click();
      await expect(side.locator(`[data-settings-section="${sideSections[index]}"]`)).toBeVisible();
      await assertWidth(side, ".wa-settings-sidepanel");
      await side.screenshot({
        path: testInfo.outputPath(`side-${theme}-${index + 1}.png`),
        animations: "disabled",
      });
    }
  }
  await options.setViewportSize({ width: 430, height: 820 });
  await options.emulateMedia({ colorScheme: "dark" });
  await nav(options).getByRole("button", { name: optionsTabs[0], exact: true }).click();
  await assertWidth(options, ".wa-settings-options");
  await options.screenshot({
    path: testInfo.outputPath("options-dark-430.png"),
    fullPage: true,
    animations: "disabled",
  });
  await side.setViewportSize({ width: 320, height: 590 });
  await nav(side).getByRole("button", { name: sideTabs[0], exact: true }).click();
  await assertWidth(side, ".wa-settings-sidepanel");
  await side.getByRole("slider", { name: "调整最大输出上限" }).scrollIntoViewIfNeeded();
  await expect(side.getByRole("slider", { name: "调整最大输出上限" })).toBeInViewport();
  await side.screenshot({
    path: testInfo.outputPath("side-light-320.png"),
    animations: "disabled",
  });
});

test("reference settings preserve provider edits and advanced links", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await nav(options).getByRole("button", { name: optionsTabs[1], exact: true }).click();
  const model = options.getByRole("textbox", { name: "主模型", exact: true });
  await model.fill("reference-layout-model");
  await model.press("Tab");
  await expect(options.locator(".wa-save-footer")).toHaveClass(/is-saved/);
  await options.reload();
  await nav(options).getByRole("button", { name: optionsTabs[1], exact: true }).click();
  await expect(model).toHaveValue("reference-layout-model");
  await options.goto(new URL("?focus=custom-tools", options.url()).href);
  await expect(options.locator("#wa-extension-tools")).toBeVisible();
});
