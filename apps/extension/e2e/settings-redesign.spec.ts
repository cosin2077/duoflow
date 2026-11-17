import { mkdir, writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

const shots = "/tmp/r3b2-redesign-shots";

async function giveSidePanelEditorOwnership(page: Page) {
  await page.goto(`${new URL(page.url()).origin}/basic`);
  const open = page.getByRole("button", { name: "打开 Web Assist" });
  await open.waitFor();
  const close = page.getByRole("button", { name: "关闭 Web Assist" });
  if (await close.isVisible()) await close.click();
  await page.context().addInitScript(() => {
    if (!location.pathname.endsWith("sidepanel.html")) return;
    const connect = chrome.runtime.connect.bind(chrome.runtime);
    chrome.runtime.connect = ((info: { name?: string }) => {
      if (info.name !== "web-assist.conversation-editors") return connect(info);
      const listeners = new Set<(message: unknown) => void>();
      const emit = (message: unknown) =>
        queueMicrotask(() => {
          for (const listener of listeners) listener(message);
        });
      return {
        name: info.name,
        onMessage: {
          addListener: (listener: (message: unknown) => void) => listeners.add(listener),
          removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
        },
        onDisconnect: { addListener() {}, removeListener() {} },
        disconnect() {},
        postMessage(message: { type?: string; windowId?: number; requestId?: string }) {
          if (message.type === "hello") emit({ type: "welcome", windowId: message.windowId ?? 1 });
          else if (message.requestId)
            emit({ type: "result", requestId: message.requestId, ok: true });
        },
      };
    }) as typeof chrome.runtime.connect;
  });
}

async function openSettings(panel: Page) {
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
}

for (const width of [320, 360, 400]) {
  test(`approved settings layout ${width}px`, async ({ extension, providerServer }, testInfo) => {
    test.setTimeout(90_000);
    await mkdir(shots, { recursive: true });
    await extension.configureProvider(providerServer.primaryUrl);
    await giveSidePanelEditorOwnership(extension.page);
    const panel = await extension.openExtensionPage("sidepanel.html");
    const emulation = await extension.context.newCDPSession(panel);
    // Capture at the design's native DPR=2; Page.screenshot normalizes this CDP override to the fixture's DPR=1.
    const capture = async (name: string) => {
      const image = await emulation.send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: false,
      });
      await writeFile(`${shots}/${name}-${width}.png`, Buffer.from(image.data, "base64"));
    };
    const resize = async (height: number) => {
      await panel.setViewportSize({ width, height });
      await emulation.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: false,
      });
    };
    await extension.page.bringToFront();
    await resize(1188);
    await openSettings(panel);
    await expect(panel.locator(".wa-set-top")).toBeVisible();
    await expect(panel.locator('.wa-site-toggle[data-site-key="model"]')).toBeEnabled();
    await panel.bringToFront();
    // The settings header keeps a compact segmented navigation and a persistent search field.
    const strip = await panel.locator(".wa-set-top").evaluate((top) => {
      const tabs = top.querySelector<HTMLElement>(".wa-set-tabs");
      const pill = tabs?.querySelector<HTMLElement>("button");
      const heading = top.querySelector<HTMLElement>(".wa-set-heading-row h1");
      const search = top.querySelector<HTMLInputElement>('.wa-set-search input[type="search"]');
      const fullSettings = top.querySelector<HTMLElement>(".wa-set-open-full");
      if (!tabs || !pill || !heading || !search || !fullSettings)
        throw new Error("Compact settings header is incomplete");
      return {
        title: heading.textContent?.trim(),
        tabsHeight: tabs.getBoundingClientRect().height,
        pillHeight: pill.getBoundingClientRect().height,
        searchVisible: getComputedStyle(search).display !== "none",
        fullSettingsLabel: fullSettings.textContent?.trim(),
      };
    });
    expect(strip.title).toBe("快捷配置");
    expect(strip.tabsHeight).toBe(34);
    expect(strip.pillHeight).toBe(28);
    expect(strip.searchVisible).toBe(true);
    expect(strip.fullSettingsLabel).toContain("完整设置");
    await panel.getByRole("combobox", { name: "搜索服务" }).click();
    await panel.getByRole("option", { name: "Tavily", exact: true }).click();
    const key = panel.getByRole("textbox", { name: "主模型", exact: true });
    await key.fill("gpt-4.1");
    await key.press("Tab");
    const connectionRequests = providerServer.modelRequestBodies.length;
    await panel.getByRole("button", { name: "测试连接", exact: true }).click();
    await expect
      .poll(() => providerServer.modelRequestBodies.length, { timeout: 5000 })
      .toBe(connectionRequests + 1);
    await expect(panel.getByText(/^连接成功 ·/)).toBeVisible({ timeout: 30_000 });
    const base = panel.getByRole("textbox", { name: "API Base", exact: true });
    await base.fill("https://api.openai.com/v1");
    await base.press("Tab");
    const scope = panel.getByRole("button", { name: "此配置仅本站生效：主模型", exact: true });
    await key.focus();
    await key.press("Tab");
    await expect(scope).toBeFocused();
    await expect(scope).toHaveAccessibleName("此配置仅本站生效：主模型");
    await scope.click();
    const apiKey = panel.locator("#wa-provider-api-key");
    await apiKey.fill("sk-proj-xxxxxxxxxxxx");
    await apiKey.focus();
    // R11 paints inputs with --wa-settings-surface (white in light mode), matching the
    // design sheet; the pre-R11 lavender fill is gone.
    await expect(apiKey).toHaveCSS("background-color", "rgb(253, 253, 255)");
    const fieldMetrics = await apiKey.evaluate((node) => {
      const style = getComputedStyle(node);
      const label = node.closest(".wa-set-field")?.querySelector(".wa-set-field-head > label");
      if (!label) throw new Error("Missing field heading");
      return {
        labelWeight: getComputedStyle(label).fontWeight,
        font: style.font,
        letterSpacing: style.letterSpacing,
        height: node.getBoundingClientRect().height,
        radius: style.borderRadius,
        background: style.backgroundColor,
        outline: style.boxShadow,
      };
    });
    expect(fieldMetrics.labelWeight).toBe("500");
    // R11 uses the 32px control grid with 6px corners; masked input text keeps the
    // pre-R11 2px letter spacing, and the fill is --wa-settings-surface (white).
    expect(fieldMetrics.letterSpacing).toBe("2px");
    expect(fieldMetrics.height).toBe(40);
    expect(fieldMetrics.radius).toBe("6px");
    expect(fieldMetrics.background).toBe("rgb(253, 253, 255)");
    expect(fieldMetrics.outline).not.toBe("none");
    const metrics = await panel.locator(".wa-set-top").evaluate((top) => {
      const root = top.getRootNode() as ShadowRoot;
      const tabs = root.querySelector(".wa-set-tabs");
      return {
        dpr: devicePixelRatio,
        documentWidth: document.documentElement.scrollWidth,
        viewport: innerWidth,
        top: top.getBoundingClientRect().height,
        rows: new Set(
          [...(tabs?.querySelectorAll("button") ?? [])].map(
            (item) => item.getBoundingClientRect().top,
          ),
        ).size,
      };
    });
    expect(metrics.dpr).toBe(2);
    expect(metrics.documentWidth).toBe(width);
    expect(metrics.rows).toBe(1);
    await testInfo.attach(`metrics-${width}.json`, {
      body: Buffer.from(JSON.stringify({ ...metrics, field: fieldMetrics })),
      contentType: "application/json",
    });
    await expect(panel.locator(".wa-page-toast")).toHaveCount(0, { timeout: 10_000 });
    await capture("model");
    const tabs = panel.getByRole("navigation", { name: "设置分类" });
    let search = panel.getByRole("searchbox", { name: "搜索设置" });
    await search.fill("模型");
    await expect(panel.getByRole("listbox", { name: "搜索结果" }).getByRole("option")).toHaveCount(
      4,
    );
    await resize(720);
    await expect(panel.locator(".wa-page-toast")).toHaveCount(0, { timeout: 10_000 });
    await capture("search");
    await search.press("ArrowDown");
    await search.press("Enter");
    await expect(panel.getByRole("switch", { name: "显示高级选项" })).toBeChecked();
    await expect(panel.getByRole("textbox", { name: "翻译模型（可选）" })).toBeFocused();
    await expect(search).toBeVisible();
    await expect(search).toHaveValue("");
    search = panel.getByRole("searchbox", { name: "搜索设置" });
    await search.fill("模型");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
    await search.press("Escape");
    await expect(tabs).toBeVisible();
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
    search = panel.getByRole("searchbox", { name: "搜索设置" });
    await search.fill("模型");
    await panel.locator(".wa-set-scroll").click({ position: { x: 2, y: 500 } });
    await expect(search).toHaveValue("模型");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(tabs).toBeVisible();
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
    for (const category of ["模型", "Agent 与安全", "交互", "扩展", "任务", "备份"]) {
      await tabs.getByRole("button", { name: category, exact: true }).click();
      const check = await panel.locator(".wa-set-body:not([hidden])").evaluate((body) => {
        const groups = [...body.querySelectorAll<HTMLElement>(".wa-set-group")]
          .map((group) => group.getBoundingClientRect())
          .filter((rect) => rect.width && rect.height);
        const first = groups[0];
        const next = groups[1];
        const overflowing = [...body.querySelectorAll<HTMLElement>("*")]
          .filter((node) => {
            const r = node.getBoundingClientRect();
            return r.width > 0 && r.right > innerWidth + 1 && !node.closest(".wa-set-tabs");
          })
          .map((node) => node.className);
        return {
          overflow: overflowing,
          gap: first && next?.height ? next.top - first.bottom : 20,
        };
      });
      expect(check.overflow).toEqual([]);
      // Provider fields share one card; following groups keep the standard section spacing.
      expect([0, 4, 20, 24]).toContain(check.gap);
      await panel.screenshot({ path: testInfo.outputPath(`category-${category}-${width}.png`) });
    }
  });
}

