import { expect, test } from "./fixtures/extension";

test("multiple search keys remain readable in narrow Options", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(120_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await extension.openExtensionPage("options.html");
  await panel
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型与 API 引擎", exact: true })
    .click();
  await panel.getByRole("checkbox", { name: "显示高级选项" }).check();
  const group = panel.getByRole("group", { name: "联网搜索" });
  await group
    .getByRole("radiogroup", { name: "搜索服务" })
    .locator("label")
    .filter({ hasText: "AnySearch" })
    .click();
  const input = group.getByRole("textbox", { name: "搜索 API Key", exact: true });
  await input.fill("synthetic-key-a,synthetic-key-b");
  const feedback = group.locator(".wa-search-key-feedback");
  await expect(feedback).toHaveText("已识别 2 个 Key");
  await expect(group.getByRole("button", { name: "测试搜索", exact: true })).toBeEnabled();
  await expect(group.locator("details")).toHaveCount(0);
  for (const theme of ["light", "dark"] as const) {
    await panel.emulateMedia({ colorScheme: theme });
    for (const width of [320, 360, 400, 600]) {
      await panel.setViewportSize({ width, height: 900 });
      await group.scrollIntoViewIfNeeded();
      await input.scrollIntoViewIfNeeded();
      const field = input.locator("..");
      const boxes = await Promise.all(
        [input, field, feedback, group.getByRole("button", { name: "测试搜索", exact: true })].map(
          (el) => el.boundingBox(),
        ),
      );
      const [text, wrapper, note, button] = boxes;
      if (!text || !wrapper || !note || !button) throw new Error("Search layout missing");
      expect(text.height).toBeGreaterThanOrEqual(72);
      expect(wrapper.y + wrapper.height).toBeGreaterThanOrEqual(text.y + text.height);
      expect(note.y).toBeGreaterThanOrEqual(text.y + text.height);
      expect(button.y).toBeGreaterThanOrEqual(note.y + note.height);
      expect(text.x + text.width).toBeLessThanOrEqual(width);
      await expect(input).toHaveAttribute("placeholder", "可用逗号、分号或换行分隔多个 Key");
      await group.screenshot({ path: testInfo.outputPath(`search-help-${theme}-${width}.png`) });
    }
  }
  await group.getByRole("button", { name: "显示 搜索 API Key" }).click();
  await expect(input).not.toHaveClass(/wa-secret-textarea-masked/);
  await group.getByRole("button", { name: "隐藏 搜索 API Key" }).click();
  await expect(input).toHaveClass(/wa-secret-textarea-masked/);
});

test("options explanations open on hover and keyboard focus without expanding a disclosure", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = await extension.openExtensionPage("options.html");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型与 API 引擎", exact: true })
    .click();
  await page.getByRole("checkbox", { name: "显示高级选项", exact: true }).check();
  const help = page.getByRole("button", { name: "Context 窗口说明", exact: true });
  await help.scrollIntoViewIfNeeded();
  const input = page.getByRole("spinbutton", { name: "Context 窗口", exact: true });
  const before = await input.boundingBox();
  await help.hover();
  await expect(page.getByRole("tooltip")).toContainText("token");
  expect(await input.boundingBox()).toEqual(before);
  await page.screenshot({ path: testInfo.outputPath("options-field-help.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await help.focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
  expect(await input.boundingBox()).toEqual(before);
});
