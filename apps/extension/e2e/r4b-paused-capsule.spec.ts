import { PRODUCT_NAME } from "@web-assist/brand";
import type { SettingsSnapshot } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";

test("R4-B paused capsule enables the extension and offers undo", async ({ extension }) => {
  const settings = await extension.rpc<SettingsSnapshot>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...settings.agent, extensionEnabled: false },
  });

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 320, height: 820 });
  const nav = sidepanel.getByRole("navigation", { name: `${PRODUCT_NAME} 导航` });
  const capsule = nav.getByRole("button", { name: `${PRODUCT_NAME} 已暂停，点击开启` });

  await expect(capsule).toBeVisible();
  await expect(sidepanel.locator(".wa-extension-disabled-banner")).toHaveCount(0);
  const navWidth = await nav.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(navWidth.scrollWidth).toBeLessThanOrEqual(navWidth.clientWidth);

  await capsule.click();
  await expect(sidepanel.locator(".wa-page-toast")).toContainText(`${PRODUCT_NAME} 已开启`);
  await expect(sidepanel.getByRole("button", { name: "撤销" })).toBeVisible();
  await expect
    .poll(
      async () =>
        (await extension.rpc<SettingsSnapshot>("settings.get", {})).agent.extensionEnabled,
    )
    .toBe(true);

  await sidepanel.getByRole("button", { name: "撤销" }).click();
  await expect(sidepanel.locator(".wa-page-toast")).toContainText("已暂停");
  await expect(capsule).toBeVisible();
  await expect
    .poll(
      async () =>
        (await extension.rpc<SettingsSnapshot>("settings.get", {})).agent.extensionEnabled,
    )
    .toBe(false);
});
