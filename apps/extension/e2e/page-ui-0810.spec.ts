import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("dismisses this document without stopping its task, keeps SPA hidden and restores after reload", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "PAGE_DISMISS_RUNNING" });
  try {
    const page = extension.page;
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("PAGE_DISMISS_RUNNING");
    await page.getByRole("button", { name: "发送指令" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("waiting_model");
    const dismissFromMenu = async () => {
      await page.getByRole("button", { name: "更多对话操作", exact: true }).click();
      await page.getByRole("menuitem", { name: `关闭本页 ${PRODUCT_NAME}`, exact: true }).click();
    };
    await dismissFromMenu();
    const confirmation = page.getByRole("alertdialog", { name: `关闭本页 ${PRODUCT_NAME}` });
    await expect(confirmation.getByRole("button", { name: "取消" })).toBeFocused();
    await confirmation.getByRole("button", { name: "取消" }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: `${PRODUCT_NAME} 面板` })).toBeVisible();
    await dismissFromMenu();
    await confirmation.getByRole("button", { name: "确认关闭本页" }).click();
    await expect(page.locator(".wa-page-root")).toBeHidden();
    await expect(page.locator("#webassist-agent-pointer")).toHaveCount(0);
    await expect.poll(() => extension.runStatuses()).toContain("waiting_model");
    expect(providerServer.streamCloses.get("PAGE_DISMISS_RUNNING") ?? 0).toBe(0);
    await page.getByRole("textbox", { name: "E2E input" }).fill("HOST_INTERACTIVE");
    await expect(page.getByRole("textbox", { name: "E2E input" })).toHaveValue("HOST_INTERACTIVE");
    await page.getByRole("button", { name: "Primary action" }).click();
    await page.keyboard.press("x");
    await expect(page.locator(".wa-page-root")).toBeHidden();
    await page.evaluate(() => {
      history.pushState({}, "", "/basic?soft-navigation=1");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page.locator(".wa-page-root")).toBeHidden();
    const other = await extension.context.newPage();
    try {
      await other.goto(`${providerServer.primaryUrl}/basic`);
      await expect(
        other.getByRole("button", { name: new RegExp(`打开 ${PRODUCT_NAME}`, "u") }),
      ).toBeVisible();
    } finally {
      await other.close();
    }
    await page.goto(`${providerServer.primaryUrl}/basic`);
    await expect(
      page.getByRole("button", { name: new RegExp(`打开 ${PRODUCT_NAME}`, "u") }),
    ).toBeVisible();
  } finally {
    delete providerServer.agentResponder;
  }
});

test("keeps the page-only hide action available by keyboard in the expanded header", async ({
  extension,
}, testInfo) => {
  const page = extension.page;
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await page.getByRole("button", { name: "最大化对话面板" }).click();
  const menu = page.getByRole("button", { name: "更多页面操作", exact: true });
  await menu.focus();
  await menu.press("ArrowDown");
  const hide = page.getByRole("menuitem", { name: `关闭本页 ${PRODUCT_NAME}`, exact: true });
  await expect(hide).toBeFocused();
  await hide.press("Enter");
  const dialog = page.getByRole("alertdialog", { name: `关闭本页 ${PRODUCT_NAME}` });
  await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("page-hide-confirmation-wide.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeFocused();
});

test("snaps the native FAB, preserves position, supports keyboard tools and stays within narrow viewports", async ({
  extension,
}, testInfo) => {
  const page = extension.page;
  const launcher = page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` });
  await expect(launcher).toBeVisible();
  const bounds = await launcher.boundingBox();
  if (!bounds) throw new Error("FAB bounds missing");
  expect(bounds.width).toBe(64);
  await page.mouse.move(bounds.x + 32, bounds.y + 32);
  await page.mouse.down();
  await page.mouse.move(110, 300, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(".wa-fab-anchor")).toHaveCSS("left", "24px");
  await expect(launcher).toHaveAttribute("aria-expanded", "false");
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ pageLayout: { launcher?: { x: number } } }>("settings.get", {}))
          .pageLayout.launcher?.x,
    )
    .toBe(24);
  await page.reload();
  await expect(page.locator(".wa-fab-anchor")).toHaveCSS("left", "24px");
  await launcher.focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "打开自定义工具设置" })).toBeFocused();
  const opened = extension.context.waitForEvent("page");
  await page.keyboard.press("Enter");
  const tools = await opened;
  await expect(tools).toHaveURL(/options\.html\?focus=custom-tools$/u);
  await tools.close();
  await page.bringToFront();
  await launcher.click();
  await page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
  await expect(launcher).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const narrow = await launcher.boundingBox();
  if (!narrow) throw new Error("Narrow FAB bounds missing");
  expect(narrow.x).toBeGreaterThanOrEqual(0);
  expect(narrow.x + narrow.width).toBeLessThanOrEqual(390);
  expect(narrow.y + narrow.height).toBeLessThanOrEqual(844);
  const toolsBounds = await page.getByRole("button", { name: "打开自定义工具设置" }).boundingBox();
  if (!toolsBounds) throw new Error("Narrow tools bounds missing");
  expect(toolsBounds.x + toolsBounds.width).toBeLessThanOrEqual(390);
  expect(toolsBounds.y).toBeGreaterThanOrEqual(0);
  await expect(page.locator(".af-c").first()).toHaveCSS("animation-name", "none");
  await page.screenshot({ path: testInfo.outputPath("native-fab-narrow.png") });
});

test("shows a pending interaction as paused attention, then clears it after trusted submit", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ messages }) =>
    messages.some((m) => m.role === "user" && String(m.content).includes('"requestId"'))
      ? { content: "ATTENTION_RESUMED" }
      : {
          name: "ask_user",
          args: {
            title: "待回复测试",
            fields: [{ id: "name", type: "text", label: "名称", required: true }],
          },
        };
  try {
    const page = extension.page;
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("ATTENTION_FORM");
    await page.getByRole("button", { name: "发送指令" }).click();
    const card = page.locator(".wa-user-input-card");
    await expect(card.getByRole("heading", { name: "待回复测试" })).toBeVisible();
    await expect(page.locator(".wa-fab-anchor")).toHaveAttribute("data-state", "paused");
    await expect(page.locator(".wa-fab-anchor")).toHaveAttribute("data-phase", "attention");
    await expect(page.locator(".wa-fab")).toHaveAttribute("aria-busy", "false");
    await page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
    await expect(page.locator(".af-pill")).toHaveText("等待你回复");
    await expect(page.locator(".af-pill")).toBeVisible();
    await page.getByRole("button", { name: new RegExp(`打开 ${PRODUCT_NAME}`, "u") }).click();
    await card.getByLabel("名称").fill("已填写");
    await card.getByRole("button", { name: "提交并继续" }).click();
    await expect(page.getByText("ATTENTION_RESUMED", { exact: true })).toBeVisible();
    await expect(page.locator(".wa-fab-anchor")).toHaveAttribute("data-phase", "idle");
  } finally {
    delete providerServer.agentResponder;
  }
});
