import { expect, test } from "./fixtures/extension";

test("restores saved agent numeric fields after loading settings", async ({ extension }) => {
  const options = await extension.openExtensionPage("options.html");
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型与 API 引擎", exact: true })
    .click();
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
    await options
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "模型与 API 引擎", exact: true })
      .click();
    await expect(options.getByLabel(label, { exact: true })).toHaveValue(String(value));
  }
});

test("opens Options directly from Page Chat at desktop and narrow sizes", async ({
  extension,
}, testInfo) => {
  const page = extension.page;
  for (const width of [1280, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    if (width === 1280) {
      await page.getByRole("button", { name: "打开 Web Assist", exact: true }).click();
    } else {
      await expect(page.getByRole("dialog", { name: "Web Assist 面板" })).toBeVisible();
    }
    for (const entry of ["onboarding", "settings"]) {
      const opened = extension.context.waitForEvent("page");
      if (entry === "onboarding")
        await page.getByRole("button", { name: "连接模型", exact: true }).click();
      else if (width > 480) {
        // Docked page panel: 打开设置 is a header button. The 更多对话操作
        // popup only contains secondary export menuitems.
        await page.getByRole("button", { name: "打开设置", exact: true }).click();
      } else {
        // Narrow drawer (viewport <= 480): 打开设置 stays inside the popup.
        await page.getByRole("button", { name: "更多对话操作", exact: true }).click();
        await page.getByRole("menuitem", { name: "打开设置", exact: true }).click();
      }
      const options = await opened;
      try {
        const focus = entry === "onboarding" ? /options\.html\?focus=model$/u : /options\.html$/u;
        await expect(options).toHaveURL(focus);
        await expect(options.getByRole("navigation", { name: "设置分类" })).toBeVisible();
        if (entry === "onboarding")
          await expect(
            options.getByRole("textbox", { name: "API Key", exact: true }),
          ).toBeVisible();
        await expect(page.getByRole("dialog", { name: "页面设置" })).toHaveCount(0);
        await options.setViewportSize({ width, height: 900 });
        await options.screenshot({
          path: testInfo.outputPath(`options-from-${entry}-${width}.png`),
        });
      } finally {
        await options.close();
        await page.bringToFront();
      }
    }
  }
});

test("uses Options for first-time model setup from the welcome page", async ({
  extension,
}, testInfo) => {
  const welcome = await extension.context.newPage();
  await welcome.goto(`chrome-extension://${extension.id}/welcome.html`);
  await welcome.setViewportSize({ width: 400, height: 800 });

  const connect = welcome.getByRole("button", { name: "连接模型", exact: true });
  await expect(connect).toBeVisible();
  await expect(welcome.getByRole("textbox")).toHaveCount(0);
  await welcome.screenshot({ path: testInfo.outputPath("welcome-model-400.png") });

  const opened = extension.context.waitForEvent("page");
  await connect.click();
  const options = await opened;
  try {
    await expect(options).toHaveURL(/options\.html\?focus=model$/u);
    await expect(options.getByRole("textbox", { name: "API Key", exact: true })).toBeVisible();
  } finally {
    await options.close();
    await welcome.close();
  }
});

test("keeps the composer inside the page panel at desktop and narrow sizes", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = extension.page.getByRole("region", { name: "Web Assist 对话" });
  const editor = panel.getByRole("combobox", { name: "给 Agent 的指令" });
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
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型与 API 引擎", exact: true })
    .click();
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ agent: { showAdvancedSettings: boolean } }>("settings.get", {}))
          .agent.showAdvancedSettings,
    )
    .toBe(true);
  const key = options.getByLabel("搜索 API Key", { exact: true });
  await key.fill("fixture-search-key");
  await key.blur();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ services: { search: { apiKey: string } } }>("settings.get", {}))
          .services.search.apiKey,
    )
    .toBe("fixture-search-key");
  await options.getByRole("button", { name: "显示 搜索 API Key" }).click();
  await expect(key).not.toHaveClass(/wa-secret-textarea-masked/);
  await expect(key).toHaveValue("fixture-search-key");
  await options.getByRole("button", { name: "隐藏 搜索 API Key" }).click();
  await expect(options.getByRole("button", { name: "清除 搜索 API Key" })).toHaveCount(0);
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
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型与 API 引擎", exact: true })
    .click();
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
  const navigation = options.getByRole("navigation", { name: "设置分类" });
  const categories = ["Agent 安全护栏", "模型与 API 引擎", "斜杠指令与技能", "通用与数据管理"];
  let controlCount = 0;
  for (const width of [805, 400]) {
    await options.setViewportSize({ width, height: 900 });
    for (const category of categories) {
      await navigation.getByRole("button", { name: category, exact: true }).click();
      if (category === "通用与数据管理") {
        const shortcuts = options.locator(".wa-ref-general-shortcuts");
        if ((await shortcuts.getAttribute("open")) === null)
          await shortcuts.locator("summary").click();
      }
      const controls = options.getByRole("combobox");
      const count = await controls.count();
      controlCount += count;
      for (let index = 0; index < count; index += 1) {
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
    }
    expect(controlCount).toBeGreaterThan(8);
    await navigation.getByRole("button", { name: "模型与 API 引擎", exact: true }).click();
    await options.getByRole("combobox", { name: "压缩后的历史显示" }).click();
    await options.screenshot({ path: testInfo.outputPath(`select-${width}.png`) });
    await options.keyboard.press("Escape");
    controlCount = 0;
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
  await sidepanel.bringToFront();
  const editor = sidepanel.getByRole("combobox", { name: "给 Agent 的指令" });
  await expect(editor).toBeEnabled();
  await editor.fill("切换设置后保留的草稿");
  await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
  await sidepanel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(sidepanel.getByRole("heading", { name: "快捷配置" })).toBeVisible();
  await sidepanel.getByRole("button", { name: "返回工作台" }).click();
  await sidepanel.getByRole("button", { name: "确认关闭", exact: true }).click();
  await expect(editor).toHaveValue("切换设置后保留的草稿");
  await expect(editor).toBeInViewport();
  await sidepanel.screenshot({ path: testInfo.outputPath("sidepanel-composer.png") });
});
