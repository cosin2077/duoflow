import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("standalone and side panel settings use the new responsive layout", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 1440, height: 900 });
  const optionsWidth = await options
    .locator(".wa-settings-options > .wa-settings-card")
    .evaluate((node) => node.getBoundingClientRect().width);
  expect(optionsWidth).toBeLessThanOrEqual(860);
  await expect(options.getByRole("navigation", { name: "设置分类" })).toBeVisible();
  await expect(options.getByRole("group", { name: "设置布局密度" })).toHaveCount(0);
  await expect(options.getByLabel("当前配置摘要")).toBeVisible();
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "Agent 与安全" })
    .click();
  const presets = options.getByRole("group", { name: "工具执行模式" });
  await expect(presets.getByRole("button", { name: "按需确认" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await options.screenshot({ path: testInfo.outputPath("options-agent-1440.png") });
  await presets.getByRole("button", { name: "只读" }).click();
  await expect(presets.getByRole("button", { name: "只读" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(options.getByLabel("当前配置摘要")).toContainText("只读");
  await options.setViewportSize({ width: 390, height: 800 });
  await expect(options.getByLabel("当前配置摘要")).toBeHidden();
  await expect(options.locator(".wa-settings-options")).toHaveJSProperty("scrollWidth", 390);
  await options.screenshot({ path: testInfo.outputPath("options-agent-390.png") });
  await options.emulateMedia({ colorScheme: "dark" });
  await presets.getByRole("button", { name: "只读" }).evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
  });
  await options.screenshot({ path: testInfo.outputPath("options-agent-dark-390.png") });
  await options.emulateMedia({ colorScheme: "light" });

  await isolateSidepanelEditorPort(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 340, height: 760 });
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  const sideSettings = panel.locator(".wa-settings-sidepanel");
  await expect(sideSettings.getByRole("heading", { name: "快捷配置" })).toBeVisible();
  await expect(sideSettings.getByRole("button", { name: "在新标签页打开完整设置" })).toBeVisible();
  await expect(sideSettings.getByRole("status")).toContainText(/自动保存|已保存/u);
  const tabs = sideSettings.getByRole("navigation", { name: "设置分类" });
  await expect(tabs.getByRole("button", { name: "模型" })).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-model-340.png") });
  await tabs.getByRole("button", { name: "Agent 与安全" }).click();
  const executionModes = sideSettings.getByRole("group", { name: "工具执行模式" });
  await expect(executionModes).toBeVisible();
  await expect(executionModes.getByRole("button")).toHaveCount(3);
  await expect(executionModes.getByRole("button", { name: "只读" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(sideSettings.locator(".wa-sidepanel-execution-help")).toContainText(
    "仅读取页面并回答，不执行页面写入或代码工具。",
  );
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-agent-340.png") });
  await panel.setViewportSize({ width: 440, height: 760 });
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-agent-440.png") });
  for (const category of ["交互", "扩展", "任务", "备份"]) {
    await tabs.getByRole("button", { name: category, exact: true }).click();
    await expect(
      sideSettings.locator(".wa-set-body:not([hidden]) .wa-settings-flow"),
    ).toBeVisible();
  }
  await tabs.getByRole("button", { name: "Agent 与安全" }).click();
  await panel.emulateMedia({ colorScheme: "dark" });
  await expect(sideSettings.getByRole("button", { name: "在新标签页打开完整设置" })).toHaveCSS(
    "color",
    "rgb(177, 165, 255)",
  );
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-agent-dark-440.png") });
  const overflow = await sideSettings.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
