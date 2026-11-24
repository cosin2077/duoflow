import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("composer and permission menu follow the reference at wide and narrow sizes", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await page.setViewportSize({ width: 720, height: 520 });
  await page.getByRole("button", { name: "最大化对话面板" }).click();
  const panel = page.locator(".wa-page-panel");
  const composer = panel.locator(".wa-composer");
  await expect(composer.getByText("@关联页面")).toBeVisible();
  const permissionTrigger = composer.getByRole("button", { name: /会话运行权限/u });
  await expect(permissionTrigger).toBeVisible();
  await expect(permissionTrigger.locator(".lucide-settings")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("composer-720x520.png") });
  await permissionTrigger.click();
  const menu = page.getByRole("menuitemradio", { name: "跟随全局设置" });
  await expect(menu.getByText("使用插件设置中的运行权限")).toBeVisible();
  await menu.evaluate(async (node) => {
    await Promise.all(
      node
        .closest(".wa-action-popover")
        ?.getAnimations()
        .map((animation) => animation.finished.catch(() => {})) ?? [],
    );
  });
  await page.screenshot({ path: testInfo.outputPath("composer-permission-menu-720x520.png") });
  await page.getByRole("menuitemradio", { name: "只读" }).click();
  await expect(permissionTrigger).toHaveAttribute("aria-label", "会话运行权限：只读");
  await expect(permissionTrigger.locator(".lucide-eye")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("composer-permission-read-only-720x520.png") });
  await permissionTrigger.click();
  await page.getByRole("menuitemradio", { name: "自动执行" }).click();
  await expect(permissionTrigger.locator(".lucide-zap")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 320, height: 520 });
  await expect(composer.locator(".wa-composer-page-context")).toBeVisible();
  const toolbar = composer.locator(".wa-composer-toolbar");
  expect(await toolbar.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
    1,
  );
  await page.screenshot({ path: testInfo.outputPath("composer-320x520.png") });

  await isolateSidepanelEditorPort(page);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 320, height: 520 });
  const sideComposer = sidepanel.locator(".wa-composer");
  await expect(sideComposer.locator(".wa-composer-card")).toBeVisible();
  await sidepanel.screenshot({ path: testInfo.outputPath("sidepanel-composer-320x520.png") });
  await sideComposer.getByRole("button", { name: /会话运行权限/u }).click();
  const sideMenu = sidepanel.locator(".wa-action-popover:has(.wa-permission-item)");
  await expect(sideMenu).toBeVisible();
  const menuBounds = await sideMenu.boundingBox();
  if (!menuBounds) throw new Error("side panel permission menu missing");
  expect(menuBounds.x).toBeGreaterThanOrEqual(0);
  expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(320);
  await sidepanel.screenshot({
    path: testInfo.outputPath("sidepanel-permission-menu-320x520.png"),
  });
});
