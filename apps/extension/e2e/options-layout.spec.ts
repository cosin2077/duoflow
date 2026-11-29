import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

const nav = (page: Page) => page.getByRole("navigation", { name: "设置分类" });
const general = (page: Page) => nav(page).getByRole("button", { name: "通用与数据管理" });
const advanced = (page: Page) => page.getByRole("checkbox", { name: "显示高级选项" });

test("centers the Options content and keeps the full width header on wide displays", async ({
  extension,
}) => {
  const page = await extension.openExtensionPage("options.html");
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect(nav(page).getByRole("button")).toHaveCount(4);
  const header = await page.locator(".wa-opt-header").boundingBox();
  const body = await page.locator(".wa-opt-body").boundingBox();
  const aside = await nav(page).boundingBox();
  const content = await page.locator(".wa-opt-main").boundingBox();
  expect(header?.width).toBe(1920);
  expect(header?.height).toBe(56);
  expect(body?.width).toBe(1024);
  expect(body?.x).toBe(448);
  expect(aside?.width).toBe(224);
  if (!content || !aside) throw new Error("Missing Options columns");
  expect(content.x - (aside.x + aside.width)).toBe(40);
  await expect(page.getByRole("group", { name: "设置布局密度" })).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "面板不透明度" })).toHaveCount(0);

  const selected = nav(page).getByRole("button", { name: "Agent 安全护栏" });
  await selected.focus();
  await selected.press("ArrowDown");
  await expect(nav(page).getByRole("button", { name: "模型与 API 引擎" })).toBeFocused();
  await expect(page.locator('[data-settings-section="provider"]')).toBeVisible();
  await advanced(page).check();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
  expect((await page.locator(".wa-opt-header").boundingBox())?.y).toBe(0);
  await general(page).click();
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test("keeps narrow header actions and shortcut controls reachable", async ({ extension }) => {
  const page = await extension.openExtensionPage("options.html");
  for (const width of [320, 360, 430, 768]) {
    await page.setViewportSize({ width, height: 650 });
    const close = page.getByRole("button", { name: "关闭设置" });
    await expect(close).toBeVisible();
    const hit = await close.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const root = el.getRootNode() as ShadowRoot;
      const hit = root.elementFromPoint(x + width / 2, y + height / 2);
      return el.contains(hit);
    });
    expect(hit, `${width}px close button`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 320, height: 650 });
  await general(page).click();
  await expect(page.getByRole("switch", { name: "启用 DuoFlow" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "默认附带当前页上下文" })).toBeEnabled();
  await page.getByText("编辑快捷键与标注", { exact: true }).click();
  const shortcuts = page.locator('[data-settings-section="shortcuts"] .wa-shortcut-main input');
  await expect(shortcuts).toHaveCount(2);
  await expect(page.getByRole("textbox", { name: "打开侧栏快捷键" })).toBeVisible();
  for (const input of await shortcuts.all()) {
    await input.click();
    await expect(input).toBeFocused();
    const box = await input.boundingBox();
    if (!box) throw new Error("Missing shortcut input geometry");
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  await nav(page).getByRole("button", { name: "Agent 安全护栏" }).click();
  const risk = page.getByRole("switch", { name: "完全访问权限" });
  await expect(risk).toBeVisible();
  await expect(risk).toBeEnabled();
  const closed = page.waitForEvent("close");
  await page.getByRole("button", { name: "关闭设置" }).click();
  await closed;
});

