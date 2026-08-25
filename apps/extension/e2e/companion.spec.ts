import { expect, test } from "./fixtures/extension";

test("keeps browser-only features available without Companion access", async ({ extension }) => {
  await expect(
    (await extension.worker()).evaluate(() =>
      chrome.permissions.contains({ permissions: ["nativeMessaging"] }),
    ),
  ).resolves.toBe(false);

  const options = await extension.openExtensionPage("options.html");
  const services = options.getByRole("region", { name: "服务与备份" });
  await services.getByText("Native Companion", { exact: true }).click();
  await expect(services.getByText("未连接", { exact: true })).toBeVisible();
  await expect(services.getByText("浏览器功能独立可用")).toBeVisible();
  await expect(services.getByRole("button", { name: "连接 Companion" })).toBeEnabled();
});

test("falls back to browser speech when Companion TTS is unavailable", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TTS_BROWSER");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect(extension.page.getByText("浏览器语音回退测试", { exact: false })).toBeVisible();
  const speakButton = extension.page.getByRole("button", { name: "朗读这条消息" });
  await speakButton.evaluate((button) => {
    if (!(button instanceof HTMLButtonElement)) throw new Error("Speak control is not a button");
    button.click();
  });
  await expect
    .poll(() => extension.page.evaluate(() => speechSynthesis.speaking || speechSynthesis.pending))
    .toBe(true);
  await expect(extension.page.locator(".wa-agent-error")).toHaveCount(0);
  await extension.page.evaluate(() => speechSynthesis.cancel());
});
