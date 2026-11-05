import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";
import { reviewRoot } from "./helpers/r11-visual";
import { textContrast } from "./helpers/text-contrast";

for (const scheme of ["light", "dark"] as const) {
  test(`R11 settings descriptions retain AA contrast in ${scheme}`, async ({ extension }) => {
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 360, height: 900 });
    await panel.emulateMedia({ colorScheme: scheme });
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
    const results: Array<Awaited<ReturnType<typeof textContrast>> & { category: string }> = [];
    for (const category of ["Agent 与安全", "交互", "扩展"]) {
      await panel
        .getByRole("navigation", { name: "设置分类" })
        .getByRole("button", { name: category, exact: true })
        .click();
      const descriptions = panel.locator(
        ".wa-set-row-desc:visible, .wa-capability-copy > span:visible, .wa-switch-line small:visible, .wa-toggle-row small:visible",
      );
      expect(await descriptions.count()).toBeGreaterThan(0);
      for (const description of await descriptions.all()) {
        await description.scrollIntoViewIfNeeded();
        results.push({ category, ...(await textContrast(description)) });
      }
    }
    const directory = resolve(reviewRoot, "validation");
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, `settings-caption-${scheme}.json`),
      JSON.stringify(results, null, 2),
    );
    for (const result of results)
      expect(result.ratio, `${scheme} ${result.category}: ${result.text}`).toBeGreaterThanOrEqual(
        4.5,
      );
  });
}
