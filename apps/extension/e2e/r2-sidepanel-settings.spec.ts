import { type ExtensionHarness, expect, test } from "./fixtures/extension";

async function openSettings(extension: ExtensionHarness) {
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(panel.getByRole("searchbox", { name: "搜索设置" })).toBeVisible();
  return panel;
}

test("all settings categories remain visible while their fields scroll at narrow and wide widths", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(180_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openSettings(extension);
  const nav = panel.getByRole("navigation", { name: "设置分类" });
  const scroller = panel.locator(".wa-set-scroll");
  const top = panel.locator(".wa-set-top");
  for (const colorScheme of ["light", "dark"] as const) {
    await panel.emulateMedia({ colorScheme });
    for (const width of [320, 360, 400, 600]) {
      await panel.setViewportSize({ width, height: 900 });
      for (const category of ["模型", "Agent 与安全", "交互", "扩展", "任务", "备份"]) {
        for (const button of await nav.getByRole("button").all()) {
          await expect(button).toBeVisible();
          const box = await button.boundingBox();
          expect(box?.x).toBeGreaterThanOrEqual(0);
          expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
        }
        expect(await nav.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await nav.getByRole("button", { name: category, exact: true }).click();
        await expect(nav.getByRole("button", { name: category, exact: true })).toHaveAttribute(
          "aria-current",
          "page",
        );
        expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (category === "模型") {
          const base = panel.getByRole("textbox", { name: "API Base", exact: true });
          const bounds = await base.boundingBox();
          expect(bounds?.width).toBeGreaterThan(width - 72);
          expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width - 16);
        }
        if (width === 360 || category === "模型" || category === "Agent 与安全") {
          await panel.mouse.move(1, 1);
          await panel.screenshot({
            path: testInfo.outputPath(`${category}-${colorScheme}-${width}.png`),
          });
        }
        const before = await top.boundingBox();
        await scroller.hover();
        await panel.mouse.wheel(0, 1200);
        await expect(panel.getByRole("searchbox", { name: "搜索设置" })).toBeVisible();
        expect((await top.boundingBox())?.y).toBe(before?.y);
      }
    }
  }
});

test("persistent search jumps to advanced fields, preserves navigation, and supports keyboard recovery", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openSettings(extension);
  await panel.setViewportSize({ width: 320, height: 760 });
  const search = panel.getByRole("searchbox", { name: "搜索设置" });
  const nav = panel.getByRole("navigation", { name: "设置分类" });
  await search.click();
  await expect(panel.getByRole("region", { name: "模型与 API" })).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "翻译模型（可选）", includeHidden: true })).toBeHidden();
  await search.fill("压缩超时");
  await expect(panel.getByRole("option").filter({ hasText: "压缩超时" })).toBeVisible();
  await expect(nav).toBeVisible();
  await search.press("Enter");
  const timeout = panel.getByRole("spinbutton", { name: "压缩超时（秒）" });
  await expect(timeout).toBeFocused();
  await expect(panel.getByRole("switch", { name: "显示高级选项" })).toBeChecked();
  await expect(search).toHaveValue("");
  await search.fill("不存在的配置项 xyz");
  await expect(panel.getByRole("heading", { name: "没有匹配的设置" })).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(nav).toBeVisible();
  const model = nav.getByRole("button", { name: "模型", exact: true });
  await model.focus();
  await panel.keyboard.press("ArrowDown");
  await expect(nav.getByRole("button", { name: "扩展", exact: true })).toBeFocused();
  await panel.keyboard.press("End");
  await expect(nav.getByRole("button", { name: "备份", exact: true })).toBeFocused();
  await panel.keyboard.press("Home");
  await expect(model).toBeFocused();
  await panel.screenshot({ path: testInfo.outputPath("search-keyboard-recovered.png") });
});

test("sidepanel provider edits announce saved state and survive reopening", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openSettings(extension);
  await panel.setViewportSize({ width: 360, height: 900 });
  const model = panel.getByRole("textbox", { name: "主模型", exact: true });
  await model.fill("r2-saved-model");
  await panel.getByRole("searchbox", { name: "搜索设置" }).click();
  await expect(panel.locator(".wa-set-context .wa-save-footer")).toContainText("所有更改已保存");
  await panel.reload();
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "主模型", exact: true })).toHaveValue(
    "r2-saved-model",
  );
  await expect(panel.locator(".wa-set-context .wa-save-footer")).toBeVisible();
});

test("the one-shot research menu shares composer state and marks only the accepted run", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: "R2 research result" });
  const page = extension.page;
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("button", { name: "更多对话操作" }).click();
  await page.getByRole("menuitemcheckbox", { name: "单次深度调研" }).click();
  const toggle = page.getByRole("button", { name: "单次深度调研" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const prompt = "R2_RESEARCH_MENU_ACCEPTED";
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  const runs = await extension.rpc<Array<{ id: string; researchMode?: boolean }>>("run.list", {});
  expect(runs.some((run) => run.researchMode === true)).toBe(true);
  await page.getByRole("button", { name: "更多对话操作" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "单次深度调研" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await page.screenshot({ path: testInfo.outputPath("research-menu-reset.png") });
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("R2_NORMAL_AFTER_RESEARCH");
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(async () => {
      const after = await extension.rpc<
        Array<{ id: string; status: string; researchMode?: boolean }>
      >("run.list", {});
      return after.filter(
        (run) =>
          !runs.some((prior) => prior.id === run.id) &&
          run.status === "completed" &&
          run.researchMode !== true,
      ).length;
    })
    .toBe(1);
  delete providerServer.agentResponder;
});
