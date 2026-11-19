import { expect, test } from "./fixtures/extension";
import { textContrast } from "./helpers/text-contrast";

test("quick settings groups stay readable at narrow widths in both themes", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.getByRole("button", { name: "更多对话操作" }).click();
  await side.getByRole("menuitem", { name: "设置", exact: true }).click();
  const header = side.locator(".wa-set-top");
  const navigation = side.getByRole("navigation", { name: "设置分类" });
  const widths = [320, 360, 400];
  const categories = [
    ["模型与接口", "quick-model"],
    ["Agent 安全", "quick-agent"],
    ["快捷指令", "quick-commands"],
    ["自动化通用", "quick-chat"],
  ] as const;

  for (const scheme of ["light", "dark"] as const) {
    await side.emulateMedia({ colorScheme: scheme });
    for (const width of widths) {
      await side.setViewportSize({ width, height: 820 });
      for (const [label, section] of categories) {
        const category = navigation.getByRole("button", { name: label, exact: true });
        await category.click();
        const group = side.locator(`[data-settings-section="${section}"]`);
        await expect(group).toBeVisible();
        const frame = await group.boundingBox();
        if (!frame) throw new Error(`Missing settings group: ${label}`);
        expect(frame.x).toBeGreaterThanOrEqual(0);
        expect(frame.x + frame.width).toBeLessThanOrEqual(width);
        const ungrouped = group.locator(":is(button, input, select):not(.wa-set-group-box *)");
        await expect(ungrouped).toHaveCount(0);
        for (const description of await group.locator(".wa-set-row-desc:visible").all()) {
          const result = await textContrast(description);
          expect(result.ratio, result.text).toBeGreaterThanOrEqual(4.5);
        }
        await expect(
          header.getByRole("button", { name: "在新标签页打开完整设置" }),
        ).toBeInViewport();
        if (section === "quick-chat") {
          const help = group.getByRole("button", { name: "压缩后的历史显示说明" });
          const helpBox = await help.boundingBox();
          const labelBox = await group.locator('label[for="wa-history-display"]').boundingBox();
          if (!helpBox || !labelBox) throw new Error("Missing history preference help");
          expect(
            Math.abs(helpBox.y + helpBox.height / 2 - labelBox.y - labelBox.height / 2),
          ).toBeLessThanOrEqual(1);
          expect(helpBox.x).toBeGreaterThanOrEqual(labelBox.x + labelBox.width);
        }
        if (width === 360)
          await side.screenshot({ path: testInfo.outputPath(`${section}-${scheme}-360.png`) });
      }
    }
  }
});

test("keeps migrated advanced sections reachable at compact Options widths", async ({
  extension,
}, testInfo) => {
  test.setTimeout(90_000);
  const options = await extension.openExtensionPage("options.html");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  const navigation = options.getByRole("navigation", { name: "设置分类" });
  const sections = [
    ["通用与数据管理", '[data-settings-section="reflections"]'],
    ["通用与数据管理", '[data-settings-section="native-services"]'],
    ["斜杠指令与技能", '[data-settings-section="extensions"]'],
    ["斜杠指令与技能", '[data-settings-section="page-source-control"]'],
  ] as const;

  for (const scheme of ["light", "dark"] as const) {
    await options.emulateMedia({ colorScheme: scheme });
    for (const width of [320, 360, 600]) {
      await options.setViewportSize({ width, height: 900 });
      for (const [category, section] of sections) {
        await navigation.getByRole("button", { name: category, exact: true }).click();
        const target = options.locator(section);
        await target.scrollIntoViewIfNeeded();
        await expect(target).toBeVisible();
        expect(
          await target.evaluate((element) => element.scrollWidth - element.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      if (width === 360)
        await options.screenshot({ path: testInfo.outputPath(`options-advanced-${scheme}.png`) });
    }
  }
});
