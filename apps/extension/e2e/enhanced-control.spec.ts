import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("requires trusted approval before a MAIN-world user script runs", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("ENHANCED_MAIN");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect.poll(() => extension.runStatuses()).toContain("paused");
  expect(
    await extension.page.locator("body").getAttribute("data-enhanced-by-web-assist"),
  ).toBeNull();

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel
    .getByRole("navigation", { name: `${PRODUCT_NAME} 导航` })
    .getByRole("button", { name: "任务" })
    .click();
  await expect(sidepanel.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await sidepanel.getByRole("button", { name: "批准并继续" }).click();

  await expect(extension.page.locator("body")).toHaveAttribute(
    "data-enhanced-by-web-assist",
    "true",
  );
  await expect(extension.page.getByText("增强脚本已完成")).toBeVisible();
});
