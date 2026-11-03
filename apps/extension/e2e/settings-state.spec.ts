import { expect, test } from "./fixtures/extension";

test("uses two Escape steps, keeps the confirmation on top, and persists don't-remind across reload", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("button", { name: "更多对话操作" }).click();
  await extension.page.getByRole("menuitem", { name: "打开设置", exact: true }).click();
  const settings = extension.page.getByRole("dialog", { name: "页面设置" });
  await expect(settings).toBeVisible();
  const editor = settings.getByRole("combobox", { name: "历史消息显示" });
  await editor.focus();
  await editor.press("Escape");
  await expect(settings).toBeVisible();
  await expect(editor).not.toBeFocused();
  await extension.page.keyboard.press("Escape");
  const confirm = extension.page.getByRole("alertdialog", { name: "确认关闭设置" });
  await expect(confirm).toBeVisible();
  await extension.page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(settings).toBeVisible();
  await extension.page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "不再提醒" }).click();
  await expect(settings).toBeHidden();
  const saved = await extension.rpc<{ agent: { skipSettingsCloseConfirmation: boolean } }>(
    "settings.get",
    {},
  );
  expect(saved.agent.skipSettingsCloseConfirmation).toBe(true);
  await extension.page.reload();
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("button", { name: "更多对话操作" }).click();
  await extension.page.getByRole("menuitem", { name: "打开设置", exact: true }).click();
  await expect(settings).toBeVisible();
  await extension.page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  const options = await extension.openExtensionPage("options.html");
  try {
    await expect(options.getByRole("button", { name: "关闭设置" })).toBeVisible();
    const optionEditor = options.getByRole("textbox", { name: "全局用户指令" });
    await optionEditor.focus();
    await optionEditor.press("Escape");
    await expect(optionEditor).not.toBeFocused();
    const closed = options.waitForEvent("close");
    await options.keyboard.press("Escape").catch((error) => {
      // window.close on keydown can close the Page before Playwright sends keyup.
      if (!options.isClosed()) throw error;
    });
    await closed;
    // Same global preference is readable from another extension surface.
    expect(
      (
        await extension.rpc<{ agent: { skipSettingsCloseConfirmation: boolean } }>(
          "settings.get",
          {},
        )
      ).agent.skipSettingsCloseConfirmation,
    ).toBe(true);
  } finally {
    if (!options.isClosed()) await options.close();
  }
});
test("keeps long table folding across hiding the panel, explicit collapse and reload", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "LONG_TABLE_STATE"
      ? {
          content:
            "|Row|Value|\n|---|---|\n" +
            Array.from({ length: 60 }, (_, i) => `|${i}|${"content ".repeat(12)}|`).join("\n"),
        }
      : undefined;
  try {
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("LONG_TABLE_STATE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: "关闭 Web Assist" }).click();
    await expect.poll(async () => (await extension.runStatuses()).includes("completed")).toBe(true);
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    const collapse = extension.page.getByRole("button", { name: "收起长消息" });
    await expect(collapse).toBeVisible();
    await collapse.click();
    await expect(extension.page.getByRole("button", { name: "展开长消息" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await extension.page.reload();
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    const expand = extension.page.getByRole("button", { name: "展开长消息" });
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expand.click();
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(
      extension.page.getByRole("columnheader", { name: "Row", exact: true }),
    ).toBeVisible();
  } finally {
    delete providerServer.agentResponder;
  }
});
