import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

const screenshotDir = resolve("/root/worktrees/t98-shots/r2-options");
const widths = [320, 360, 400, 1280] as const;
const themes = ["light", "dark"] as const;

test("Options Server Token shares the control column and keeps accessible actions", async ({
  extension,
}) => {
  test.setTimeout(180_000);
  await mkdir(screenshotDir, { recursive: true });
  const page = await extension.openExtensionPage("options.html");
  const navigation = page.getByRole("navigation", { name: "设置分类" });
  const servicesCategory = navigation.getByRole("button", { name: "服务与备份", exact: true });

  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 960 });
      await servicesCategory.click();
      await expect(servicesCategory).toHaveAttribute("aria-current", "true");
      const token = page.getByLabel("Server Token", { exact: true });
      const authMethod = page.getByRole("combobox", { name: "鉴权方式", exact: true });
      const wrapper = token.locator("xpath=..");
      const eye = page.getByRole("button", { name: "显示 Server Token", exact: true });
      const clear = page.getByRole("button", { name: "清除 Server Token", exact: true });
      const status = page.locator(".wa-service-status");
      const saveStatus = page.locator(".wa-settings-header > .wa-save-footer");
      const saveCopy = page.locator(".wa-save-copy");

      await expect(token).toBeVisible();
      await expect(eye).toBeVisible();
      await expect(clear).toBeVisible();
      await expect(clear).toBeDisabled();
      await expect(status).toHaveText("未配置");
      await expect(page.getByText("仅保存在本机扩展存储", { exact: false })).toHaveCount(0);
      if (width <= 400) {
        await expect(saveCopy.locator(".wa-save-copy-short")).toBeVisible();
        await expect(saveCopy.locator(".wa-save-copy-short")).toHaveText("自动保存");
        await expect(saveStatus).toHaveAttribute("aria-label", "更改会自动保存");
        await expect(saveStatus).toHaveAttribute("title", "更改会自动保存");
        const [headerBox, statusBox, titleBox, versionBox, closeBox, navBox] = await Promise.all([
          page.locator(".wa-settings-header").boundingBox(),
          saveStatus.boundingBox(),
          page.getByRole("heading", { name: "Web Assist" }).boundingBox(),
          page.locator(".wa-version").boundingBox(),
          page.getByRole("button", { name: "关闭设置" }).boundingBox(),
          navigation.boundingBox(),
        ]);
        if (!headerBox || !statusBox || !titleBox || !versionBox || !closeBox || !navBox)
          throw new Error("Narrow header geometry is unavailable");
        expect(statusBox.y).toBeGreaterThanOrEqual(headerBox.y);
        expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
        expect(statusBox.x).toBeGreaterThanOrEqual(versionBox.x + versionBox.width);
        expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(closeBox.x);
        expect(statusBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
        expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(width);
        expect(navBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1);
        const titleWidth = await page
          .getByRole("heading", { name: "Web Assist" })
          .evaluate((element) => ({
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
          }));
        expect(titleWidth.scrollWidth).toBeLessThanOrEqual(titleWidth.clientWidth);
      } else {
        await expect(saveCopy.locator(".wa-save-copy-full")).toBeVisible();
        await expect(saveCopy.locator(".wa-save-copy-full")).toHaveText("更改会自动保存");
      }

      const [authBox, tokenBox, wrapperBox, eyeBox, clearBox] = await Promise.all([
        authMethod.boundingBox(),
        token.boundingBox(),
        wrapper.boundingBox(),
        eye.boundingBox(),
        clear.boundingBox(),
      ]);
      if (!authBox || !tokenBox || !wrapperBox || !eyeBox || !clearBox)
        throw new Error("Server Token row geometry is unavailable");

      expect(Math.abs(tokenBox.x + tokenBox.width - authBox.x - authBox.width)).toBeLessThanOrEqual(
        1,
      );
      expect(
        Math.abs(wrapperBox.x + wrapperBox.width - authBox.x - authBox.width),
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(tokenBox.width - authBox.width)).toBeLessThanOrEqual(1);
      expect(eyeBox.x).toBeGreaterThanOrEqual(tokenBox.x);
      expect(eyeBox.x + eyeBox.width).toBeLessThanOrEqual(tokenBox.x + tokenBox.width);
      expect(eyeBox.y).toBeGreaterThanOrEqual(tokenBox.y);
      expect(eyeBox.y + eyeBox.height).toBeLessThanOrEqual(tokenBox.y + tokenBox.height);
      expect(clearBox.x).toBeGreaterThanOrEqual(tokenBox.x);
      expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(tokenBox.x + tokenBox.width);
      expect(clearBox.y).toBeGreaterThanOrEqual(tokenBox.y);
      expect(clearBox.y + clearBox.height).toBeLessThanOrEqual(tokenBox.y + tokenBox.height);

      if (width <= 400) {
        expect(eyeBox.width).toBeGreaterThanOrEqual(44);
        expect(eyeBox.height).toBeGreaterThanOrEqual(44);
        expect(clearBox.width).toBeGreaterThanOrEqual(44);
        expect(clearBox.height).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({
        path: resolve(screenshotDir, `header-inline-${theme}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    }
  }

  await page.setViewportSize({ width: 1280, height: 960 });
  await servicesCategory.click();
  const serverUrl = page.getByRole("textbox", { name: "Server 地址", exact: true });
  await serverUrl.fill("https://local-fixture.invalid");
  await serverUrl.blur();
  await expect(page.locator(".wa-service-status")).toHaveText("未检测");

  const token = page.getByLabel("Server Token", { exact: true });
  const eye = page.getByRole("button", { name: "显示 Server Token", exact: true });
  const clear = page.getByRole("button", { name: "清除 Server Token", exact: true });
  await token.fill("fixture-only-r2-token");
  await expect(clear).toBeEnabled();
  await token.focus();
  await page.keyboard.press("Tab");
  await expect(eye).toBeFocused();
  await expect.poll(() => eye.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await page.keyboard.press("Tab");
  await expect(clear).toBeFocused();
  await expect
    .poll(() => clear.evaluate((element) => element.matches(":focus-visible")))
    .toBe(true);

  await navigation.getByRole("button", { name: "模型", exact: true }).click();
  await expect(page.getByLabel("API Key", { exact: true })).toBeVisible();
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 960 });
  await page
    .locator(".wa-provider-form .wa-secret-input:visible")
    .first()
    .screenshot({
      path: resolve(screenshotDir, "model-api-key-light-1280.png"),
      animations: "disabled",
    });
  await page.emulateMedia({ colorScheme: "dark" });
  await page
    .locator(".wa-provider-form .wa-secret-input:visible")
    .first()
    .screenshot({
      path: resolve(screenshotDir, "model-api-key-dark-1280.png"),
      animations: "disabled",
    });
  await page.close();
});

test("shows accurate short save states and captures all local service status states", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(180_000);
  await mkdir(screenshotDir, { recursive: true });
  const page = await extension.openExtensionPage("options.html");
  const navigation = page.getByRole("navigation", { name: "设置分类" });
  const serviceCategory = navigation.getByRole("button", { name: "服务与备份", exact: true });
  const saveStatus = page.locator(".wa-settings-header > .wa-save-footer");
  const serviceStatus = page.locator(".wa-service-status");

  await page.setViewportSize({ width: 360, height: 900 });
  await expect(saveStatus).toHaveAttribute("aria-label", "更改会自动保存");
  await navigation.getByRole("button", { name: "交互", exact: true }).click();
  const advanced = page.getByRole("checkbox", { name: "显示高级选项" });
  await advanced.check();
  await expect(saveStatus).toHaveAttribute("aria-label", "所有更改已保存");
  await expect(saveStatus.locator(".wa-save-copy-short")).toHaveText("已保存");
  await expect(saveStatus).toHaveAttribute("title", "所有更改已保存");

  await serviceCategory.click();
  await expect(serviceStatus).toHaveText("未配置");
  const widths = [360, 1280] as const;
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 960 });
      await expect(serviceStatus).toHaveText("未配置");
      await expect(serviceStatus).toHaveAttribute("role", "status");
      await page.screenshot({
        path: resolve(screenshotDir, `service-status-unconfigured-${theme}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    }
  }

  await page
    .getByLabel("Server 地址", { exact: true })
    .fill(`${providerServer.primaryUrl}/remote/assist`);
  await page.getByLabel("Server Token", { exact: true }).fill("e2e-server-token");
  await expect(saveStatus).toHaveAttribute("aria-label", "所有更改已保存");
  await expect(serviceStatus).toHaveText("未检测");
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 960 });
      await expect(serviceStatus).toHaveText("未检测");
      await expect(serviceStatus).toHaveAttribute("role", "status");
      await page.screenshot({
        path: resolve(screenshotDir, `service-status-untested-${theme}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    }
  }

  await page.getByRole("button", { name: "检测连接" }).click();
  await expect(serviceStatus).toHaveText("已连接 · 0.5.0 · 有工具诊断");
  await expect(serviceStatus).toHaveAttribute("role", "status");
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 960 });
      await expect(serviceStatus).toHaveText("已连接 · 0.5.0 · 有工具诊断");
      await page.screenshot({
        path: resolve(screenshotDir, `service-status-connected-${theme}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    }
  }
  await page.close();
});
