import type { Page } from "@playwright/test";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";

type SaveGateWindow = Window & { __settingsSaveQueue?: Array<(fail: boolean) => void> };

async function holdAgentSaves(panel: Page) {
  await panel.evaluate(() => {
    const queue: Array<(fail: boolean) => void> = [];
    (window as SaveGateWindow).__settingsSaveQueue = queue;
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = ((request: { method?: string }) => {
      if (request?.method !== "settings.agent.save") return send(request);
      return new Promise((resolve, reject) => {
        queue.push((fail) => {
          if (fail) reject(new Error("Injected settings save failure"));
          else void send(request).then(resolve, reject);
        });
      });
    }) as typeof chrome.runtime.sendMessage;
  });
}

async function settleSave(panel: Page, fail = false) {
  await panel.evaluate((shouldFail) => {
    const settle = (window as SaveGateWindow).__settingsSaveQueue?.shift();
    if (!settle) throw new Error("No pending settings save to settle");
    settle(shouldFail);
  }, fail);
}

async function openSettings(panel: Page) {
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(panel.getByRole("navigation", { name: "设置分类" })).toBeVisible();
  await panel.getByRole("button", { name: "自动化通用", exact: true }).click();
}

async function settingsPanel(extension: ExtensionHarness) {
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 360, height: 820 });
  await openSettings(panel);
  await holdAgentSaves(panel);
  return panel;
}

test("return to the workbench waits for storage and requires explicit confirmation", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await settingsPanel(extension);
  await panel.getByRole("switch", { name: "启用 DuoFlow" }).click();
  await expect(panel.getByRole("status")).toHaveText("正在保存");
  await panel.getByRole("button", { name: "返回工作台" }).click();
  const dialog = panel.getByRole("alertdialog", { name: "确认关闭设置" });
  const confirm = dialog.getByRole("button", { name: "确认关闭", exact: true });
  await expect(confirm).toBeDisabled();
  await expect(dialog).toContainText("保存完成后可确认关闭");
  await panel.screenshot({ path: testInfo.outputPath("return-pending-360.png") });
  await settleSave(panel);
  await expect(confirm).toBeEnabled();
  await expect(dialog).toBeVisible();
  await confirm.click();
  await expect(panel.getByRole("navigation", { name: "设置分类" })).toBeHidden();
  await openSettings(panel);
  await expect(panel.getByRole("switch", { name: "启用 DuoFlow" })).not.toBeChecked();
  expect(
    (await extension.rpc<{ agent: { extensionEnabled: boolean } }>("settings.get", {})).agent
      .extensionEnabled,
  ).toBe(false);
});

test("a failed save cannot enable the return confirmation while another save is pending", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await settingsPanel(extension);
  await panel.emulateMedia({ colorScheme: "dark" });
  const enableToggle = panel.getByRole("switch", { name: "启用 DuoFlow" });
  await enableToggle.click();
  await enableToggle.click();
  await panel.getByRole("button", { name: "返回工作台" }).click();
  const dialog = panel.getByRole("alertdialog", { name: "确认关闭设置" });
  const confirm = dialog.getByRole("button", { name: "确认关闭", exact: true });
  await expect(confirm).toBeDisabled();
  await settleSave(panel, true);
  await expect(panel.getByRole("status")).toHaveText("保存失败");
  await expect(confirm).toBeDisabled();
  await settleSave(panel);
  await expect(confirm).toBeEnabled();
  await expect(dialog).toContainText("未保存的更改会在关闭时丢弃");
  await expect(dialog.getByRole("button", { name: "不再提醒" })).toBeDisabled();
  await panel.screenshot({ path: testInfo.outputPath("return-unsaved-dark-360.png") });
  await confirm.click();
  await expect(panel.getByRole("navigation", { name: "设置分类" })).toBeHidden();
});
