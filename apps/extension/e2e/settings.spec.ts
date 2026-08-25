import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";

const sectionNames = [
  "配置状态",
  "模型与 API",
  "能力开关",
  "快捷键与标注",
  "自定义扩展",
  "服务与备份",
];

async function expectSettingsFit(page: Page) {
  await expect(page.getByRole("heading", { name: "Web Assist" })).toBeVisible();
  for (const name of sectionNames) {
    await expect(page.getByRole("region", { name })).toBeVisible();
  }
  const layout = await page.evaluate(() => ({
    innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    offenders: [...document.querySelectorAll("*")]
      .map((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          className: element.getAttribute("class") ?? "",
          left: Math.round(bounds.left),
          right: Math.round(bounds.right),
          width: Math.round(bounds.width),
        };
      })
      .filter(({ left, right }) => left < 0 || right > innerWidth)
      .slice(0, 12),
  }));
  expect(layout.offenders, JSON.stringify(layout)).toEqual([]);
}

test("keeps the complete settings flow aligned at options widths", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  try {
    for (const width of [805, 1280]) {
      await options.setViewportSize({ width, height: 1200 });
      await expectSettingsFit(options);
      const geometry = await options.evaluate(() => {
        const flow = document.querySelector<HTMLElement>(".wa-settings-flow");
        const settings = document.querySelector<HTMLElement>(".wa-settings-view");
        const section = document.querySelector<HTMLElement>(".wa-settings-section");
        const providerLabel = document.querySelector<HTMLElement>(
          ".wa-provider-form .wa-field > span:first-child",
        );
        const providerControl = document.querySelector<HTMLElement>(
          ".wa-provider-form .wa-field > input, .wa-provider-form .wa-field > .wa-secret-input",
        );
        const extensionNavigation = document.querySelector<HTMLElement>(".wa-extension-tabs > nav");
        const extensionNavigationButtons = [
          ...document.querySelectorAll<HTMLElement>(".wa-extension-tabs > nav > button"),
        ];
        const statusItems = [...document.querySelectorAll<HTMLElement>(".wa-status-grid > div")];
        return {
          flowWidth: Math.round(flow?.getBoundingClientRect().width ?? 0),
          labelRight: Math.round(providerLabel?.getBoundingClientRect().right ?? 0),
          controlLeft: Math.round(providerControl?.getBoundingClientRect().left ?? 0),
          statusTops: statusItems.map((item) => Math.round(item.getBoundingClientRect().top)),
          pageBackground: settings ? getComputedStyle(settings).backgroundColor : "",
          sectionBackground: section ? getComputedStyle(section).backgroundColor : "",
          sectionRadius: section ? getComputedStyle(section).borderRadius : "",
          extensionNavigationDisplay: extensionNavigation
            ? getComputedStyle(extensionNavigation).display
            : "",
          extensionNavigationColors: extensionNavigationButtons.map(
            (button) => getComputedStyle(button).color,
          ),
          pageHeight: document.documentElement.scrollHeight,
        };
      });
      expect(geometry.flowWidth).toBe(696);
      expect(geometry.controlLeft).toBeGreaterThan(geometry.labelRight);
      expect(new Set(geometry.statusTops).size).toBe(1);
      expect(geometry.pageBackground).toBe("rgb(247, 248, 252)");
      expect(geometry.sectionBackground).toBe("rgb(253, 253, 255)");
      expect(geometry.sectionRadius).toBe("12px");
      expect(geometry.extensionNavigationDisplay).toBe("grid");
      expect(new Set(geometry.extensionNavigationColors).size).toBeGreaterThan(1);
      await options.screenshot({
        path: testInfo.outputPath(`options-${width}.png`),
        fullPage: true,
      });
      expect(geometry.pageHeight).toBeGreaterThan(2_000);
      expect(geometry.pageHeight).toBeLessThan(3_000);
    }
  } finally {
    await options.close();
  }
});

