import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("message actions stay visible in page and side panel without hover", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "检查消息操作" ? { content: "这是用于检查消息操作的回复。" } : undefined;
  try {
    const page = extension.page;
    await page.setViewportSize({ width: 400, height: 700 });
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const pageShell = page.locator(".wa-page-panel .wa-chat-shell");
    await pageShell.getByRole("combobox", { name: "给 Agent 的指令" }).fill("检查消息操作");
    await pageShell.getByRole("button", { name: "发送指令" }).click();
    await expect(pageShell.locator(".wa-message-assistant .wa-message-actions")).toBeVisible();
    await expect(pageShell.locator(".wa-message-assistant .wa-message-speaker")).toHaveText(
      "Agent",
    );
    await assertActions(pageShell.locator(".wa-message-assistant .wa-message-actions"));
    await page.screenshot({ path: testInfo.outputPath("page-actions-400.png") });
    await page.setViewportSize({ width: 320, height: 700 });
    await assertActions(pageShell.locator(".wa-message-assistant .wa-message-actions"));
    await page.screenshot({ path: testInfo.outputPath("page-actions-320.png") });

    await isolateSidepanelEditorPort(page);
    const sidepanel = await extension.openExtensionPage("sidepanel.html");
    await sidepanel.setViewportSize({ width: 320, height: 700 });
    const sideShell = sidepanel.locator(".wa-chat-shell.is-sidepanel");
    await expect(sideShell.locator(".wa-message-assistant .wa-message-actions")).toBeVisible();
    await expect(sideShell.locator(".wa-message-assistant .wa-message-speaker")).toHaveText(
      "Agent",
    );
    await assertActions(sideShell.locator(".wa-message-assistant .wa-message-actions"));
    await sidepanel.screenshot({ path: testInfo.outputPath("sidepanel-actions-320.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await sidepanel.emulateMedia({ colorScheme: "dark" });
    await assertActions(pageShell.locator(".wa-message-assistant .wa-message-actions"));
    await assertActions(sideShell.locator(".wa-message-assistant .wa-message-actions"));
    await page.screenshot({ path: testInfo.outputPath("page-actions-dark-320.png") });
    await sidepanel.screenshot({ path: testInfo.outputPath("sidepanel-actions-dark-320.png") });
  } finally {
    delete providerServer.agentResponder;
  }
});

async function assertActions(actions: import("@playwright/test").Locator) {
  await expect(actions).toHaveCSS("opacity", "1");
  await expect(actions).toHaveCSS("visibility", "visible");
  for (const name of ["复制这条消息", "重新生成这条回复", "从这条消息分叉"])
    await expect(actions.getByRole("button", { name })).toBeVisible();
  const geometry = await actions.evaluate((element) => {
    const row = element.getBoundingClientRect();
    const buttons = [...element.querySelectorAll("button")].map((button) =>
      button.getBoundingClientRect(),
    );
    return {
      width: row.width,
      left: row.left,
      right: row.right,
      buttonsFit: buttons.every((button) => button.left >= row.left && button.right <= row.right),
    };
  });
  expect(geometry.buttonsFit).toBe(true);
  expect(geometry.width).toBeGreaterThan(0);
}
