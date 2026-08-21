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
      await options.screenshot({
        path: testInfo.outputPath(`options-${width}.png`),
        fullPage: true,
      });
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
      await sidepanel.screenshot({
        path: testInfo.outputPath(`sidepanel-${width}.png`),
        fullPage: true,
      });
    }
  } finally {
    await sidepanel.close();
  }
});
