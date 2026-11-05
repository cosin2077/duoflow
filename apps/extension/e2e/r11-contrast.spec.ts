import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";
import { installVisualSeed } from "./helpers/r11-seed";
import { reviewRoot } from "./helpers/r11-visual";
import { textContrast } from "./helpers/text-contrast";

for (const scheme of ["light", "dark"] as const) {
  test(`R11 badge text AA contrast ${scheme}`, async ({ extension, providerServer }) => {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.bringToFront();
    const close = extension.page.getByRole("button", { name: "关闭 Web Assist", exact: true });
    if (await close.isVisible()) await close.click();
    const tabId = await (await extension.worker()).evaluate(
      async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
    );
    if (tabId === undefined) throw new Error("Missing host tab");
    await installVisualSeed(extension.context, tabId, true);
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 400, height: 820 });
    await panel.emulateMedia({ colorScheme: scheme });
    const results: Awaited<ReturnType<typeof textContrast>>[] = [];
    results.push(await textContrast(panel.locator(".wa-approval-badge")));
    for (const [label, selectors] of [
      ["任务", [".wa-r11-status.is-uncertain", ".wa-r11-status.is-completed"]],
      ["设置", [".wa-section-heading .wa-status-pill.is-ready", ".wa-set-field-status"]],
    ] as const) {
      await panel.getByRole("button", { name: "更多对话操作" }).click();
      await panel.getByRole("menuitem", { name: label, exact: true }).click();
      for (const selector of selectors)
        results.push(await textContrast(panel.locator(selector).first()));
      if (scheme === "dark" && label === "设置") {
        await panel
          .getByRole("navigation", { name: "设置分类" })
          .getByRole("button", { name: "交互", exact: true })
          .click();
        results.push(await textContrast(panel.locator(".wa-set-row-desc:visible").first()));
      }
      await panel.getByRole("button", { name: "返回对话" }).click();
    }
    if (scheme === "dark") {
      await panel.getByRole("button", { name: "更多对话操作" }).click();
      await panel.getByRole("menuitem", { name: "页面源码", exact: true }).click();
      results.push(await textContrast(panel.locator(".wa-r11-resource-title small")));
    }
    const directory = resolve(reviewRoot, "validation");
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, `contrast-${scheme}.json`),
      JSON.stringify(results, null, 2),
    );
    for (const result of results)
      expect(result.ratio, `${scheme}: ${result.text} ${result.color}`).toBeGreaterThanOrEqual(4.5);
  });
}