test("narrow Options keeps secret actions separate and command names readable", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = await extension.openExtensionPage("options.html");
  for (const width of [320, 400]) {
    await page.setViewportSize({ width, height: 820 });
    await nav(page).getByRole("button", { name: "模型与 API 引擎" }).click();
    const reveal = page.getByRole("button", { name: "显示 API Key", exact: true });
    const clear = page.getByRole("button", { name: "清除 API Key", exact: true });
    await expect(reveal).toBeVisible();
    await expect(clear).toBeEnabled();
    const revealBox = await reveal.boundingBox();
    const clearBox = await clear.boundingBox();
    if (!revealBox || !clearBox) throw new Error("Missing secret action geometry");
    expect(revealBox.width).toBeGreaterThanOrEqual(44);
    expect(clearBox.width).toBeGreaterThanOrEqual(44);
    expect(revealBox.x + revealBox.width).toBeLessThanOrEqual(clearBox.x);
    await reveal.click();
    await expect(page.locator("#wa-provider-api-key")).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "隐藏 API Key", exact: true }).click();
    await clear.click({ trial: true });
    const translatedNameLines = await page
      .getByText("OpenAI 兼容", { exact: true })
      .evaluate((node) => {
        const label = node.firstChild;
        if (!label || label.nodeType !== Node.TEXT_NODE) throw new Error("Missing protocol label");
        const range = document.createRange();
        range.setStart(label, "OpenAI ".length);
        range.setEnd(label, "OpenAI 兼容".length);
        return range.getClientRects().length;
      });
    expect(translatedNameLines).toBe(1);

    await nav(page).getByRole("button", { name: "斜杠指令与技能" }).click();
    for (const command of ["/explain", "/summarize"]) {
      const lines = await page
        .locator(".wa-ref-command-list code")
        .getByText(command, { exact: true })
        .evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        });
      expect(lines, command).toBe(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("Options follows the system theme and persists an explicit theme across reload", async ({
  extension,
}) => {
  const page = await extension.openExtensionPage("options.html");
  const canvas = page.locator(".wa-settings-options");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(canvas).toHaveCSS("background-color", "rgb(9, 9, 11)");
  await page.getByRole("button", { name: /切换.*浅色/ }).click();
  await expect(canvas).toHaveCSS("background-color", "rgb(250, 250, 250)");
  await page.reload();
  await expect(canvas).toHaveCSS("background-color", "rgb(250, 250, 250)");
  await page.getByRole("button", { name: /切换.*深色/ }).click();
  await expect(canvas).toHaveCSS("background-color", "rgb(9, 9, 11)");
});

test("invalid API Base save status uses the danger theme color", async ({ extension }) => {
  const page = await extension.openExtensionPage("options.html");
  await page.goto(`chrome-extension://${extension.id}/options.html?focus=model`);
  const baseUrl = page.getByRole("textbox", { name: "API Base" }).first();
  await baseUrl.fill("not-a-valid-url");
  await baseUrl.press("Tab");
  await expect(baseUrl).toHaveAttribute("aria-invalid", "true");
  const status = page.getByRole("status").filter({ hasText: "无效字段" });
  await expect(status).toHaveClass(/is-invalid/);
  await expect(status).toHaveCSS("color", "rgb(185, 28, 28)");
});

test("routes settings deep links to their category and scroll target", async ({ extension }) => {
  const page = await extension.openExtensionPage("options.html");
  const optionsBase = `chrome-extension://${extension.id}/options.html`;
  const navigation = page.getByRole("navigation", { name: "设置分类" });

  await page.goto(`${optionsBase}?focus=custom-tools`);
  await expect(navigation.getByRole("button", { name: "斜杠指令与技能" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const tools = page.locator("#wa-extension-tools");
  await expect(tools).toBeVisible();
  await expect(tools).toBeInViewport();

  await page.goto(`${optionsBase}?focus=page-source`);
  await expect(navigation.getByRole("button", { name: "斜杠指令与技能" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const pageSource = page.locator('[data-settings-section="page-source-control"]');
  await expect(pageSource).toBeVisible();
  await expect(pageSource).toBeInViewport();

  await page.goto(`${optionsBase}?focus=model`);
  await expect(navigation.getByRole("button", { name: "模型与 API 引擎" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const provider = page.locator('[data-settings-section="provider"]');
  await expect(provider).toBeVisible();
  await expect(provider).toBeInViewport();

  await page.goto(`${optionsBase}?focus=trajectory`);
  await expect(navigation.getByRole("button", { name: "通用与数据管理" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const trajectory = page.locator('[data-settings-section="trajectory"]');
  await expect(trajectory).toBeVisible();
  await expect(trajectory).toBeInViewport();
  await expect(page.getByRole("dialog", { name: "执行轨迹管理" })).toBeVisible();
});
