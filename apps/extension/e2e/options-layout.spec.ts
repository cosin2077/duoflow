import { expect, test } from "./fixtures/extension";

test("centers the complete Options layout on wide displays", async ({ extension }, testInfo) => {
  const page = await extension.openExtensionPage("options.html");
  await page.setViewportSize({ width: 1920, height: 1080 });
  const card = page.locator(".wa-settings-view > .wa-settings-card");
  await expect(card).toBeVisible();
  const geometry = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
    const box = (selector: string) => {
      const element = root.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
      };
    };
    return {
      card: box(".wa-settings-view > .wa-settings-card"),
      header: box(".wa-settings-header"),
      nav: box(".wa-settings-discovery"),
      content: box(".wa-options-content"),
      save: box(".wa-settings-header > .wa-save-footer"),
      close: box(".wa-settings-header > .wa-icon-command"),
    };
  });
  expect(geometry.card.width).toBe(860);
  expect(Math.abs(geometry.card.left - (1920 - geometry.card.width) / 2)).toBeLessThan(1);
  expect(geometry.card.top).toBe(0);
  expect(geometry.card.bottom).toBeGreaterThanOrEqual(1080);
  expect(geometry.header.left - geometry.card.left).toBeLessThanOrEqual(1);
  expect(geometry.card.right - geometry.header.right).toBeLessThanOrEqual(1);
  expect(geometry.nav.left).toBeGreaterThanOrEqual(geometry.card.left);
  expect(geometry.content.right).toBeLessThanOrEqual(geometry.card.right);
  expect(geometry.save.right).toBeLessThan(geometry.card.right);
  expect(geometry.close.right).toBeGreaterThan(geometry.save.right);
  await expect(page.getByRole("heading", { name: "概览", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("options-wide-1920.png") });

  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型" })
    .click();
  await expect(page.getByRole("heading", { name: "模型", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("options-model-1920.png") });

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(async () => card.evaluate((el) => el.getBoundingClientRect().width)).toBe(860);
  await page.setViewportSize({ width: 400, height: 900 });
  await expect.poll(async () => card.evaluate((el) => el.getBoundingClientRect().width)).toBe(400);
  await page.screenshot({ path: testInfo.outputPath("options-model-400.png") });

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator(".wa-options-page-heading h2")).toHaveText("模型");
  await expect
    .poll(() =>
      page
        .getByRole("navigation", { name: "设置分类" })
        .getByRole("button", { name: "模型" })
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(17, 17, 19)");
  await page.screenshot({ path: testInfo.outputPath("options-model-dark-1920.png") });
});

test("desktop options navigation, fixed layout, and narrow layouts", async ({
  extension,
}, testInfo) => {
  const page = await extension.openExtensionPage("options.html");
  await expect(page.locator(".wa-settings-view")).toBeVisible();
  await expect(page.getByRole("group", { name: "设置布局密度" })).toHaveCount(0);
  const card = page.locator(".wa-settings-view > .wa-settings-card");
  const categoryNav = page.getByRole("navigation", { name: "设置分类" });

  await expect(categoryNav.getByRole("button", { name: "概览" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.locator('[data-settings-section="status"]')).toBeVisible();
  await expect(page.locator('[data-settings-section="provider"]')).toBeHidden();
  expect(
    await page
      .locator(".wa-extension-master-card")
      .evaluate((element) => element.getBoundingClientRect().height),
  ).toBeLessThan(120);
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

  await categoryNav.getByRole("button", { name: "Agent 与安全" }).click();
  await page.evaluate(() => scrollTo(0, 465));
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollTop))
    .toBeGreaterThanOrEqual(465);
  const stickyGeometry = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
    const header = root.querySelector<HTMLElement>(".wa-settings-header");
    const saveStatus = root.querySelector<HTMLElement>(".wa-save-footer");
    return {
      headerTop: header?.getBoundingClientRect().top ?? Number.NEGATIVE_INFINITY,
      saveTop: saveStatus?.getBoundingClientRect().top ?? Number.NEGATIVE_INFINITY,
      saveBottom: saveStatus?.getBoundingClientRect().bottom ?? Number.POSITIVE_INFINITY,
    };
  });
  expect(Math.abs(stickyGeometry.headerTop)).toBeLessThanOrEqual(1);
  expect(stickyGeometry.saveTop).toBeGreaterThanOrEqual(0);
  expect(stickyGeometry.saveBottom).toBeLessThanOrEqual(56);
  await page.evaluate(() => scrollTo(0, 0));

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
  await checkbox.check();
  await expect(
    page.locator('.wa-capability-transport-control [aria-label="LLM 请求通道"]'),
  ).toBeVisible();
  const permissionSwitch = page.locator('.wa-switch-line input[role="switch"]').first();
  const permissionSwitchStyle = await permissionSwitch.evaluate((element) => {
    const style = getComputedStyle(element);
    return { width: style.width, height: style.height };
  });
  expect(permissionSwitchStyle).toEqual({ width: "40px", height: "24px" });
  const transportGeometry = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
    const select = root.querySelector<HTMLElement>(
      '.wa-capability-transport-control [aria-label="LLM 请求通道"]',
    );
    const pin = root.querySelector<HTMLElement>(".wa-capability-transport-indicator");
    if (!select || !pin) return null;
    const selectRect = select.getBoundingClientRect();
    const pinRect = pin.getBoundingClientRect();
    const control = select.closest<HTMLElement>(".wa-capability-transport-control");
    const selectStyle = getComputedStyle(select);
    const pinStyle = getComputedStyle(pin);
    return {
      centerDelta: Math.abs(
        pinRect.top + pinRect.height / 2 - (selectRect.top + selectRect.height / 2),
      ),
      arrowClearance: selectRect.right - pinRect.right,
      selectRect: selectRect.toJSON(),
      pinRect: pinRect.toJSON(),
      controlRect: control?.getBoundingClientRect().toJSON() ?? null,
      selectStyle: {
        width: selectStyle.width,
        paddingRight: selectStyle.paddingRight,
        borderRightWidth: selectStyle.borderRightWidth,
      },
      pinStyle: {
        right: pinStyle.right,
        width: pinStyle.width,
        position: pinStyle.position,
      },
    };
  });
  await testInfo.attach("transport-geometry.json", {
    body: Buffer.from(JSON.stringify(transportGeometry, null, 2)),
    contentType: "application/json",
  });
  expect(transportGeometry).not.toBeNull();
  expect(transportGeometry?.centerDelta).toBeLessThanOrEqual(1);
  expect(transportGeometry?.arrowClearance).toBeGreaterThanOrEqual(24);
  await checkbox.uncheck();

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

  // Visible save feedback stays in the header; category navigation has no duplicate toast.
  await expect(page.locator(".wa-toast-placement-settings")).toHaveCount(0);
  await expect(page.locator(".wa-page-toasts")).toHaveCount(0, { timeout: 8_000 });

  for (const [width, height, name] of [
    [320, 900, "options-320.png"],
    [400, 900, "options-400.png"],
    [700, 900, "options-700.png"],
    [1024, 900, "options-1024.png"],
    [1440, 1000, "options-maximized.png"],
  ] as const) {
    await page.setViewportSize({ width, height });
    if (width <= 400) await expect(categoryNav).toBeVisible();
    await expect(card).toBeVisible();
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(pageWidth).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  }
});