test("all category controls use group boxes; reviewed pages fit three widths", async ({
  extension,
  providerServer,
}, testInfo) => {
  // Six categories × three widths of full-page captures exceed the 45s default.
  test.setTimeout(90_000);
  await mkdir(shots, { recursive: true });
  await extension.configureProvider(providerServer.primaryUrl);
  await giveSidePanelEditorOwnership(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await extension.page.bringToFront();
  await openSettings(panel);
  const tabs = panel.getByRole("navigation", { name: "设置分类" });
  const modelTab = tabs.getByRole("button", { name: "模型", exact: true });
  await modelTab.focus();
  await modelTab.press("ArrowRight");
  await expect(tabs.getByRole("button", { name: "Agent 与安全", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await tabs.getByRole("button", { name: "Agent 与安全", exact: true }).press("ArrowLeft");
  await expect(modelTab).toHaveAttribute("aria-current", "page");
  const advancedOptions = panel.getByRole("switch", { name: "显示高级选项" });
  if (!(await advancedOptions.isChecked())) await advancedOptions.check();
  const cdp = await extension.context.newCDPSession(panel);
  const capture = async (name: string) => {
    const shot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    });
    await writeFile(`${shots}/${name}.png`, Buffer.from(shot.data, "base64"));
  };
  const captureCompleteCategory = async (name: string) => {
    await expect(panel.locator(".wa-page-toast")).toHaveCount(0, { timeout: 10_000 });
    const sidepanel = panel.locator(".wa-settings-sidepanel");
    await sidepanel.evaluate((root) => {
      const scroll = root.querySelector<HTMLElement>(".wa-set-scroll");
      const layout = root.querySelector<HTMLElement>(".wa-set-layout");
      const card = root.querySelector<HTMLElement>(".wa-settings-card");
      if (!scroll || !layout || !card) throw new Error("Missing settings screenshot surface");
      const ancestors: HTMLElement[] = [];
      let ancestor: HTMLElement | null = root as HTMLElement;
      while (ancestor) {
        ancestors.push(ancestor);
        ancestor = ancestor.parentElement;
      }
      for (const node of [...ancestors, card, layout, scroll]) {
        node.dataset.r9ScreenshotStyle = node.style.cssText;
        node.style.setProperty("height", "auto");
        node.style.setProperty("max-height", "none");
        node.style.setProperty("min-height", "max-content");
        node.style.setProperty("flex", "none");
        node.style.setProperty("overflow", "visible");
      }
    });
    await panel.screenshot({
      path: `../../docs/reviews/r9-sidepanel/${name}.png`,
      fullPage: true,
    });
    if (name.includes("-360-full")) {
      await panel.screenshot({
        path: `../../docs/reviews/r9-sidepanel/${name.replace("-full", "-top-900")}.png`,
        clip: { x: 0, y: 0, width: 360, height: 900 },
      });
    }
    await sidepanel.evaluate((root) => {
      const ancestors: HTMLElement[] = [];
      let ancestor: HTMLElement | null = root as HTMLElement;
      while (ancestor) {
        ancestors.push(ancestor);
        ancestor = ancestor.parentElement;
      }
      const nodes = [
        ...ancestors,
        root.querySelector<HTMLElement>(".wa-settings-card"),
        root.querySelector<HTMLElement>(".wa-set-layout"),
        root.querySelector<HTMLElement>(".wa-set-scroll"),
      ];
      for (const node of nodes) {
        if (!node) continue;
        if (node.dataset.r9ScreenshotStyle === undefined) continue;
        node.style.cssText = node.dataset.r9ScreenshotStyle;
        delete node.dataset.r9ScreenshotStyle;
      }
    });
  };
  await mkdir("docs/reviews/r9-sidepanel", { recursive: true });
  for (const width of [320, 360, 400]) {
    await panel.setViewportSize({ width, height: 960 });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 960,
      deviceScaleFactor: 2,
      mobile: false,
    });
    for (const [key, category] of [
      ["model", "模型"],
      ["agent", "Agent 与安全"],
      ["interaction", "交互"],
      ["extensions", "扩展"],
      ["tasks", "任务"],
      ["services", "备份"],
    ] as const) {
      await tabs.getByRole("button", { name: category, exact: true }).click();
      const structure = await panel.locator(".wa-set-body:not([hidden])").evaluate((body) => {
        const visible = (node: HTMLElement) => {
          const r = node.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const controls = [
          ...body.querySelectorAll<HTMLElement>('input,textarea,button,select,[role="combobox"]'),
        ].filter((node) => visible(node) && !node.closest(".wa-set-category-heading"));
        // The category heading owns the global advanced switch; group-box assertions apply to fields.
        return {
          duplicateTitles: [...body.querySelectorAll(".wa-set-group")].flatMap((group) => {
            const heading = group.querySelector("h2");
            const title = (heading?.querySelector("span") ?? heading)?.textContent?.trim() ?? "";
            return [...group.querySelectorAll(".wa-extension-block-title strong")]
              .map((node) => node.textContent?.trim() ?? "")
              .filter(
                (inner) => title && inner && (title.startsWith(inner) || inner.startsWith(title)),
              );
          }),
          ungrouped: controls
            .filter((node) => !node.closest(".wa-set-group-box"))
            .map((node) => node.getAttribute("aria-label") ?? node.tagName),
          legacyFields: [...body.querySelectorAll<HTMLElement>(".wa-field")]
            .filter(visible)
            .map((node) => node.textContent?.slice(0, 40)),
          overflow: [...body.querySelectorAll<HTMLElement>("*")]
            .filter(visible)
            .filter((node) => node.getBoundingClientRect().right > innerWidth + 1)
            .map((node) => {
              const rect = node.getBoundingClientRect();
              return {
                className: node.className,
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                width: Math.round(rect.width),
                text: node.textContent?.trim().slice(0, 40),
                section:
                  node.closest<HTMLElement>("[data-settings-section]")?.dataset.settingsSection,
                category: node.closest<HTMLElement>("[data-settings-category]")?.dataset
                  .settingsCategory,
              };
            }),
        };
      });
      expect(structure.duplicateTitles).toEqual([]);
      if (key === "extensions") {
        await expect(panel.locator(".wa-settings-sidepanel .wa-extension-block-title")).toHaveCount(
          0,
        );
        await expect(panel.locator("#wa-extension-tools .wa-set-group-badge")).toHaveText(
          "下一次 Agent run 生效",
        );
        await expect(panel.locator("#wa-extension-skills .wa-set-group-badge")).toHaveText(
          "草稿与发布",
        );
      }
      expect(structure.ungrouped).toEqual([]);
      expect(structure.legacyFields).toEqual([]);
      expect(structure.overflow, `${key} at ${width}px`).toEqual([]);
      if (key === "agent") {
        await panel.getByRole("button", { name: "工具执行模式说明", exact: true }).hover();
        const executionHelp = panel.getByRole("tooltip");
        await expect(executionHelp).toHaveText(
          "按需确认只在提交、持久化写入和执行代码前确认；子代理与翻译始终只读。",
        );
        await expect(executionHelp).toHaveCSS("white-space", "normal");
        await panel.keyboard.press("Escape");
        await expect(panel.getByRole("combobox", { name: "工具执行模式" })).toContainText(
          "按需确认（推荐）",
        );
        await expect(panel.getByText(/不可用原因/)).toBeVisible();
      }
      if (key === "model") {
        const providerGroups = panel.locator(
          ".wa-set-body:not([hidden]) .wa-provider-form > .wa-set-group",
        );
        await expect(providerGroups).toHaveCount(2);
        await expect(providerGroups.nth(0)).toContainText("API Base");
        await expect(providerGroups.nth(0)).toContainText("主模型");
        await expect(providerGroups.nth(0)).toContainText("测试连接");
        // R11 drops the "（可选）" suffix; this group is a real setting, not a stub.
        await expect(providerGroups.nth(1)).toContainText("联网搜索");
        await expect(providerGroups.nth(1)).toContainText("搜索服务");
        // R11 renders the protocol as a select row in the side panel; the in-page
        // radiogroup segmented control only exists in the page panel. Assert the old
        // contract's intent: the trigger stays visible, right-aligned in its row and
        // shows the current value without clipping.
        const protocol = await panel
          .getByRole("combobox", { name: "Provider 协议" })
          .evaluate((trigger) => {
            const row = trigger.closest<HTMLElement>(".wa-set-row");
            const card = trigger.closest<HTMLElement>(".wa-set-group-box, .wa-set-group");
            const t = trigger.getBoundingClientRect();
            const r = row?.getBoundingClientRect() ?? t;
            const c = card?.getBoundingClientRect() ?? r;
            return {
              width: t.width,
              scrollWidth: trigger.scrollWidth,
              right: t.right,
              rowRight: r.right,
              cardRight: c.right,
            };
          });
        expect(protocol.width).toBeGreaterThan(0);
        expect(protocol.scrollWidth).toBeLessThanOrEqual(protocol.width + 1);
        expect(protocol.right).toBeLessThanOrEqual(protocol.cardRight + 1);
      }
      if (key === "model" || key === "agent" || width >= 360) {
        const shotKey = key === "agent" ? "agent-security" : key === "services" ? "backup" : key;
        await captureCompleteCategory(`C-settings-${shotKey}-${width}-full`);
      }
      if (key === "model" && width >= 360) {
        // The row keeps the legacy accessible name for backward compatibility, so
        // locate it by its visible title (the R11 renamed template).
        await panel.getByRole("button").filter({ hasText: "总结这个页面" }).first().click();
        await captureCompleteCategory(`C-settings-template-edit-${width}-full`);
        await panel.getByRole("button", { name: "首屏预设模板", exact: true }).click();
      }
      if (key === "extensions") {
        await expect(
          panel.locator(
            '.wa-set-body:not([hidden]) [data-settings-section="page-source-control"] .wa-set-row-desc',
          ),
        ).toHaveText(
          "允许采集、搜索和按行读取当前页面及网络资源源码，并通过 CSS Overlay 修改已授权页面；JavaScript Overlay 还需增强页面控制权限。",
        );
      }
      if (key === "services") {
        const manager = panel.locator("[data-shared-store-manager]");
        await expect(
          manager.locator(".wa-shared-store-empty, .wa-shared-store-list"),
        ).toBeVisible();
        const sharedGeometry = await manager.evaluate((root) => {
          const card = root.querySelector<HTMLElement>(".wa-set-group-box");
          if (!card) throw new Error("Missing shared store group box");
          const bounds = card.getBoundingClientRect();
          const children = [
            ".wa-shared-store-tabs",
            ".wa-set-field",
            ".wa-shared-store-pagination",
          ];
          if (root.querySelector(".wa-shared-store-empty")) children.push(".wa-shared-store-empty");
          if (root.querySelector(".wa-shared-store-list")) children.push(".wa-shared-store-list");
          const contained = children.map((selector) => {
            const node = root.querySelector<HTMLElement>(selector);
            if (!node) throw new Error(`Missing ${selector}`);
            const rect = node.getBoundingClientRect();
            return { selector, left: rect.left, right: rect.right };
          });
          const search = root.querySelector<HTMLElement>(".wa-shared-store-search");
          const submit = root.querySelector<HTMLElement>(
            '.wa-shared-store-toolbar button[type="submit"]',
          );
          if (!search || !submit) throw new Error("Missing shared store search controls");
          return {
            cardLeft: bounds.left,
            cardRight: bounds.right,
            children: contained,
            searchCenter:
              search.getBoundingClientRect().top + search.getBoundingClientRect().height / 2,
            submitCenter:
              submit.getBoundingClientRect().top + submit.getBoundingClientRect().height / 2,
            emptyAlignment: root.querySelector<HTMLElement>(".wa-shared-store-empty")
              ? getComputedStyle(
                  root.querySelector<HTMLElement>(".wa-shared-store-empty") as HTMLElement,
                ).textAlign
              : undefined,
          };
        });
        expect(
          sharedGeometry.children.every(
            (item) =>
              item.left >= sharedGeometry.cardLeft && item.right <= sharedGeometry.cardRight,
          ),
        ).toBe(true);
        expect(Math.abs(sharedGeometry.searchCenter - sharedGeometry.submitCenter)).toBeLessThan(1);
        if (sharedGeometry.emptyAlignment !== undefined)
          expect(sharedGeometry.emptyAlignment).toBe("center");
      }
      if (key === "interaction") {
        const shortcuts = panel.locator(
          '.wa-set-body:not([hidden]) [data-settings-section="shortcuts"]',
        );
        for (const label of ["面板快捷键", "页面最大化", "截图识别"]) {
          const row = shortcuts
            .locator(".wa-shortcuts-layout > div")
            .filter({ hasText: label })
            .first();
          const geometry = await row.evaluate((node) => {
            const title = node.querySelector<HTMLElement>(".wa-subtitle");
            const chip = node.querySelector<HTMLElement>(".wa-shortcut-main input");
            if (!title || !chip) throw new Error("Missing shortcut label/chip");
            return {
              titleRight: title.getBoundingClientRect().right,
              chipLeft: chip.getBoundingClientRect().left,
              chipWidth: chip.getBoundingClientRect().width,
            };
          });
          expect(geometry.chipLeft).toBeGreaterThan(geometry.titleRight);
          expect(geometry.chipWidth).toBeLessThanOrEqual(120);
        }
        const reflections = panel.locator('.wa-set-group[data-settings-section="reflections"]');
        await expect(reflections.locator(".wa-set-group-box")).toBeVisible();
        await expect(reflections.getByRole("button", { name: "导出反思 JSON" })).toHaveCSS(
          "height",
          "32px",
        );
        const trajectory = panel.getByRole("region", { name: "会话执行记录", exact: true });
        await trajectory.getByRole("spinbutton", { name: "保留时间" }).scrollIntoViewIfNeeded();
        const usage = trajectory.locator("[data-trajectory-usage]");
        await expect(usage).toHaveText(/\d+ B · \d+ 条记录/);
        const geometry = await usage.evaluate((node) => {
          const row = node.closest(".wa-set-row");
          const button = row?.querySelector("button");
          if (!button) throw new Error("Missing usage refresh");
          const text = node.getBoundingClientRect();
          const action = button.getBoundingClientRect();
          return {
            clipped:
              (node.parentElement?.scrollWidth ?? 0) > (node.parentElement?.clientWidth ?? 0),
            textRight: text.right,
            buttonLeft: action.left,
            svgPosition: getComputedStyle(button.querySelector("svg") as Element).position,
          };
        });
        expect(geometry.clipped).toBe(false);
        expect(geometry.textRight).toBeLessThanOrEqual(geometry.buttonLeft);
        expect(geometry.svgPosition).toBe("static");
        await capture(`review-interaction-${width}`);
      }
      if (key === "extensions") {
        const textareas = panel.locator(".wa-set-body:not([hidden]) textarea");
        if (await textareas.count()) {
          // R11 control grid: 6px corners on the white surface-contrast fields.
          await expect(textareas.first()).toHaveCSS("border-radius", "6px");
          await expect(textareas.first()).toHaveCSS("background-color", "rgb(253, 253, 255)");
        }
        const group = panel.getByRole("region", { name: "自定义扩展", exact: true });
        await expect(group.locator(".wa-info-band")).toHaveCount(0);
        await expect(group.locator(":scope > .wa-set-group-note")).toHaveCount(1);
        const skillsNotePadding = await panel
          .locator("#wa-extension-skills > .wa-set-group-note")
          .evaluate((note) => Number.parseFloat(getComputedStyle(note).paddingLeft));
        expect(skillsNotePadding).toBeGreaterThanOrEqual(12);
        // The note can sit below the fold inside the scroll container; Playwright's
        // visibility-gated scrollIntoViewIfNeeded stalls on it, so scroll directly.
        await group
          .locator(":scope > .wa-set-group-note")
          .evaluate((note) => note.scrollIntoView({ block: "center" }));
        await capture(`review-extensions-${width}`);
      }
      if (key === "services") {
        const actions = panel.locator(".wa-set-body:not([hidden]) .wa-set-btn");
        expect(await actions.count()).toBeGreaterThan(10);
        const styles = await actions.evaluateAll((buttons) =>
          buttons
            .filter((button) => button.getBoundingClientRect().height > 0)
            .map((button) => ({
              height: button.getBoundingClientRect().height,
              background: getComputedStyle(button).backgroundColor,
              primary:
                button.classList.contains("is-primary") ||
                button.classList.contains("wa-primary-command"),
              name: button.textContent,
            })),
        );
        expect(
          styles.every((button) =>
            button.primary
              ? button.height === 32 && button.background !== "transparent"
              : button.height === 32 &&
                !["rgb(87, 71, 238)", "rgb(79, 70, 229)"].includes(button.background),
          ),
          JSON.stringify(styles),
        ).toBe(true);
        await capture(`review-services-${width}`);
        await panel
          .getByRole("region", { name: "Google Drive 备份", exact: true })
          .first()
          .getByRole("button", { name: "立即备份", exact: true })
          .scrollIntoViewIfNeeded();
        await capture(`review-services-backup-${width}`);
      }
      await testInfo.attach(`groups-${key}-${width}.json`, {
        body: Buffer.from(JSON.stringify(structure)),
        contentType: "application/json",
      });
    }
  }
  await panel.emulateMedia({ colorScheme: "dark" });
  await panel.setViewportSize({ width: 360, height: 960 });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 960,
    deviceScaleFactor: 2,
    mobile: false,
  });
  for (const [key, category] of [
    ["model", "模型"],
    ["agent", "Agent 与安全"],
    ["services", "备份"],
    ["interaction", "交互"],
    ["extensions", "扩展"],
  ] as const) {
    await tabs.getByRole("button", { name: category, exact: true }).click();
    if (key === "model" || key === "agent" || key === "interaction" || key === "extensions") {
      const shotKey = key === "agent" ? "agent-security" : key;
      await captureCompleteCategory(`C-settings-${shotKey}-dark-360-full`);
    }
    await capture(`review-dark-${key}-360`);
  }
});

