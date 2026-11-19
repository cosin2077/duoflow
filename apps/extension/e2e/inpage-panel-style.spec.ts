import { expect, test } from "./fixtures/extension";

async function expectNoDuplicateInstantTooltips(page: import("@playwright/test").Page) {
  const duplicates = await page.evaluate(() => {
    const matches: Array<{ label: string; title: string; iconTitle: string | null }> = [];
    const visit = (root: Document | ShadowRoot) => {
      for (const button of root.querySelectorAll<HTMLButtonElement>(
        ".wa-chat-header button[aria-label], .wa-conversation-popover button[aria-label], button[data-tip]",
      )) {
        const iconTitle = button.querySelector("svg > title")?.textContent ?? null;
        if (button.hasAttribute("title") || (button.hasAttribute("data-tip") && iconTitle)) {
          matches.push({
            label: button.getAttribute("aria-label") ?? button.getAttribute("data-tip") ?? "",
            title: button.title,
            iconTitle,
          });
        }
      }
      for (const element of root.querySelectorAll<HTMLElement>("*")) {
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(document);
    return matches;
  });
  expect(duplicates).toEqual([]);
}

async function capture(page: import("@playwright/test").Page, name: string): Promise<void> {
  await page.screenshot({ path: test.info().outputPath(name), fullPage: false });
}

async function expectDocumentSurface(
  page: import("@playwright/test").Page,
  options: { dark?: boolean } = {},
): Promise<void> {
  const measurements = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#root");
    const shadowMount = root?.shadowRoot?.querySelector<HTMLElement>(".wa-root");
    const shadowStyles = [...(root?.shadowRoot?.querySelectorAll("style") ?? [])]
      .map((style) => style.textContent ?? "")
      .join("\n");
    return {
      margin: getComputedStyle(document.body).margin,
      backgroundColor: getComputedStyle(document.body).backgroundColor,
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
      rootBoxSizing: root ? getComputedStyle(root).boxSizing : "missing",
      token: shadowMount
        ? getComputedStyle(shadowMount).getPropertyValue("--wa-accent").trim()
        : "",
      hasSharedComponentRules: shadowStyles.includes(".wa-chat-shell"),
    };
  });
  expect(measurements.margin).toBe("0px");
  expect(measurements.scrollHeight).toBe(measurements.clientHeight);
  expect(measurements.rootBoxSizing).toBe("border-box");
  expect(measurements.token).not.toBe("");
  expect(measurements.hasSharedComponentRules).toBe(true);
  if (options.dark) {
    const channels = measurements.backgroundColor.match(/\d+/gu)?.map(Number) ?? [];
    expect(channels).toHaveLength(3);
    // The dark document surface uses near-black neutral tokens; keep each channel in the dark range.
    expect(
      channels.every((channel) => channel < 64),
      measurements.backgroundColor,
    ).toBe(true);
  }
}

