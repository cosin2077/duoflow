import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

const themeTokens = ["--wa-paper", "--wa-ink", "--wa-accent", "--wa-line", "--wa-font-body"];

test("page, side panel and settings share one visual language", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.setViewportSize({ width: 400, height: 820 });
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await isolateSidepanelEditorPort(page);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 400, height: 820 });
  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 400, height: 820 });

  for (const theme of ["light", "dark"] as const) {
    for (const surface of [page, sidepanel, options])
      await surface.emulateMedia({ colorScheme: theme });
    const pageTokens = await page
      .locator(".wa-page-root")
      .evaluate(
        (element, names) =>
          names.map((name) => getComputedStyle(element).getPropertyValue(name).trim()),
        themeTokens,
      );
    const sidepanelTokens = await sidepanel
      .locator(".wa-extension-shell.is-chat")
      .evaluate(
        (element, names) =>
          names.map((name) => getComputedStyle(element).getPropertyValue(name).trim()),
        themeTokens,
      );
    expect(sidepanelTokens, `${theme} side panel theme`).toEqual(pageTokens);
    expect(
      await page
        .locator(".wa-page-panel .wa-chat-shell")
        .evaluate((shell) => getComputedStyle(shell).getPropertyValue("--wa-accent").trim()),
      `${theme} chat accent`,
    ).toBe(
      await sidepanel
        .locator(".wa-chat-shell.is-sidepanel")
        .evaluate((shell) => getComputedStyle(shell).getPropertyValue("--wa-accent").trim()),
    );
    await expect(sidepanel.locator(".wa-chat-header .wa-chat-mark")).toHaveCount(0);
    const starter = sidepanel.locator(".wa-r9-template-list > button").first();
    await expect(starter).toHaveCSS("border-top-width", "1px");
    await expect(starter.locator("svg")).toHaveCSS("width", "30px");
    await page.screenshot({ path: testInfo.outputPath(`page-${theme}-400.png`) });
    await sidepanel.screenshot({ path: testInfo.outputPath(`sidepanel-${theme}-400.png`) });
    await options.screenshot({ path: testInfo.outputPath(`options-${theme}-400.png`) });
  }

  await sidepanel.emulateMedia({ colorScheme: "light" });
  await sidepanel.setViewportSize({ width: 320, height: 600 });
  const narrowLayout = await sidepanel.locator(".wa-chat-shell.is-sidepanel").evaluate((shell) => {
    const width = shell.getBoundingClientRect().width;
    const header = shell.querySelector(".wa-chat-header") as HTMLElement;
    const composer = shell.querySelector(".wa-composer-card") as HTMLElement;
    return {
      shellOverflow: shell.scrollWidth - shell.clientWidth,
      headerOverflow: header.scrollWidth - header.clientWidth,
      composerRight: composer.getBoundingClientRect().right,
      width,
    };
  });
  expect(narrowLayout.shellOverflow).toBeLessThanOrEqual(1);
  expect(narrowLayout.headerOverflow).toBeLessThanOrEqual(1);
  expect(narrowLayout.composerRight).toBeLessThanOrEqual(narrowLayout.width);
  await expect(sidepanel.locator(".wa-chat-header .wa-chat-mark")).toHaveCount(0);
  await sidepanel.screenshot({ path: testInfo.outputPath("sidepanel-light-320.png") });
  await sidepanel.setViewportSize({ width: 400, height: 820 });

  await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
  await sidepanel.getByRole("menuitem", { name: "设置" }).click();
  const sideSettings = sidepanel.locator(".wa-settings-sidepanel");
  const optionSettings = options.locator(".wa-settings-options");
  await expect(sideSettings).toBeVisible();
  const selectedSideCategory = sidepanel.locator(
    '.wa-settings-sidepanel .wa-set-tabs button[aria-current="page"]',
  );
  const selectedOptionCategory = options.locator(
    '.wa-settings-options .wa-settings-category-nav button[aria-current="true"]',
  );
  for (const theme of ["light", "dark"] as const) {
    await sidepanel.emulateMedia({ colorScheme: theme });
    await options.emulateMedia({ colorScheme: theme });
    const names = [
      "--wa-settings-surface",
      "--wa-settings-text",
      "--wa-settings-accent",
      "--wa-settings-line",
    ];
    const read = (element: Element, tokens: string[]) =>
      tokens.map((name) => getComputedStyle(element).getPropertyValue(name).trim());
    expect(await sideSettings.evaluate(read, names), `${theme} side panel settings theme`).toEqual(
      await optionSettings.evaluate(read, names),
    );
    await selectedOptionCategory.evaluate(async (button) => {
      await Promise.all(
        button.getAnimations().map((animation) => animation.finished.catch(() => {})),
      );
    });
    expect(
      await selectedSideCategory.evaluate((button) => getComputedStyle(button).backgroundColor),
    ).toBe(
      await selectedOptionCategory.evaluate((button) => getComputedStyle(button).backgroundColor),
    );
    expect(await selectedSideCategory.evaluate((button) => getComputedStyle(button).color)).toBe(
      await selectedOptionCategory.evaluate((button) => getComputedStyle(button).color),
    );
    const selectedContrast = await selectedSideCategory.evaluate((button) => {
      const luminance = (value: string) => {
        const channels = (
          value
            .match(/[\d.]+/gu)
            ?.slice(0, 3)
            .map(Number) ?? []
        ).map((number) => {
          const normalized = number / 255;
          return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return (
          (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722
        );
      };
      const style = getComputedStyle(button);
      const foreground = luminance(style.color);
      const background = luminance(style.backgroundColor);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
    expect(selectedContrast).toBeGreaterThanOrEqual(4.5);
    await sidepanel.screenshot({
      path: testInfo.outputPath(`sidepanel-settings-${theme}-400.png`),
    });
  }
});

test("small side panel groups its welcome actions and keeps settings navigation on one row", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 320, height: 600 });
  const welcome = panel.locator(".wa-conversation-empty-state");
  const shortcuts = panel.locator(".wa-compact-starters");
  await expect(welcome.getByText("想做什么？")).toBeVisible();
  await expect(shortcuts).toBeVisible();
  const welcomeGap = await panel.evaluate(() => {
    const root = document.querySelector("#root")?.shadowRoot;
    const title = root?.querySelector(".wa-welcome-title-compact")?.getBoundingClientRect();
    const shortcuts = root?.querySelector(".wa-compact-starters")?.getBoundingClientRect();
    if (!title || !shortcuts) throw new Error("Compact welcome controls are missing");
    return shortcuts.top - title.bottom;
  });
  expect(welcomeGap).toBeLessThanOrEqual(72);
  await panel.screenshot({ path: testInfo.outputPath("compact-welcome-320.png") });

  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置" }).click();
  const categories = panel.getByRole("navigation", { name: "设置分类" });
  await expect(categories).toBeVisible();
  const navHeight = await categories.evaluate((node) => node.getBoundingClientRect().height);
  expect(navHeight).toBeLessThanOrEqual(42);
  await categories.getByRole("button", { name: "备份" }).click();
  await expect(categories.getByRole("button", { name: "备份" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await categories.getByRole("button", { name: "备份" }).press("ArrowLeft");
  await expect(categories.getByRole("button", { name: "任务" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await categories.getByRole("button", { name: "任务" }).press("End");
  await expect(categories.getByRole("button", { name: "备份" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const tabsLayout = await categories.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    scrollLeft: node.scrollLeft,
  }));
  expect(tabsLayout.scrollWidth).toBeGreaterThan(tabsLayout.clientWidth);
  expect(tabsLayout.scrollLeft).toBeGreaterThan(0);
  await panel.screenshot({ path: testInfo.outputPath("compact-settings-320.png") });
});

test("narrow options model controls keep readable labels", async ({ extension }, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 320, height: 720 });
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型" })
    .click();
  await expect(options.getByRole("heading", { name: "模型", exact: true })).toBeVisible();
  const overflow = await options.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const statusCard = options.getByRole("region", { name: `${PRODUCT_NAME} 运行状态` });
  await expect(statusCard.getByRole("switch", { name: `启用 ${PRODUCT_NAME}` })).toBeVisible();
  expect(
    await statusCard.evaluate((node) => node.getBoundingClientRect().height),
  ).toBeLessThanOrEqual(88);
  const protocolLabels = await options
    .locator(".wa-provider-protocol-options label")
    .evaluateAll((labels) =>
      labels.map((label) => ({
        height: label.getBoundingClientRect().height,
        lines: getComputedStyle(label).lineHeight,
      })),
    );
  expect(new Set(protocolLabels.map((label) => Math.round(label.height))).size).toBe(1);
  await options.screenshot({ path: testInfo.outputPath("options-model-320.png") });
});
