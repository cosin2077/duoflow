import { expect, test } from "./fixtures/extension";

test("restores saved agent numeric fields after loading settings", async ({ extension }) => {
  const options = await extension.openExtensionPage("options.html");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  for (const [label, key, value] of [
    ["压缩超时（秒）", "compactTimeoutSec", 777],
    ["Auto Steering 连续上限", "autoSteeringMax", 9],
  ] as const) {
    const field = options.getByLabel(label, { exact: true });
    await field.fill(String(value));
    await field.blur();
    await expect
      .poll(
        async () =>
          (await extension.rpc<{ agent: Record<string, number> }>("settings.get", {})).agent[key],
      )
      .toBe(value);
    await options.reload();
    await expect(options.getByLabel(label, { exact: true })).toHaveValue(String(value));
  }
});

test("keeps page settings icons and fields visible from both entry points", async ({
  extension,
}, testInfo) => {
  const page = extension.page;
  for (const width of [1280, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await page.getByRole("button", { name: "打开 Web Assist", exact: true }).click();
    for (const entry of ["onboarding", "menu"]) {
      if (entry === "onboarding")
        await page.getByRole("button", { name: "连接模型", exact: true }).click();
      else {
        await page.getByRole("button", { name: "更多对话操作", exact: true }).click();
        await page.getByRole("menuitem", { name: "打开设置", exact: true }).click();
      }
      const dialog = page.getByRole("dialog", { name: "页面设置", exact: true });
      await expect(dialog).toBeVisible();
      const sizes = await dialog.locator("svg").evaluateAll((icons) =>
        icons.map((icon) => ({
          width: icon.getBoundingClientRect().width,
          height: icon.getBoundingClientRect().height,
        })),
      );
      expect(sizes.length).toBeGreaterThan(1);
      for (const size of sizes) {
        expect(size.width).toBeLessThanOrEqual(32);
        expect(size.height).toBeLessThanOrEqual(32);
      }
      await expect(
        dialog.getByRole("button", { name: "打开完整设置", exact: true }),
      ).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`page-settings-${entry}-${width}.png`) });
      await dialog.getByRole("button", { name: "关闭设置", exact: true }).click();
      const confirmation = page.getByRole("alertdialog", { name: "确认关闭设置" });
      if (await confirmation.isVisible())
        await confirmation.getByRole("button", { name: "不再提醒", exact: true }).click();
    }
  }
});

test("keeps the composer inside the page panel at desktop and narrow sizes", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = extension.page.getByRole("region", { name: "Web Assist 对话" });
  const editor = panel.getByRole("textbox", { name: "给 Agent 的指令" });
  for (const width of [1280, 360]) {
    await extension.page.setViewportSize({ width, height: 800 });
    await expect(editor).toBeVisible();
    await editor.fill("保留我的输入");
    await expect
      .poll(async () =>
        editor.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          const frame = node.closest(".wa-chat-shell")?.getBoundingClientRect();
          return bounds.bottom <= (frame?.bottom ?? 0) && bounds.bottom <= innerHeight;
        }),
      )
      .toBe(true);
    await extension.page.screenshot({ path: testInfo.outputPath(`composer-${width}.png`) });
  }
});

test("saves global settings from real controls and reveals AnySearch without a delete action", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ agent: { showAdvancedSettings: boolean } }>("settings.get", {}))
          .agent.showAdvancedSettings,
    )
    .toBe(true);
  const key = options.getByLabel("AnySearch API Key", { exact: true });
  await key.fill("fixture-search-key");
  await key.blur();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ services: { search: { apiKey: string } } }>("settings.get", {}))
          .services.search.apiKey,
    )
    .toBe("fixture-search-key");
  await options.getByRole("button", { name: "显示 AnySearch API Key" }).click();
  await expect(key).toHaveAttribute("type", "text");
  await expect(key).toHaveValue("fixture-search-key");
  await options.getByRole("button", { name: "隐藏 AnySearch API Key" }).click();
  await expect(options.getByRole("button", { name: "清除 AnySearch API Key" })).toHaveCount(0);
  const history = options.getByRole("combobox", { name: "压缩后的历史显示" });
  await history.click();
  await options.getByRole("option", { name: "完整历史", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ agent: { historyDisplayMode: string } }>("settings.get", {})).agent
          .historyDisplayMode,
    )
    .toBe("full");
  await options.reload();
  await expect(options.getByRole("combobox", { name: "压缩后的历史显示" })).toHaveText("完整历史");
  await expect(options.getByText("全局配置保存失败，请重试")).toHaveCount(0);
  await options.screenshot({ path: testInfo.outputPath("settings-controls.png") });
});

test("opens and dismisses every visible settings select without native menus or clipping", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  await expect(options.locator("select")).toHaveCount(0);
  const controls = options.getByRole("combobox");
  expect(await controls.count()).toBeGreaterThan(8);
  for (const width of [805, 400]) {
    await options.setViewportSize({ width, height: 900 });
    for (let index = 0; index < (await controls.count()); index += 1) {
      const control = controls.nth(index);
      if (!(await control.isVisible()) || (await control.isDisabled())) continue;
      expect(await control.evaluate((node) => getComputedStyle(node, "::after").display)).toBe(
        "none",
      );
      await control.click();
      const popup = options.getByRole("listbox");
      await expect(popup).toBeVisible();
      const bounds = await popup.boundingBox();
      if (!bounds) throw new Error("Dropdown has no layout bounds");
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
      await control.press("Escape");
      await expect(popup).toHaveCount(0);
      await expect(control).toBeFocused();
    }
    await options.getByRole("combobox", { name: "压缩后的历史显示" }).click();
    await options.screenshot({ path: testInfo.outputPath(`select-${width}.png`) });
    await options.keyboard.press("Escape");
  }
});

test("retains the side-panel page composer when switching settings and chat", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  // The harness renders sidepanel.html in a tab; native side-panel sender/RPC
  // behavior is covered separately by route tests, not by this layout check.
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 400, height: 800 });
  await extension.page.bringToFront();
  await sidepanel
    .getByRole("navigation", { name: "Web Assist 导航" })
    .getByRole("button", { name: "对话", exact: true })
    .click();
  const editor = sidepanel.getByRole("textbox", { name: "给 Agent 的指令" });
  await expect(editor).toBeEnabled();
  await editor.fill("切换设置后保留的草稿");
  await sidepanel
    .getByRole("navigation")
    .getByRole("button", { name: "设置", exact: true })
    .click();
  const close = sidepanel.getByRole("button", { name: "关闭设置", exact: true });
  await expect(close).toHaveCount(1);
  await close.click();
  await expect(editor).toHaveValue("切换设置后保留的草稿");
  await expect(editor).toBeInViewport();
  await sidepanel.screenshot({ path: testInfo.outputPath("sidepanel-composer.png") });
});