test("side panel uses a consistent unconfigured status and settings surface", async ({
  extension,
  providerServer,
}) => {
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 400, height: 900 });
  await expectDocumentSurface(sidepanel);
  const status = sidepanel.locator(".wa-r9-run-state");
  await expectNoDuplicateInstantTooltips(sidepanel);
  await expect(status).toContainText("未连接模型");
  await expect(status).not.toContainText("就绪");
  await expect(status.locator("i")).toHaveCSS("background-color", "rgb(138, 90, 16)");
  await capture(sidepanel, "sidepanel-empty-400.png");

  await sidepanel.emulateMedia({ colorScheme: "dark" });
  await expectDocumentSurface(sidepanel, { dark: true });
  await capture(sidepanel, "sidepanel-dark-400.png");
  await sidepanel.emulateMedia({ colorScheme: "light" });
  for (const width of [320, 360, 400]) {
    await sidepanel.setViewportSize({ width, height: 820 });
    await capture(sidepanel, `sidepanel-light-${width}.png`);
    await sidepanel.emulateMedia({ colorScheme: "dark" });
    await capture(sidepanel, `sidepanel-dark-${width}.png`);
    await sidepanel.emulateMedia({ colorScheme: "light" });
  }

  await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
  for (const name of ["导出会话为 Markdown", "导出会话为 JSON", "打开文件工作区", "压缩上下文"]) {
    const item = sidepanel.getByRole("menuitem", { name });
    await expect(item).toBeVisible();
    await expect(item.locator("span").last()).toHaveText(name);
    await expect(item).toHaveCSS("opacity", "1");
    const contrast = await item.evaluate((button) => {
      const parse = (value: string) => value.match(/[\d.]+/gu)?.map(Number) ?? [];
      const luminance = (value: string) => {
        const channels = parse(value)
          .slice(0, 3)
          .map((channel) => {
            const normalized = channel / 255;
            return normalized <= 0.04045
              ? normalized / 12.92
              : ((normalized + 0.055) / 1.055) ** 2.4;
          });
        const [red = 0, green = 0, blue = 0] = channels;
        return red * 0.2126 + green * 0.7152 + blue * 0.0722;
      };
      const foreground = luminance(getComputedStyle(button).color);
      const menu = button.parentElement;
      if (!menu) throw new Error("More actions menu item has no menu container");
      const background = luminance(getComputedStyle(menu).backgroundColor);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  }
  await sidepanel.keyboard.press("Escape");
  await sidepanel.keyboard.press("Escape");
  await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
  await sidepanel.getByRole("menuitem", { name: "设置" }).click();
  await expect(sidepanel.locator(".wa-settings-sidepanel")).toBeVisible();
  await expectNoDuplicateInstantTooltips(sidepanel);
  await capture(sidepanel, "sidepanel-settings.png");
  await sidepanel.close();

  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 1024, height: 900 });
  await options.getByRole("button", { name: "自定义扩展" }).click();
  const sourcePermission = options.locator(".wa-switch-line").filter({ hasText: "页面源码" });
  const sourceDescription = sourcePermission.locator("small");
  await expect(sourceDescription).toContainText("JavaScript Overlay 还需增强页面控制权限。");
  await expect(sourceDescription).toHaveCSS("white-space", "normal");
  const sourceDescriptionBox = await sourceDescription.boundingBox();
  if (!sourceDescriptionBox) throw new Error("Page source description is not laid out");
  expect(sourceDescriptionBox.height).toBeGreaterThan(18);
  await options.close();
  const optionsSurface = await extension.openExtensionPage("options.html");
  await optionsSurface.setViewportSize({ width: 1000, height: 900 });
  await expectNoDuplicateInstantTooltips(optionsSurface);
  await expectDocumentSurface(optionsSurface);
  await optionsSurface.emulateMedia({ colorScheme: "dark" });
  await expectDocumentSurface(optionsSurface, { dark: true });
  await capture(optionsSurface, "options-dark.png");
  await optionsSurface.close();

  await extension.configureProvider(providerServer.primaryUrl);
  const configured = await extension.openExtensionPage("sidepanel.html");
  await expect(configured.locator(".wa-r9-template-list > button").first()).toBeVisible();
  await capture(configured, "sidepanel-empty-configured-400.png");
});