test("keeps every settings section in the narrow side panel", async ({ extension }, testInfo) => {
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    for (const width of [360, 480, 600]) {
      await sidepanel.setViewportSize({ width, height: 900 });
      await expectSettingsFit(sidepanel);
      const geometry = await sidepanel.evaluate(() => {
        const label = document.querySelector<HTMLElement>(
          ".wa-provider-form .wa-field > span:first-child",
        );
        const control = document.querySelector<HTMLElement>(
          ".wa-provider-form .wa-field > input, .wa-provider-form .wa-field > .wa-secret-input",
        );
        const statusItems = [...document.querySelectorAll<HTMLElement>(".wa-status-grid > div")];
        const companionStatus = document.querySelector<HTMLElement>(
          ".wa-service-disclosure > summary .wa-status-pill",
        );
        const driveActions = document.querySelector<HTMLElement>(".wa-service-actions");
        const lastDriveAction = driveActions?.lastElementChild as HTMLElement | null;
        return {
          labelTop: Math.round(label?.getBoundingClientRect().top ?? 0),
          controlTop: Math.round(control?.getBoundingClientRect().top ?? 0),
          statusTops: statusItems.map((item) => Math.round(item.getBoundingClientRect().top)),
          companionStatusHeight: Math.round(companionStatus?.getBoundingClientRect().height ?? 0),
          driveActionsWidth: Math.round(driveActions?.getBoundingClientRect().width ?? 0),
          lastDriveActionWidth: Math.round(lastDriveAction?.getBoundingClientRect().width ?? 0),
        };
      });
      expect(geometry.controlTop).toBeGreaterThan(geometry.labelTop);
      expect(new Set(geometry.statusTops).size).toBe(3);
      expect(geometry.companionStatusHeight).toBeLessThanOrEqual(28);
      expect(geometry.lastDriveActionWidth).toBeGreaterThan(geometry.driveActionsWidth * 0.9);
      await sidepanel.screenshot({
        path: testInfo.outputPath(`sidepanel-${width}.png`),
        fullPage: true,
      });
    }
  } finally {
    await sidepanel.close();
  }
});

test("captures the settings reference at the archived desktop width", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.setViewportSize({ width: 805, height: 1200 });
    await expectSettingsFit(options);
    const geometry = await options.locator(".wa-settings-view").evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return { width: Math.round(bounds.width), height: Math.round(bounds.height) };
    });
    expect(geometry.width).toBe(805);
    expect(geometry.height).toBeGreaterThan(2_000);
    await options.screenshot({
      path: testInfo.outputPath("settings-reference-805.png"),
      fullPage: true,
    });
  } finally {
    await options.close();
  }
});

test("connects to the HTTP Server and restores the complete settings snapshot", async ({
  extension,
  providerServer,
}) => {
  const options = await extension.openExtensionPage("options.html");
  const userServerUrl = `${providerServer.primaryUrl}/remote/assist`;
  try {
    await options.getByLabel("Server 地址").fill(userServerUrl);
    await options.getByLabel("鉴权方式").selectOption("token");
    await options.getByLabel("Server Token").fill("e2e-server-token");
    await expect(options.getByText("所有更改已保存")).toBeVisible();

    await options.getByRole("button", { name: "检测连接" }).click();
    await expect(options.getByText("已连接 · 0.5.0")).toBeVisible();
    await options.getByRole("button", { name: "同步配置" }).click();
    await expect(options.getByRole("status")).toContainText("配置已同步到 Server");

    await options.getByLabel("面板快捷键").fill("alt+z");
    await options.getByLabel("面板快捷键").blur();
    await expect(options.getByText("所有更改已保存")).toBeVisible();
    await expect(options.getByLabel("面板快捷键")).toHaveValue("alt+z");

    await options.getByRole("button", { name: "从 Server 恢复" }).click();
    await expect(options.getByRole("status")).toContainText("配置已从 Server 恢复");
    await expect(options.getByLabel("面板快捷键")).toHaveValue("a");
    await expect(options.getByLabel("Server 地址")).toHaveValue(userServerUrl);
  } finally {
    await options.close();
  }
});
