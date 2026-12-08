import { PRODUCT_NAME } from "@duoflow/brand";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("selecting an open page adds its visible text to the next agent request", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const otherPage = await extension.context.newPage();
  await otherPage.goto(`${providerServer.primaryUrl}/annotation-retry`);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("请总结关联页 @");
  await expect(extension.page.getByRole("listbox", { name: "选择关联页面" })).toBeVisible();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).press("Enter");
  await expect(
    extension.page.getByRole("button", { name: "移除关联页面：Annotation Retry E2E" }),
  ).toBeVisible();
  await extension.page.screenshot({ path: testInfo.outputPath("related-page-selected.png") });
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() =>
      providerServer.modelRequestBodies.some((entry) =>
        JSON.stringify(entry.body).includes("RETRY_PASSAGE_ONE"),
      ),
    )
    .toBe(true);
  await otherPage.close();
});

test("side panel associates two pages above the composer and sends both in one request", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const first = await extension.context.newPage();
  const second = await extension.context.newPage();
  const longTitlePage = await extension.context.newPage();
  const extraPage = await extension.context.newPage();
  await first.goto(`${providerServer.primaryUrl}/annotation-retry`);
  await second.goto(`${providerServer.primaryUrl}/reading-aid-cancel`);
  await longTitlePage.goto(`${providerServer.primaryUrl}/basic`);
  await longTitlePage.evaluate(() => {
    document.title = "当前项目的整体情况与设置页面 Side Panel 多人对话运行状态的详细说明";
  });
  await extraPage.goto(`${providerServer.primaryUrl}/basic`);
  await extraPage.evaluate(() => {
    document.title = "额外页面";
  });
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await isolateSidepanelEditorPort(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 360, height: 640 });
  const composer = panel.locator(".wa-composer");
  const input = composer.getByRole("combobox", { name: "给 Agent 的指令" });
  await input.fill("/");
  await expect(composer.getByRole("listbox", { name: "斜杠命令" })).toBeVisible();
  await composer.getByRole("button", { name: "关联其他页面" }).click();
  await expect(composer.getByRole("listbox", { name: "选择关联页面" })).toBeVisible();
  await expect(composer.getByRole("listbox", { name: "斜杠命令" })).toHaveCount(0);
  await composer.getByRole("button", { name: "关联其他页面" }).click();
  await input.fill("请对比 @");
  const relatedListId = await input.getAttribute("aria-controls");
  expect(relatedListId).toBeTruthy();
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await expect(composer.getByRole("listbox", { name: "选择关联页面" })).toHaveAttribute(
    "id",
    relatedListId ?? "",
  );
  const longOption = composer.getByRole("option", { name: /当前项目的整体情况/u });
  await expect(longOption).toBeVisible();
  await input.press("ArrowDown");
  const activeOptionId = await input.getAttribute("aria-activedescendant");
  expect(activeOptionId).toBeTruthy();
  await expect(composer.locator(`[id="${activeOptionId}"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const longTitleLayout = await longOption.locator("strong").evaluate((title) => ({
    clipped: title.scrollWidth > title.clientWidth,
    overflow: getComputedStyle(title).textOverflow,
  }));
  expect(longTitleLayout).toEqual({ clipped: true, overflow: "ellipsis" });
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-related-page-menu-360.png") });
  const contextMenu = composer.getByRole("listbox", { name: "选择关联页面" });
  const contextTrigger = composer.getByRole("button", { name: "关联其他页面" });
  await panel.locator(".wa-chat-header").click({ position: { x: 5, y: 5 } });
  await expect(contextMenu).toHaveCount(0);
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await contextTrigger.click();
  await expect(contextMenu).toBeVisible();
  await contextTrigger.click();
  await expect(contextMenu).toHaveCount(0);
  await contextTrigger.click();
  await panel.keyboard.press("Escape");
  await expect(contextMenu).toHaveCount(0);
  await contextTrigger.click();
  await composer.getByRole("option", { name: /Annotation Retry E2E/u }).click();
  await input.fill("请对比两个页面 @");
  await composer.getByRole("option", { name: /Reading Aid Cancel E2E/u }).click();
  const selected = composer.getByLabel("已关联页面");
  await expect(
    selected.getByRole("button", { name: "移除关联页面：Annotation Retry E2E" }),
  ).toBeVisible();
  await expect(
    selected.getByRole("button", { name: "移除关联页面：Reading Aid Cancel E2E" }),
  ).toBeVisible();
  await contextTrigger.click();
  await composer.getByRole("option", { name: /当前项目的整体情况/u }).click();
  await contextTrigger.click();
  await composer.getByRole("option", { name: /额外页面/u }).click();
  await expect(composer.getByText("最多关联 3 个页面")).toBeVisible();
  await selected
    .getByRole("button", {
      name: "移除关联页面：当前项目的整体情况与设置页面 Side Panel 多人对话运行状态的详细说明",
    })
    .click();
  await expect(composer.getByText("最多关联 3 个页面")).toHaveCount(0);
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-limit-cleared-360.png") });
  await contextTrigger.click();
  await composer.getByRole("option", { name: /额外页面/u }).click();
  await expect(selected.getByRole("button", { name: "移除关联页面：额外页面" })).toBeVisible();
  await selected.getByRole("button", { name: "移除关联页面：额外页面" }).click();
  const positions = await composer.evaluate((root) => {
    const selected = root.querySelector(".wa-composer-context-selected")?.getBoundingClientRect();
    const card = root.querySelector(".wa-composer-card")?.getBoundingClientRect();
    const textarea = root.querySelector(".wa-composer-card textarea")?.getBoundingClientRect();
    const toolbar = root.querySelector(".wa-composer-toolbar") as HTMLElement | null;
    return {
      selectedTop: selected?.top,
      selectedBottom: selected?.bottom,
      cardTop: card?.top,
      textareaTop: textarea?.top,
      overflow: toolbar ? toolbar.scrollWidth - toolbar.clientWidth : 99,
    };
  });
  expect(positions.selectedTop).toBeGreaterThanOrEqual(positions.cardTop ?? 0);
  expect(positions.selectedBottom).toBeLessThanOrEqual(positions.textareaTop ?? 0);
  expect(positions.overflow).toBeLessThanOrEqual(1);
  const idlePermissionWidth = await composer
    .getByRole("button", { name: "会话运行权限：跟随全局设置" })
    .evaluate((button) => button.getBoundingClientRect().width);
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-two-related-pages-360.png") });
  providerServer.agentResponder = () => ({ hold: true });
  await input.fill("请对比这两个页面");
  await composer.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() =>
      providerServer.modelRequestBodies.some((entry) => {
        const body = JSON.stringify(entry.body);
        return body.includes("RETRY_PASSAGE_ONE") && body.includes("CANCEL_READING_AID");
      }),
    )
    .toBe(true);
  await expect(composer).toHaveAttribute("data-task-state", "running");
  await expect(composer.getByRole("button", { name: "关联其他页面" })).toBeDisabled();
  await expect(composer.getByRole("button", { name: "会话运行权限：跟随全局设置" })).toBeVisible();
  const runningPermissionWidth = await composer
    .getByRole("button", { name: "会话运行权限：跟随全局设置" })
    .evaluate((button) => button.getBoundingClientRect().width);
  expect(runningPermissionWidth, `idle width: ${idlePermissionWidth}`).toBeCloseTo(
    idlePermissionWidth,
    0,
  );
  await panel.screenshot({
    path: testInfo.outputPath("sidepanel-running-toolbar-360.png"),
  });
  await panel.setViewportSize({ width: 320, height: 520 });
  expect(
    await composer
      .locator(".wa-composer-toolbar")
      .evaluate((toolbar) => toolbar.scrollWidth - toolbar.clientWidth),
  ).toBeLessThanOrEqual(1);
  await panel.screenshot({
    path: testInfo.outputPath("sidepanel-running-toolbar-320.png"),
  });
  await first.close();
  await second.close();
  await longTitlePage.close();
  await extraPage.close();
});