test("page panel shares R11 empty state, sized icons, and compact header actions", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.setViewportSize({ width: 400, height: 860 });
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = page.locator(".wa-page-panel");
  await expect(panel).toBeVisible();
  await expectNoDuplicateInstantTooltips(page);
  const toolsButton = page.locator(".af-tools");
  await expect(toolsButton).toHaveCSS("position", "absolute");

  const workbenchButton = panel.getByRole("button", { name: "工作台" });
  await workbenchButton.click();
  const history = page.getByRole("dialog", { name: "工作台" });
  await expect(history).toBeVisible();
  await expectNoDuplicateInstantTooltips(page);
  const historyClose = history.getByRole("button", { name: "关闭工作台" });
  await historyClose.evaluate((button) => button.setAttribute("title", "关闭"));
  await expect(expectNoDuplicateInstantTooltips(page)).rejects.toThrow();
  await historyClose.evaluate((button) => button.removeAttribute("title"));
  await expectNoDuplicateInstantTooltips(page);

  await history.getByRole("tab", { name: "任务" }).click();
  const taskPanel = history.getByRole("tabpanel", { name: "任务" });
  await expect(taskPanel).toBeVisible();
  await expectNoDuplicateInstantTooltips(page);
  for (const button of await taskPanel.locator("button.wa-task-action").all()) {
    await expect(button).toHaveAttribute("data-tip");
    await expect(button).not.toHaveAttribute("title");
  }

  await history.getByRole("tab", { name: "会话" }).click();
  const conversationActions = history.locator(".wa-conversation-list .wa-conversation-action");
  if ((await conversationActions.count()) > 0) {
    await conversationActions.first().click();
    await history.getByRole("menuitem", { name: /^重命名/u }).click();
    const saveName = history.getByRole("button", { name: "保存会话名称" });
    await expect(saveName).toHaveAttribute("data-tip", "保存会话名称");
    await expect(saveName).not.toHaveAttribute("title");
    await expectNoDuplicateInstantTooltips(page);
  }
  await historyClose.click();

  const contentStyles = await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("[data-web-assist-root]");
    const styles = [...(host?.shadowRoot?.querySelectorAll("style") ?? [])]
      .map((style) => style.textContent ?? "")
      .join("\n");
    const mount = host?.shadowRoot?.querySelector<HTMLElement>(".wa-page-root");
    return {
      token: mount ? getComputedStyle(mount).getPropertyValue("--wa-accent").trim() : "",
      hasSharedComponentRules: styles.includes(".wa-chat-shell"),
      hasButtonReset: styles.includes("appearance:none") || styles.includes("appearance: none"),
    };
  });
  expect(contentStyles.token).not.toBe("");
  expect(contentStyles.hasSharedComponentRules).toBe(true);
  expect(contentStyles.hasButtonReset).toBe(true);
  const template = panel.locator(".wa-r9-template-list > button").first();
  await expect(template).toBeVisible();
  await expect(template).toHaveCSS("display", "flex");
  const templateLayout = await template.evaluate((button) => {
    const icon = button.querySelector("svg");
    const label = button.querySelector("span");
    if (!icon || !label) throw new Error("Quick-start icon or label is missing");
    const iconBox = icon.getBoundingClientRect();
    const labelBox = label.getBoundingClientRect();
    return {
      gap: Number.parseFloat(getComputedStyle(button).columnGap),
      iconWidth: iconBox.width,
      separation: labelBox.left - iconBox.right,
    };
  });
  expect(templateLayout.iconWidth).toBe(40);
  expect(templateLayout.gap).toBeGreaterThanOrEqual(8);
  expect(templateLayout.separation).toBeGreaterThanOrEqual(templateLayout.gap);
  await capture(page, "page-empty-400.png");

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(template).toBeVisible();
  await capture(page, "page-empty-320.png");
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "page-dark-narrow-320.png");
  await page.emulateMedia({ colorScheme: "light" });

  const header = panel.locator(".wa-chat-header");
  const iconButtons = header.locator("button");
  const iconMetrics = await iconButtons.evaluateAll((buttons) =>
    buttons
      .map((button) => {
        const rect = button.getBoundingClientRect();
        const icon = button.querySelector("svg");
        const iconRect = icon?.getBoundingClientRect();
        return {
          name: button.getAttribute("aria-label"),
          width: rect.width,
          height: rect.height,
          iconWidth: iconRect?.width,
          iconHeight: iconRect?.height,
          centerDeltaX: iconRect
            ? Math.abs((iconRect.left + iconRect.right - rect.left - rect.right) / 2)
            : undefined,
          centerDeltaY: iconRect
            ? Math.abs((iconRect.top + iconRect.bottom - rect.top - rect.bottom) / 2)
            : undefined,
        };
      })
      .filter((metric) => metric.width > 0 && metric.height > 0),
  );
  expect(iconMetrics.length).toBeGreaterThan(0);
  for (const metric of iconMetrics) {
    expect(metric.width, metric.name ?? "header button").toBe(28);
    expect(metric.height, metric.name ?? "header button").toBe(28);
    if (metric.iconWidth !== undefined) {
      expect(metric.iconWidth, metric.name ?? "header icon").toBe(16);
      expect(metric.iconHeight, metric.name ?? "header icon").toBe(16);
      expect(metric.centerDeltaX, metric.name ?? "header icon horizontal center").toBeLessThan(1);
      expect(metric.centerDeltaY, metric.name ?? "header icon vertical center").toBeLessThan(1);
    }
  }
  await capture(page, "page-header-320.png");
  const moreButton = header.getByRole("button", { name: "更多对话操作" });
  await moreButton.hover();
  const tooltip = await moreButton.evaluate((button) => ({
    content: getComputedStyle(button, "::after").content,
    nativeTitle: button.getAttribute("title"),
  }));
  expect(tooltip.content).toContain("更多对话操作");
  expect(tooltip.nativeTitle).toBeNull();
  await expect
    .poll(() => moreButton.evaluate((button) => getComputedStyle(button, "::after").opacity))
    .toBe("1");
  await capture(page, "page-header-hover-320.png");

  await moreButton.click();
  await expect(moreButton).toHaveAttribute("aria-expanded", "true");
  await moreButton.hover();
  expect(await moreButton.evaluate((button) => getComputedStyle(button, "::after").display)).toBe(
    "none",
  );
  const menu = page.getByRole("menu");
  await expectNoDuplicateInstantTooltips(page);
  await expect(menu.getByRole("menuitem", { name: "导出会话为 Markdown" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "更多操作" })).toHaveCount(0);
  const markdown = menu.getByRole("menuitem", { name: "导出会话为 Markdown" });
  await expect(markdown).not.toHaveAttribute("data-tip");
  await expect(markdown).not.toHaveAttribute("title");
  await expect(markdown.locator("span")).toHaveText("导出会话为 Markdown");
  const labelledItems = ["导出会话为 JSON", "打开文件工作区", "压缩上下文"];
  for (const name of labelledItems) {
    const item = menu.getByRole("menuitem", { name });
    await expect(item).not.toHaveAttribute("data-tip");
    await expect(item).not.toHaveAttribute("title");
    await expect(item.locator("span")).toHaveText(name);
  }
  await expect
    .poll(() => markdown.evaluate((button) => getComputedStyle(button, "::after").content))
    .toBe("none");
  const json = menu.getByRole("menuitem", { name: "导出会话为 JSON" });
  const files = menu.getByRole("menuitem", { name: "打开文件工作区" });
  const compact = menu.getByRole("menuitem", { name: "压缩上下文" });
  await expect(markdown).toBeDisabled();
  await expect(json).toBeDisabled();
  await expect(files).toBeDisabled();
  await expect(compact).toBeDisabled();
  for (const item of [markdown, json, files, compact]) {
    await expect(item.locator("svg")).toHaveJSProperty("clientWidth", 16);
    await expect(item.locator("svg")).toHaveJSProperty("clientHeight", 16);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();

  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("检查 tooltip 布局");
  await panel.getByRole("button", { name: "发送指令" }).click();
  const messageActions = panel.locator(".wa-message-actions").first();
  await expect(messageActions).toBeAttached();
  const action = messageActions.locator("button[data-tip]").first();
  await messageActions.locator("xpath=..").hover();
  const scrollBoundary = panel.locator('[data-testid="message-scroll-boundary"]');
  const beforeHover = await scrollBoundary.evaluate((element) => ({
    width: element.scrollWidth,
    height: element.scrollHeight,
  }));
  await action.hover();
  const afterHover = await scrollBoundary.evaluate((element) => ({
    width: element.scrollWidth,
    height: element.scrollHeight,
  }));
  expect(afterHover).toEqual(beforeHover);
  expect(await action.evaluate((button) => getComputedStyle(button, "::before").content)).toBe(
    "none",
  );
  await capture(page, "page-message-action-tooltip-320.png");

  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await page.getByRole("menuitem", { name: "关闭本页 Web Assist" }).click();
  const confirmDismiss = page.getByRole("alertdialog", { name: "关闭本页 Web Assist" });
  await expect(confirmDismiss).toBeVisible();
  await expectNoDuplicateInstantTooltips(page);
  await capture(page, "page-dismiss-confirmation.png");
  await confirmDismiss.getByRole("button", { name: "取消", exact: true }).click();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "page-dark-wide.png");
  await page.emulateMedia({ colorScheme: "light" });
  await panel.getByRole("button", { name: "最大化对话面板" }).click();
  await expect(panel).toHaveClass(/is-maximized/u);
  await capture(page, "page-maximized.png");

  await page.locator(".wa-chat-header").getByRole("button", { name: "最小化为迷你条" }).click();
  await expect(page.locator("[data-mini-hud]")).toBeVisible();
  const hudTooltip = page.locator("[data-mini-hud] [data-tip]").first();
  await hudTooltip.hover();
  await expect(hudTooltip).toHaveAttribute("data-tip-placement", "top");
  const hudTooltipGeometry = await hudTooltip.evaluate((button) => ({
    bottom: button.getBoundingClientRect().bottom,
    viewportHeight: window.innerHeight,
    tooltipBottom: getComputedStyle(button, "::after").bottom,
  }));
  expect(hudTooltipGeometry.bottom + 28).toBeGreaterThan(hudTooltipGeometry.viewportHeight);
  expect(hudTooltipGeometry.tooltipBottom).not.toBe("auto");
  await expectNoDuplicateInstantTooltips(page);
  await capture(page, "page-mini-hud.png");
});

