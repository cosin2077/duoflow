import { type ExtensionHarness, expect, test } from "./fixtures/extension";

async function openSettings(extension: ExtensionHarness) {
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(panel.getByRole("navigation", { name: "设置分类" })).toBeVisible();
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
      for (const category of ["模型与接口", "Agent 安全", "快捷指令", "自动化通用"]) {
        const categoryButton = nav.getByRole("button", { name: category, exact: true });
        await categoryButton.evaluate((node) =>
          node.scrollIntoView({ block: "nearest", inline: "nearest" }),
        );
        await expect(categoryButton).toBeVisible();
        const box = await categoryButton.boundingBox();
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
        await categoryButton.click();
        await expect(nav.getByRole("button", { name: category, exact: true })).toHaveAttribute(
          "aria-current",
          "page",
        );
        expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (category === "模型与接口") {
          const base = panel.getByRole("textbox", { name: "API Base", exact: true });
          const bounds = await base.boundingBox();
          expect(bounds?.width).toBeGreaterThan(width - 72);
          expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width - 16);
        }
        if (width === 360 || category === "模型与接口" || category === "Agent 安全") {
          await panel.mouse.move(1, 1);
          await panel.screenshot({
            path: testInfo.outputPath(`${category}-${colorScheme}-${width}.png`),
          });
        }
        const before = await top.boundingBox();
        await scroller.hover();
        await panel.mouse.wheel(0, 1200);
        await expect(panel.locator(".wa-set-top")).toBeVisible();
        expect((await top.boundingBox())?.y).toBe(before?.y);
      }
    }
  }
});

test("category tabs recover focus with keyboard navigation", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openSettings(extension);
  await panel.setViewportSize({ width: 320, height: 760 });
  const nav = panel.getByRole("navigation", { name: "设置分类" });
  const model = nav.getByRole("button", { name: "模型与接口", exact: true });
  await expect(panel.getByRole("region", { name: "推理服务商" })).toBeVisible();
  await model.focus();
  await panel.keyboard.press("ArrowRight");
  await expect(nav.getByRole("button", { name: "Agent 安全", exact: true })).toBeFocused();
  await panel.keyboard.press("End");
  await expect(nav.getByRole("button", { name: "自动化通用", exact: true })).toBeFocused();
  await panel.keyboard.press("Home");
  await expect(model).toBeFocused();
  await panel.screenshot({ path: testInfo.outputPath("settings-keyboard-recovered.png") });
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
  await panel.getByRole("heading", { name: "快捷配置" }).click();
  const saveStatus = panel.getByRole("status");
  await expect(saveStatus).toHaveText("已保存");
  await expect(saveStatus).toHaveAttribute("aria-live", "polite");
  await expect(saveStatus).not.toHaveAttribute("aria-label");
  await panel.reload();
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "主模型", exact: true })).toHaveValue(
    "r2-saved-model",
  );
  await expect(panel.getByRole("status")).toBeVisible();
});

test("sends the original request with no explicit research controls", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: "R2 ordinary result" });
  const initialRuns = await extension.rpc<Array<{ id: string }>>("run.list", {});
  const page = extension.page;
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(page.getByRole("button", { name: "单次深度调研" })).toHaveCount(0);
  await page.getByRole("button", { name: "更多对话操作" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "单次深度调研" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const prompt = "R2_ORIGINAL_REQUEST";
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(async () => {
      const runs = await extension.rpc<Array<{ id: string; status: string }>>("run.list", {});
      return runs.some(
        (run) => !initialRuns.some((prior) => prior.id === run.id) && run.status === "completed",
      );
    })
    .toBe(true);
  const runs = await extension.rpc<
    Array<{ id: string; conversationId: string; researchMode?: boolean }>
  >("run.list", {});
  const added = runs.filter((run) => !initialRuns.some((prior) => prior.id === run.id));
  expect(added).toHaveLength(1);
  expect(added[0]?.researchMode).not.toBe(true);
  const submitted = (await extension.messages()).filter(
    (message) => message.role === "user" && message.conversationId === added[0]?.conversationId,
  );
  expect(submitted).toHaveLength(1);
  expect(submitted[0]?.content).toBe(prompt);
});
