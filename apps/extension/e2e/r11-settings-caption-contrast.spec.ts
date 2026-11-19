import { expect, test } from "./fixtures/extension";
import { textContrast } from "./helpers/text-contrast";

for (const scheme of ["light", "dark"] as const) {
  test(`R11 settings descriptions retain AA contrast in ${scheme}`, async ({
    extension,
  }, testInfo) => {
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 360, height: 900 });
    await panel.emulateMedia({ colorScheme: scheme });
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
    const results: Array<Awaited<ReturnType<typeof textContrast>> & { category: string }> = [];
    for (const category of ["模型与接口", "Agent 安全", "自动化通用", "快捷指令"]) {
      await panel
        .getByRole("navigation", { name: "设置分类" })
        .getByRole("button", { name: category, exact: true })
        .click();
      const descriptions = panel.locator(".wa-set-body .wa-set-row-desc:visible");
      expect(await descriptions.count(), `${category} captions`).toBeGreaterThan(0);
      for (const description of await descriptions.all()) {
        await description.scrollIntoViewIfNeeded();
        results.push({ category, ...(await textContrast(description)) });
      }
    }
    await testInfo.attach(`settings-caption-${scheme}.json`, {
      body: JSON.stringify(results, null, 2),
      contentType: "application/json",
    });
    for (const result of results)
      expect(result.ratio, `${scheme} ${result.category}: ${result.text}`).toBeGreaterThanOrEqual(
        4.5,
      );
  });
}