test("desktop page panel resizes from every edge and keeps the wide overflow menu flat", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = page.locator(".wa-page-panel");
  await expect(panel).toBeVisible();
  const initial = await panel.boundingBox();
  const title = await panel.locator(".wa-chat-header h1").boundingBox();
  if (!initial || !title) throw new Error("desktop panel geometry is missing");
  const startX = title.x + Math.min(12, title.width / 2);
  const startY = title.y + title.height / 2;
  const deltaX = (1280 - initial.width) / 2 - initial.x;
  const deltaY = (860 - initial.height) / 2 - initial.y;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 6 });
  await page.mouse.up();

  const handles = panel.locator(".wa-panel-resize");
  await expect(handles).toHaveCount(8);
  const metrics = await handles.evaluateAll((items) =>
    items.map((item) => {
      const rect = item.getBoundingClientRect();
      const style = getComputedStyle(item);
      const grip = getComputedStyle(item, "::after");
      return {
        edge: item.getAttribute("data-edge"),
        position: style.position,
        cursor: style.cursor,
        hasGrip: [
          grip.borderTopWidth,
          grip.borderRightWidth,
          grip.borderBottomWidth,
          grip.borderLeftWidth,
        ].some((width) => width !== "0px"),
        tooltip: grip.content,
        width: rect.width,
        height: rect.height,
      };
    }),
  );
  for (const item of metrics) {
    expect(item.position, item.edge ?? "resize handle").toBe("absolute");
    expect(item.cursor, item.edge ?? "resize handle").toMatch(/resize/u);
    expect(item.tooltip).not.toContain("拖动调整面板大小");
    if (["nw", "ne", "se", "sw"].includes(item.edge ?? "")) {
      expect(item.hasGrip, `${item.edge} corner grip visibility`).toBe(item.edge === "se");
    }
    expect(item.width).toBeGreaterThan(0);
    expect(item.height).toBeGreaterThan(0);
  }
  for (const edge of ["nw", "ne", "sw", "se"]) {
    const control = panel.locator(`.wa-panel-resize[data-edge="${edge}"]`);
    await control.hover();
    const hasGrip = await control.evaluate((element) => {
      const style = getComputedStyle(element, "::after");
      return (
        style.content !== "none" &&
        [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ].some((width) => width !== "0px")
      );
    });
    expect(hasGrip, `${edge} hover grip visibility`).toBe(edge === "se");
  }
  let capturedLiveBadge = false;
  for (const edge of ["nw", "ne", "se", "sw", "n", "e", "s", "w"]) {
    const control = panel.locator(`.wa-panel-resize[data-edge="${edge}"]`);
    const before = await panel.boundingBox();
    const handle = await control.boundingBox();
    if (!before || !handle) throw new Error(`${edge} resize geometry is missing`);
    const centerX = handle.x + handle.width / 2;
    const centerY = handle.y + handle.height / 2;
    const deltaX = edge.includes("w") ? -24 : edge.includes("e") ? 24 : 0;
    const deltaY = edge.includes("n") ? -20 : edge.includes("s") ? 20 : 0;
    const drag = async (dx: number, dy: number) => {
      await page.mouse.move(centerX, centerY);
      await page.mouse.down();
      await page.mouse.move(centerX + dx, centerY + dy, { steps: 4 });
      if (["nw", "ne", "se", "sw"].includes(edge)) {
        const hasGrip = await control.evaluate((element) => {
          const style = getComputedStyle(element, "::after");
          return (
            style.content !== "none" &&
            [
              style.borderTopWidth,
              style.borderRightWidth,
              style.borderBottomWidth,
              style.borderLeftWidth,
            ].some((width) => width !== "0px")
          );
        });
        expect(hasGrip, `${edge} resize grip visibility`).toBe(edge === "se");
      }
      const badge = panel.locator(".wa-panel-size-badge");
      await expect(badge).toBeVisible();
      await expect(badge).toHaveAttribute("data-resizing", "true");
      const badgePosition = await badge.evaluate((element) => {
        const panelElement = element.closest<HTMLElement>(".wa-page-panel");
        const composer = panelElement?.querySelector<HTMLElement>(".wa-composer-card");
        if (!panelElement || !composer) return null;
        const panelBox = panelElement.getBoundingClientRect();
        const badgeBox = element.getBoundingClientRect();
        const composerBox = composer.getBoundingClientRect();
        return {
          centered:
            Math.abs(badgeBox.left + badgeBox.width / 2 - (panelBox.left + panelBox.width / 2)) <=
            2,
          // The idle composer has no caption row under the card any more.
          aboveComposer: badgeBox.bottom <= composerBox.top,
        };
      });
      expect(badgePosition).toEqual({ centered: true, aboveComposer: true });
      if (!capturedLiveBadge) {
        await capture(page, "page-resize-light-wide.png");
        capturedLiveBadge = true;
      }
      await page.mouse.up();
      await expect(badge).not.toHaveAttribute("data-resizing", "true", { timeout: 600 });
      await expect(badge).toHaveCount(0, { timeout: 600 });
    };
    await drag(deltaX, deltaY);
    const first = await panel.boundingBox();
    if (first && Math.abs(first.width + first.height - before.width - before.height) <= 10) {
      // The default panel nearly fills the viewport vertically. On a clamped edge, drag inward.
      await drag(-deltaX, -deltaY);
    }
    await expect
      .poll(async () => {
        const next = await panel.boundingBox();
        return next ? Math.abs(next.width + next.height - before.width - before.height) : 0;
      })
      .toBeGreaterThan(10);
  }
  const header = panel.locator(".wa-chat-header");
  await expect
    .poll(async () => (await header.boundingBox())?.width ?? 0)
    .toBeGreaterThanOrEqual(520);
  await page.emulateMedia({ colorScheme: "dark" });
  await capture(page, "page-resize-dark-wide.png");
  await capture(page, "page-dark-wide.png");
  await page.emulateMedia({ colorScheme: "light" });
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  const menu = page.getByRole("menu", { name: "更多对话操作" });
  await expect(menu.getByRole("menuitem", { name: "导出会话为 Markdown" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "更多操作" })).toHaveCount(0);
});