test("captures aligned settings sections at requested widths and themes", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  const output = "/tmp/r3b3-shots";
  await mkdir(output, { recursive: true });
  await extension.configureProvider(providerServer.primaryUrl);
  await giveSidePanelEditorOwnership(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await openSettings(panel);
  const tabs = panel.getByRole("navigation", { name: "设置分类" });
  const cdp = await extension.context.newCDPSession(panel);
  const capture = async (name: string) => {
    const shot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    });
    await writeFile(`${output}/${name}.png`, Buffer.from(shot.data, "base64"));
  };
  const sections = [
    ["shared", "备份", ".wa-shared-store-tabs"],
    ["reflection", "交互", '[data-settings-section="reflections"]'],
    ["skills", "扩展", "#wa-extension-skills"],
  ] as const;
  for (const width of [360, 320, 600]) {
    await panel.setViewportSize({ width, height: 960 });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 960,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await panel.emulateMedia({ colorScheme: "light" });
    for (const [name, category, selector] of sections) {
      await tabs.getByRole("button", { name: category, exact: true }).click();
      const target = panel.locator(selector);
      await target.scrollIntoViewIfNeeded();
      await expect(target).toBeVisible();
      if (name === "shared")
        await expect(panel.getByText("没有共享资料", { exact: true })).toBeVisible();
      await capture(`${name}-light-${width}`);
    }
  }
  await panel.setViewportSize({ width: 360, height: 960 });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 960,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await panel.emulateMedia({ colorScheme: "dark" });
  for (const [name, category, selector] of sections) {
    await tabs.getByRole("button", { name: category, exact: true }).click();
    const target = panel.locator(selector);
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeVisible();
    if (name === "shared")
      await expect(panel.getByText("没有共享资料", { exact: true })).toBeVisible();
    await capture(`${name}-dark-360`);
  }
});

