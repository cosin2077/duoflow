import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { installVisualSeed } from "./helpers/r11-seed";
import { textContrast } from "./helpers/text-contrast";

for (const scheme of ["light", "dark"] as const) {
  test(`R11 badge text AA contrast ${scheme}`, async ({ extension, providerServer }, testInfo) => {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.bringToFront();
    const close = extension.page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}`, exact: true });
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
    // Task statuses live in the task view; visit it first, then the settings view.
    for (const selector of [".wa-r11-status.is-uncertain", ".wa-r11-status.is-completed"]) {
      await panel.getByRole("button", { name: "更多对话操作" }).click();
      await panel.getByRole("menuitem", { name: "任务", exact: true }).click();
      results.push(await textContrast(panel.locator(selector).first()));
      await panel.getByRole("button", { name: "返回对话" }).click();
    }
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
    // The side panel redesign drops the old section-heading status pill and the
    // field-status chip; the save footer badge is the status text that remains.
    results.push(await textContrast(panel.locator(".wa-save-footer").first()));
    if (scheme === "dark") {
      await panel
        .getByRole("navigation", { name: "设置分类" })
        .getByRole("button", { name: "自动化通用", exact: true })
        .click();
      results.push(await textContrast(panel.locator(".wa-set-row-desc:visible").first()));
    }
    // "返回工作台" closes the side panel page now, so reopen it before the next step.
    await panel.getByRole("button", { name: "返回工作台" }).click();
    await panel.reload();
    if (scheme === "dark") {
      await panel.getByRole("button", { name: "更多对话操作" }).click();
      await panel.getByRole("menuitem", { name: "页面源码", exact: true }).click();
      results.push(await textContrast(panel.locator(".wa-r11-resource-title small")));
    }
    await testInfo.attach(`contrast-${scheme}.json`, {
      body: JSON.stringify(results, null, 2),
      contentType: "application/json",
    });
    for (const result of results)
      expect(result.ratio, `${scheme}: ${result.text} ${result.color}`).toBeGreaterThanOrEqual(4.5);
  });
}
