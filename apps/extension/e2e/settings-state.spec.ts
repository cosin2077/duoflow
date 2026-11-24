import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("uses two Escape steps, keeps the confirmation on top when opted in, and persists don't-remind across reload", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const currentSettings = await extension.rpc<{ agent: Record<string, unknown> }>(
    "settings.get",
    {},
  );
  await extension.rpc("settings.agent.save", {
    settings: { ...currentSettings.agent, skipSettingsCloseConfirmation: false },
  });
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const opened = extension.context.waitForEvent("page");
  // Default 1280 viewport: the settings entry is a header button.
  await extension.page.getByRole("button", { name: "打开设置", exact: true }).click();
  const options = await opened;
  await expect(options).toHaveURL(/options\.html$/u);
  try {
    await expect(options.getByRole("button", { name: "关闭设置" })).toBeVisible();
    await options
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "斜杠指令与技能", exact: true })
      .click();
    await options.getByRole("checkbox", { name: "显示高级选项" }).check();
    const optionEditor = options.getByRole("textbox", { name: "全局用户指令" });
    await optionEditor.focus();
    await optionEditor.press("Escape");
    await expect(optionEditor).not.toBeFocused();
    await options.keyboard.press("Escape");
    const confirm = options.getByRole("alertdialog", { name: "确认关闭设置" });
    await expect(confirm).toBeVisible();
    await options.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await options.keyboard.press("Escape");
    const closed = options.waitForEvent("close");
    await confirm.getByRole("button", { name: "不再提醒" }).click();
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
test("starts new long tables expanded and persists an explicit collapse across reload", async ({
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
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("LONG_TABLE_STATE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
    await expect.poll(async () => (await extension.runStatuses()).includes("completed")).toBe(true);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const toggle = extension.page.locator(".wa-message-content-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const message = toggle.locator("..");
    await expect(message).not.toHaveClass(/is-collapsed/);
    await expect(
      extension.page.getByRole("columnheader", { name: "Row", exact: true }),
    ).toBeVisible();
    const collapse = extension.page.getByRole("button", { name: "收起", exact: true });
    await collapse.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(message).toHaveClass(/is-collapsed/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await extension.page.reload();
    // Reload restores the open panel from sessionStorage; the launcher is absent.
    const restored = extension.page.getByRole("dialog", { name: `${PRODUCT_NAME} 面板` });
    await expect(restored).toBeVisible();
    await expect(message).toHaveClass(/is-collapsed/);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(message).not.toHaveClass(/is-collapsed/);
    await expect(
      extension.page.getByRole("columnheader", { name: "Row", exact: true }),
    ).toBeVisible();
  } finally {
    delete providerServer.agentResponder;
  }
});