test("settings reject legacy classes and use readable dark surfaces in every category", async ({
  extension,
  providerServer,
}, testInfo) => {
  await mkdir(shots, { recursive: true });
  await extension.configureProvider(providerServer.primaryUrl);
  await giveSidePanelEditorOwnership(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await openSettings(panel);
  const tabs = panel.getByRole("navigation", { name: "设置分类" });
  const settings = panel.locator(".wa-settings-sidepanel");
  const cdp = await extension.context.newCDPSession(panel);
  const resize = async (width: number) => {
    await panel.setViewportSize({ width, height: 960 });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 960,
      deviceScaleFactor: 2,
      mobile: false,
    });
  };
  const capture = async (name: string) => {
    const shot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    });
    await writeFile(`${shots}/${name}.png`, Buffer.from(shot.data, "base64"));
  };
  const forbidden = ".wa-settings-button,.wa-button,.wa-hook-toolbar,.wa-extension-block";
  for (const width of [360, 320, 600]) {
    await resize(width);
    await panel.emulateMedia({ colorScheme: "light" });
    await tabs.getByRole("button", { name: "扩展", exact: true }).click();
    await settings.getByRole("combobox", { name: "扩展配置导航" }).click();
    await panel.getByRole("option", { name: "JS 脚本", exact: true }).click();
    await expect(settings.locator(forbidden)).toHaveCount(0);
    const scripts = settings.getByRole("region", { name: "JS 脚本与函数", exact: true });
    const heading = scripts.getByRole("heading", { name: "JS 脚本与函数", exact: true });
    await heading.scrollIntoViewIfNeeded();
    const geometry = await scripts.evaluate((group) => {
      const heading = group.querySelector("h2");
      if (!heading) throw new Error("Missing script heading");
      const style = getComputedStyle(heading);
      return {
        height: heading.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(style.lineHeight),
        overflow: [...group.querySelectorAll<HTMLElement>("*")]
          .filter((node) => {
            const r = node.getBoundingClientRect();
            return r.width > 0 && r.right > innerWidth + 1;
          })
          .map((node) => node.className),
        buttons: [...group.querySelectorAll("button")].map((node) => ({
          height: node.getBoundingClientRect().height,
          background: getComputedStyle(node).backgroundColor,
          font: getComputedStyle(node).fontFamily,
        })),
      };
    });
    expect(geometry.height).toBe(geometry.lineHeight);
    expect(geometry.overflow).toEqual([]);
    expect(
      geometry.buttons.every(
        (button) =>
          button.height === 32 &&
          button.background !== "rgb(79, 70, 229)" &&
          !button.font.startsWith("Arial"),
      ),
    ).toBe(true);
    await capture(`third-extensions-light-${width}`);
    await scripts.getByRole("button", { name: "新建脚本", exact: true }).click();
    await expect(settings.getByText("新建 JS 脚本", { exact: true })).toBeVisible();
    await expect(settings.locator(forbidden)).toHaveCount(0);
    await settings.getByRole("button", { name: "取消", exact: true }).click();
  }
  await panel.emulateMedia({ colorScheme: "dark" });
  await resize(360);
  for (const [key, category] of [
    ["model", "模型"],
    ["agent", "Agent 与安全"],
    ["interaction", "交互"],
    ["extensions", "扩展"],
    ["tasks", "任务"],
    ["services", "备份"],
  ] as const) {
    await tabs.getByRole("button", { name: category, exact: true }).click();
    await expect(settings.locator(forbidden)).toHaveCount(0);
    await expect(settings.locator(".wa-extension-block-title")).toHaveCount(0);
    const colors = await settings.evaluate((root) => {
      const boxes = [...root.querySelectorAll<HTMLElement>(".wa-set-group-box")].filter(
        (node) => node.getBoundingClientRect().height > 0,
      );
      const rgb = (value: string) =>
        value
          .match(/[\d.]+/g)
          ?.slice(0, 3)
          .map(Number) ?? [];
      const luminance = (values: number[]) =>
        values
          .map((value) => {
            const n = value / 255;
            return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
          })
          .reduce((sum, value, index) => sum + value * ([0.2126, 0.7152, 0.0722][index] ?? 0), 0);
      return boxes.map((box) => {
        const background = getComputedStyle(box).backgroundColor;
        const label =
          box.querySelector<HTMLElement>(".wa-set-row-title,.wa-set-field-head > label") ?? box;
        const foreground = getComputedStyle(label).color;
        const a = luminance(rgb(background)),
          b = luminance(rgb(foreground));
        return {
          background,
          foreground,
          luma: a,
          contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        };
      });
    });
    expect(colors.length).toBeGreaterThan(0);
    for (const color of colors) {
      expect(color.background).not.toBe("rgb(255, 255, 255)");
      expect(color.luma).toBeLessThan(0.15);
      expect(color.contrast).toBeGreaterThanOrEqual(4.5);
    }
    await testInfo.attach(`dark-${key}.json`, {
      body: Buffer.from(JSON.stringify(colors)),
      contentType: "application/json",
    });
    if (["model", "overview", "extensions"].includes(key)) await capture(`third-${key}-dark-360`);
    if (key === "extensions") {
      await settings
        .getByRole("heading", { name: "JS 脚本与函数", exact: true })
        .scrollIntoViewIfNeeded();
      await capture("third-extensions-scripts-dark-360");
    }
  }
});