test("narrow Options keeps shortcut labels above usable controls and full-access copy clear", async ({
  extension,
}) => {
  const page = await extension.openExtensionPage("options.html");
  const navigation = page.getByRole("navigation", { name: "设置分类" });
  await navigation.getByRole("button", { name: "交互", exact: true }).click();

  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      const rows = page.locator(
        '[data-settings-section="shortcuts"] .wa-shortcuts-layout > div:not(.wa-r11-quick)',
      );
      await expect(rows).toHaveCount(3);
      for (let index = 0; index < 3; index += 1) {
        const row = rows.nth(index);
        const title = row.locator(".wa-subtitle");
        const titleBox = await title.boundingBox();
        const input = row.locator(".wa-shortcut-main input");
        const inputBox = await input.boundingBox();
        expect(titleBox).not.toBeNull();
        expect(inputBox).not.toBeNull();
        expect(titleBox!.height).toBeLessThanOrEqual(24);
        expect(inputBox!.y).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height);
        await expect(input).toBeVisible();
        await expect(input).toBeEnabled();
        await input.click();
        await expect(input).toBeFocused();
      }
      const screenshotMode = page.getByRole("combobox", { name: "截图识别模式" });
      await expect(screenshotMode).toBeVisible();
      await expect(screenshotMode).toBeEnabled();
    }
  }

  await navigation.getByRole("button", { name: "Agent 与安全", exact: true }).click();
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 900 });
    const risk = page.locator(".wa-capability-row.wa-risk").filter({ hasText: "完全访问权限" });
    const copy = risk.locator(".wa-capability-copy");
    const switchControl = risk.getByRole("switch", { name: "完全访问权限" });
    const rowBox = await risk.boundingBox();
    const copyBox = await copy.boundingBox();
    const switchBox = await switchControl.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(copyBox).not.toBeNull();
    expect(switchBox).not.toBeNull();
    expect(copyBox!.width).toBeGreaterThanOrEqual(rowBox!.width - 4);
    expect(switchBox!.y).toBeGreaterThanOrEqual(copyBox!.y + copyBox!.height);
    await expect(switchControl).toBeVisible();
    await expect(switchControl).toBeEnabled();
  }
});

