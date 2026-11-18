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
    // The four-tab side panel folds the old interaction/extension sections into
    // "自动化通用" and "快捷指令". The skills tab renders command descriptions via
    // `.wa-ref-command-list` rather than the group-row caption classes, so it needs
    // its own selector set; the models tab exposes field labels only (no captions).
    for (const [category, selector] of [
      [
        "Agent 安全",
        ".wa-set-row-desc:visible, .wa-capability-copy > span:visible, .wa-switch-line small:visible, .wa-toggle-row small:visible",
      ],
      [
        "自动化通用",
        ".wa-set-row-desc:visible, .wa-capability-copy > span:visible, .wa-switch-line small:visible, .wa-toggle-row small:visible",
      ],
      [
        "快捷指令",
        ".wa-ref-commands header p:visible, .wa-ref-command-list summary > span:visible",
      ],
    ] as const) {
      await panel
        .getByRole("navigation", { name: "设置分类" })
        .getByRole("button", { name: category, exact: true })
        .click();
      const descriptions = panel.locator(selector);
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
