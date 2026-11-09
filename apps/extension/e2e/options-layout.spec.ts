import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

const reviewDir = resolve(process.cwd(), "../../docs/reviews/fix-options-page");

test("desktop options navigation, density, and narrow layouts", async ({ extension }) => {
  const page = await extension.openExtensionPage("options.html");
  await expect(page.locator(".wa-settings-view")).toBeVisible();
  const card = page.locator(".wa-settings-view > .wa-settings-card");
  const categoryNav = page.getByRole("navigation", { name: "设置分类" });

  await expect(categoryNav.getByRole("button", { name: "概览" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.locator('[data-settings-section="status"]')).toBeVisible();
  await expect(page.locator('[data-settings-section="provider"]')).toBeHidden();
  const checkbox = page.getByRole("checkbox", { name: "显示高级选项" });
  const checkboxBox = await checkbox.evaluate((element) =>
    element.getBoundingClientRect().toJSON(),
  );
  expect(checkboxBox.width).toBe(16);
  expect(checkboxBox.height).toBe(16);
  const masterTrack = page.locator(".wa-extension-master .wa-switch-track");
  const masterTrackSize = await masterTrack.evaluate((element) => {
    const style = getComputedStyle(element);
    return { width: style.width, height: style.height };
  });
  expect(masterTrackSize).toEqual({ width: "40px", height: "24px" });

  await categoryNav.getByRole("button", { name: "交互" }).click();
  await expect(page.locator('[data-settings-section="appearance"]')).toBeVisible();
  await expect(page.locator('[data-settings-section="provider"]')).toBeHidden();
  const opacity = page.getByRole("slider", { name: "面板不透明度" });
  await expect(opacity).toHaveCSS("appearance", "none");
  expect(
    Number.parseFloat(
      await opacity.evaluate(
        (element) => getComputedStyle(element, "::-webkit-slider-runnable-track").height,
      ),
    ),
  ).toBeGreaterThan(0);
  const shortcutSuffixes = page.locator(".wa-shortcut-suffix");
  const suffixWidths = await shortcutSuffixes.evaluateAll((elements) =>
    elements.map((element) => element.getBoundingClientRect().width),
  );
  expect(suffixWidths.length).toBeGreaterThan(1);
  expect(new Set(suffixWidths).size).toBe(1);
  await categoryNav.getByRole("button", { name: "Agent 与安全" }).click();
  const permissionSwitch = page.locator('.wa-switch-line input[role="switch"]').first();
  const permissionSwitchStyle = await permissionSwitch.evaluate((element) => {
    const style = getComputedStyle(element);
    return { width: style.width, height: style.height };
  });
  expect(permissionSwitchStyle).toEqual({ width: "40px", height: "24px" });

  await categoryNav.getByRole("button", { name: "服务与备份" }).click();
  const nativeServices = page.locator('[data-settings-section="native-services"]');
  const advanced = checkbox;
  const nativeCompanion = nativeServices.locator("details.wa-capability-advanced");
  await expect(nativeServices).toBeVisible();
  await expect(nativeServices.getByRole("button", { name: "导出加密备份" })).toBeVisible();
  await expect(nativeServices.getByRole("button", { name: "导入备份" })).toBeVisible();
  await expect(nativeCompanion).toBeHidden();
  await advanced.check();
  await expect(nativeCompanion).toBeVisible();
  await advanced.uncheck();
  await expect(nativeServices).toBeVisible();
  await expect(nativeCompanion).toBeHidden();
  await expect(nativeServices.getByRole("button", { name: "导出加密备份" })).toBeVisible();
  const disabledAction = page.locator('[data-settings-section="services"] button:disabled').first();
  await expect(disabledAction).toBeVisible();
  await expect(disabledAction).toHaveCSS("opacity", "0.5");
  await expect(disabledAction).toHaveCSS("cursor", "not-allowed");
  await categoryNav.getByRole("button", { name: "交互" }).click();

  const beforeDensity = await card.evaluate((element) => element.getBoundingClientRect().width);
  await page.getByRole("button", { name: "紧凑" }).click();
  await expect(page.locator(".wa-settings-view")).toHaveAttribute(
    "data-settings-density",
    "compact",
  );
  const toast = page.locator(".wa-toast-placement-settings");
  await expect(toast).toBeVisible();
  const toastRect = await toast.evaluate((element) => element.getBoundingClientRect().toJSON());
  expect(toastRect.width).toBeLessThanOrEqual(360);
  expect(
    Math.abs((await page.evaluate(() => innerWidth)) - toastRect.right - 16),
  ).toBeLessThanOrEqual(2);
  const afterDensity = await card.evaluate((element) => element.getBoundingClientRect().width);
  expect(Math.abs(beforeDensity - afterDensity)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "中等" }).click();
  await expect(page.locator(".wa-settings-view")).toHaveAttribute(
    "data-settings-density",
    "medium",
  );
  await expect(page.locator(".wa-page-toasts")).toHaveCount(0, { timeout: 8_000 });

  await mkdir(reviewDir, { recursive: true });
  for (const [width, height, name] of [
    [320, 900, "options-320.png"],
    [400, 900, "options-400.png"],
    [1024, 900, "options-1024.png"],
    [1440, 1000, "options-maximized.png"],
  ] as const) {
    await page.setViewportSize({ width, height });
    if (width <= 400)
      await expect(page.getByText("左右滑动查看更多分类", { exact: true })).toBeVisible();
    await expect(card).toBeVisible();
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(pageWidth).toBeLessThanOrEqual(width);
    await page.screenshot({ path: resolve(reviewDir, name), fullPage: true });
  }
});

test("routes settings deep links to their category and scroll target", async ({ extension }) => {
  const page = await extension.openExtensionPage("options.html");
  const optionsBase = `chrome-extension://${extension.id}/options.html`;
  const navigation = page.getByRole("navigation", { name: "设置分类" });

  await page.goto(`${optionsBase}?focus=custom-tools`);
  await expect(navigation.getByRole("button", { name: "自定义扩展" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const tools = page.locator("#wa-extension-tools");
  await expect(tools).toBeVisible();
  await expect(tools).toBeInViewport();

  await page.goto(`${optionsBase}?focus=page-source`);
  await expect(navigation.getByRole("button", { name: "自定义扩展" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const pageSource = page.locator('[data-settings-section="page-source-control"]');
  await expect(pageSource).toBeVisible();
  await expect(pageSource).toBeInViewport();

  await page.goto(`${optionsBase}?focus=model`);
  await expect(navigation.getByRole("button", { name: "模型" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const provider = page.locator('[data-settings-section="provider"]');
  await expect(provider).toBeVisible();
  await expect(provider).toBeInViewport();

  await page.goto(`${optionsBase}?focus=trajectory`);
  await expect(navigation.getByRole("button", { name: "交互" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const trajectory = page.locator('[data-settings-section="trajectory"]');
  await expect(trajectory).toBeVisible();
  await expect(trajectory).toBeInViewport();
  await expect(page.getByRole("dialog", { name: "执行轨迹管理" })).toBeVisible();
});