test("options honors dark theme tokens and keeps settings text readable", async ({ extension }) => {
  const page = await extension.openExtensionPage("options.html");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator(".wa-settings-section h2").first()).toBeVisible();
  await page.getByRole("button", { name: "Agent 与安全" }).click();

  const contrast = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
    const settings = root.querySelector<HTMLElement>(".wa-settings-view");
    const section = root.querySelector<HTMLElement>('[data-settings-section="capabilities"]');
    const title = section?.querySelector<HTMLElement>("h2");
    const body = section?.querySelector<HTMLElement>(".wa-capability-copy > span");
    const rgb = (value: string) =>
      value
        .match(/[\d.]+/g)
        ?.slice(0, 3)
        .map(Number) ?? [];
    const luminance = (value: string) => {
      const channels = rgb(value).map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return (
        (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722
      );
    };
    const ratio = (foreground: string, background: string) => {
      const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return ((values[0] ?? 0) + 0.05) / ((values[1] ?? 0) + 0.05);
    };
    const rootStyle = settings ? getComputedStyle(settings) : null;
    const sectionStyle = section ? getComputedStyle(section) : null;
    const titleStyle = title ? getComputedStyle(title) : null;
    const bodyStyle = body ? getComputedStyle(body) : null;
    return {
      viewBackground: rootStyle?.backgroundColor ?? "",
      cardBackground: sectionStyle?.backgroundColor ?? "",
      titleContrast:
        titleStyle && sectionStyle ? ratio(titleStyle.color, sectionStyle.backgroundColor) : 0,
      bodyContrast:
        bodyStyle && sectionStyle ? ratio(bodyStyle.color, sectionStyle.backgroundColor) : 0,
    };
  });

  expect(contrast.viewBackground).not.toBe("rgb(247, 248, 252)");
  expect(contrast.cardBackground).not.toBe("rgb(255, 255, 255)");
  expect(contrast.titleContrast).toBeGreaterThanOrEqual(4.5);
  expect(contrast.bodyContrast).toBeGreaterThanOrEqual(4.5);
});

test("the narrow options save status never blocks the close button", async ({ extension }) => {
  for (const width of [320, 328, 360, 400, 480]) {
    const page = await extension.openExtensionPage("options.html");
    await page.setViewportSize({ width, height: 800 });
    const closeButton = page.getByRole("button", { name: "关闭设置" });
    await expect(closeButton).toBeVisible();
    const target = await closeButton.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const root = button.getRootNode();
      if (!(root instanceof ShadowRoot))
        throw new Error("Options is not mounted in its shadow root");
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = root.elementFromPoint(x, y);
      const status = root.querySelector<HTMLElement>(".wa-save-footer");
      const statusRect = status?.getBoundingClientRect();
      return {
        x,
        y,
        buttonContainsHit: hit === button || button.contains(hit),
        hitButtonName: hit?.closest("button")?.getAttribute("aria-label") ?? null,
        statusPointerEvents: status ? getComputedStyle(status).pointerEvents : "missing",
        overlapsClose: Boolean(
          statusRect &&
            statusRect.left < rect.right &&
            statusRect.right > rect.left &&
            statusRect.top < rect.bottom &&
            statusRect.bottom > rect.top,
        ),
      };
    });
    expect(target.buttonContainsHit, `close center was intercepted at ${width}px`).toBe(true);
    expect(target.hitButtonName).toBe("关闭设置");
    expect(target.statusPointerEvents).toBe("none");
    expect(target.overlapsClose).toBe(false);
    expect(target.x).toBeLessThan(width);

    if (width <= 328) {
      const closed = page.waitForEvent("close");
      await page.mouse.click(target.x, target.y).catch(() => undefined);
      await closed;
    } else {
      await page.close();
    }
  }
});

test("invalid API Base save status uses the danger theme color", async ({ extension }) => {
  const page = await extension.openExtensionPage("options.html");
  await page.goto(`chrome-extension://${extension.id}/options.html?focus=model`);
  const baseUrl = page.getByRole("textbox", { name: "API Base" }).first();
  await expect(baseUrl).toBeVisible();
  await baseUrl.fill("not-a-valid-url");
  await baseUrl.press("Tab");
  await expect(baseUrl).toHaveAttribute("aria-invalid", "true");
  const status = page.locator(".wa-save-footer");
  await expect(status).toHaveClass(/is-invalid/);
  const colors = await status.evaluate((element) => {
    const expected = document.createElement("span");
    expected.style.color = "var(--wa-settings-danger)";
    element.parentElement?.append(expected);
    const expectedColor = getComputedStyle(expected).color;
    expected.remove();
    return { actual: getComputedStyle(element).color, expected: expectedColor };
  });
  expect(colors.actual).toBe(colors.expected);
});

test("enabled status description meets AA contrast in light and dark themes", async ({
  extension,
}) => {
  const page = await extension.openExtensionPage("options.html");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const contrast = await page.locator(".wa-extension-master-card").evaluate((card) => {
      const description = card.querySelector<HTMLElement>(".wa-capability-copy > span");
      if (!description) throw new Error("Options status description is missing");
      const rgb = (value: string) =>
        value
          .match(/[\d.]+/g)
          ?.slice(0, 3)
          .map(Number) ?? [];
      const luminance = (value: string) => {
        const channels = rgb(value).map((channel) => {
          const normalized = channel / 255;
          return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return (
          (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722
        );
      };
      const foreground = getComputedStyle(description).color;
      const background = getComputedStyle(card).backgroundColor;
      const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return ((values[0] ?? 0) + 0.05) / ((values[1] ?? 0) + 0.05);
    });
    expect(contrast, `${colorScheme} status description contrast`).toBeGreaterThanOrEqual(4.5);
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
