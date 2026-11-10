import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import { selectOption } from "./fixtures/select-option";

const sectionNames = [
  "配置状态",
  "模型与 API",
  "能力开关",
  "快捷键与标注",
  "自定义扩展",
  "服务与备份",
];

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

async function openSidePanelSettings(panel: Page) {
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
}

async function expectSettingsFit(page: Page, names = sectionNames, expectHeading = true) {
  if (expectHeading) await expect(page.getByRole("heading", { name: "Web Assist" })).toBeVisible();
  for (const name of names) {
    await expect(page.getByRole("region", { name })).toBeVisible();
  }
  const layout = await page.evaluate(() => ({
    innerWidth,
    scrollWidth:
      document.querySelector<HTMLElement>("#root")?.scrollWidth ??
      document.documentElement.scrollWidth,
    offenders: [
      ...(document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document).querySelectorAll(
        "*",
      ),
    ]
      .map((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          intentionallyScrollable: element.closest(".wa-settings-category-nav") !== null,
          tag: element.tagName.toLowerCase(),
          className: element.getAttribute("class") ?? "",
          left: Math.round(bounds.left),
          right: Math.round(bounds.right),
          width: Math.round(bounds.width),
        };
      })
      .filter(
        ({ intentionallyScrollable, left, right }) =>
          !intentionallyScrollable && (left < 0 || right > innerWidth),
      )
      .slice(0, 12),
  }));
  expect(layout.offenders, JSON.stringify(layout)).toEqual([]);
}

async function expectSharedSettingsSnapshots(page: Page, suffix: string, names: readonly string[]) {
  const surfaces = [
    ["status", page.getByRole("region", { name: "配置状态" })],
    ["provider", page.getByRole("region", { name: "模型与 API" })],
    ["capabilities", page.getByRole("region", { name: "能力开关" })],
    ["shortcuts", page.getByRole("region", { name: "快捷键与标注" })],
    ["extensions", page.getByRole("region", { name: "自定义扩展" })],
  ] as const;
  for (const [name, surface] of surfaces.filter(([name]) => names.includes(name))) {
    await expect(surface).toHaveScreenshot(`settings-${name}-${suffix}.png`, {
      animations: "disabled",
      maxDiffPixelRatio: 0.002,
    });
  }
}

test("keeps the complete settings flow aligned at options widths", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  const categories = [
    { name: "概览", category: "overview", keys: ["status", "about"], snapshot: "status" },
    {
      name: "模型",
      category: "model",
      keys: ["provider", "native-provider"],
      snapshot: "provider",
    },
    {
      name: "Agent 与安全",
      category: "agent",
      keys: ["capabilities", "native-permissions", "browser-control"],
      snapshot: "capabilities",
    },
    {
      name: "交互",
      category: "interaction",
      keys: ["appearance", "shortcuts", "conversation-export", "trajectory", "reflections"],
      snapshot: "shortcuts",
    },
    {
      name: "自定义扩展",
      category: "extensions",
      keys: ["extensions", "page-extensions", "page-source-control"],
      snapshot: "extensions",
    },
    { name: "任务", category: "tasks", keys: ["runtime"] },
    {
      name: "服务与备份",
      category: "services",
      keys: ["services", "native-services", "apps-runtime"],
    },
  ] as const;
  const allKeys = categories.flatMap(({ keys }) => [...keys]);
  const navigation = options.getByRole("navigation", { name: "设置分类" });
  try {
    for (const width of [805, 1280]) {
      await options.setViewportSize({ width, height: 1200 });
      await options.evaluate(() => scrollTo(0, 0));
      await options.getByRole("checkbox", { name: "显示高级选项" }).check();
      await expect(options.locator(".wa-page-toasts")).toHaveCount(0, { timeout: 8_000 });
      for (const optionsCategory of categories) {
        const { name, category, keys } = optionsCategory;
        const snapshot = "snapshot" in optionsCategory ? optionsCategory.snapshot : undefined;
        const categoryButton = navigation.getByRole("button", { name, exact: true });
        await categoryButton.click();
        await expect(categoryButton).toHaveAttribute("aria-current", "true");
        await expectSettingsFit(options, [], true);
        const categoryContents = await options
          .locator(".wa-settings-flow [data-settings-section]")
          .evaluateAll((elements) =>
            elements.map((element) => ({
              key: (element as HTMLElement).dataset.settingsSection ?? "",
              category: (element as HTMLElement).dataset.settingsCategory ?? "",
              visible: element.getBoundingClientRect().height > 0,
            })),
          );
        expect(
          categoryContents.some((section) => section.category === category && section.visible),
        ).toBe(true);
        for (const key of allKeys) {
          const matches = categoryContents.filter((content) => content.key === key);
          expect(matches.length, `expected section ${key} to exist`).toBeGreaterThan(0);
          for (const match of matches) expect(match.visible).toBe(keys.includes(key as never));
        }
        const geometry = await options.evaluate(() => {
          const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
          const flow = root.querySelector<HTMLElement>(".wa-settings-flow");
          const body = root.querySelector<HTMLElement>(".wa-settings-body");
          const settings = root.querySelector<HTMLElement>(".wa-settings-view");
          const card = root.querySelector<HTMLElement>(".wa-settings-view > .wa-settings-card");
          const nav = root.querySelector<HTMLElement>(".wa-settings-category-nav");
          const content = root.querySelector<HTMLElement>(".wa-options-content");
          const viewport = root.querySelector<HTMLElement>(".wa-settings-view");
          const section = root.querySelector<HTMLElement>(
            ".wa-settings-flow .wa-settings-section:not([hidden])",
          );
          const providerLabel = root.querySelector<HTMLElement>(
            ".wa-provider-form .wa-field > :is(.wa-field-label, span:first-child)",
          );
          const providerControl = root.querySelector<HTMLElement>(
            ".wa-provider-form .wa-field > input, .wa-provider-form .wa-field > .wa-secret-input",
          );
          const statusItems = [...root.querySelectorAll<HTMLElement>(".wa-status-grid > div")];
          const extensionNavigation = root.querySelector<HTMLElement>(".wa-settings-tabs");
          const extensionNavigationButtons = [
            ...root.querySelectorAll<HTMLElement>(".wa-settings-tabs > button"),
          ];
          const sectionBounds = [
            ...(flow?.querySelectorAll<HTMLElement>(
              ":scope > .wa-settings-section:not([hidden])",
            ) ?? []),
          ].map((item) => item.getBoundingClientRect());
          return {
            cardWidth: card?.getBoundingClientRect().width ?? 0,
            navRight: nav?.getBoundingClientRect().right ?? 0,
            contentLeft: content?.getBoundingClientRect().left ?? 0,
            contentWidth: content?.getBoundingClientRect().width ?? 0,
            viewportWidth: viewport?.getBoundingClientRect().width ?? 0,
            bodyOverflowY: body ? getComputedStyle(body).overflowY : "",
            pageBackground: settings ? getComputedStyle(settings).backgroundColor : "",
            sectionBackground: section ? getComputedStyle(section).backgroundColor : "",
            sectionRadius: section ? getComputedStyle(section).borderRadius : "",
            statusTops: statusItems.map((item) => Math.round(item.getBoundingClientRect().top)),
            labelRight: providerLabel?.getBoundingClientRect().right ?? 0,
            labelLeft: providerLabel?.getBoundingClientRect().left ?? 0,
            controlLeft: providerControl?.getBoundingClientRect().left ?? 0,
            extensionNavigationDisplay: extensionNavigation
              ? getComputedStyle(extensionNavigation).display
              : "",
            extensionNavigationColors: extensionNavigationButtons.map(
              (button) => getComputedStyle(button).color,
            ),
            maxSectionGap: Math.max(
              0,
              ...sectionBounds
                .slice(1)
                .map((bounds, index) => bounds.top - (sectionBounds[index]?.bottom ?? bounds.top)),
            ),
            flowHeight: flow?.getBoundingClientRect().height ?? 0,
          };
        });
        expect(geometry.cardWidth).toBeGreaterThanOrEqual(geometry.viewportWidth);
        expect(geometry.contentWidth).toBeLessThanOrEqual(1_560);
        expect(geometry.contentWidth).toBeGreaterThan(500);
        expect(geometry.navRight).toBeLessThan(geometry.contentLeft);
        expect(geometry.bodyOverflowY).toBe("visible");
        expect(geometry.pageBackground).toBe("rgb(247, 248, 252)");
        expect(geometry.sectionBackground).toBe("rgba(0, 0, 0, 0)");
        expect(geometry.sectionRadius).toBe("0px");
        expect(geometry.flowHeight).toBeGreaterThan(0);
        expect(geometry.maxSectionGap).toBeLessThanOrEqual(48);
        if (name === "概览") expect(new Set(geometry.statusTops).size).toBe(1);
        if (name === "模型") {
          if (width >= 1200)
            expect(geometry.controlLeft).toBeGreaterThanOrEqual(geometry.labelRight);
          else expect(geometry.controlLeft).toBeCloseTo(geometry.labelLeft, 0);
        }
        if (name === "自定义扩展") {
          expect(geometry.extensionNavigationDisplay).toBe("grid");
          expect(new Set(geometry.extensionNavigationColors).size).toBeGreaterThan(1);
        }
        if (width === 805 && snapshot) {
          await expect(options.locator(".wa-page-toasts")).toHaveCount(0, { timeout: 8_000 });
          await expectSharedSettingsSnapshots(options, "desktop", [snapshot]);
        }
      }
      if (width === 1280) {
        await expect(options.getByRole("button", { name: "紧凑" })).toHaveCount(0);
        await expect(options.getByRole("button", { name: "中等" })).toHaveCount(0);
        await expect(options.getByRole("button", { name: "宽松" })).toHaveCount(0);
        await options.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await expect
          .poll(() => options.evaluate(() => document.documentElement.scrollTop))
          .toBeGreaterThan(0);
        await options.evaluate(() => scrollTo(0, 0));
      }
      await options.screenshot({
        path: testInfo.outputPath(`options-${width}.png`),
        fullPage: true,
      });
    }
  } finally {
    await options.close();
  }
});

// The side panel clips long sections at its scroll container. Capture overlapping
// viewport slices as well as the existing section screenshot, so their lower
// content is compared on Linux without changing the unverified macOS baselines.
async function expectNarrowSectionSlices(page: Page, name: string, sectionKey: string) {
  const body = page.locator(".wa-set-scroll");
  const bounds = await body.evaluate((element, key) => {
    const section = element.querySelector<HTMLElement>(`[data-settings-section="${key}"]`);
    const discovery = element.closest(".wa-set-layout")?.querySelector<HTMLElement>(".wa-set-top");
    if (!section || !discovery) throw new Error(`Missing narrow settings section: ${key}`);
    const bodyRect = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(section);
    const box = section.getBoundingClientRect();
    const sectionRect = box.height ? box : range.getBoundingClientRect();
    const start = sectionRect.top - bodyRect.top + element.scrollTop;
    const end = sectionRect.bottom - bodyRect.top + element.scrollTop;
    // The new top lives outside the scroll container and does not reduce its visible height.
    const stickyHeight = Math.max(0, discovery.getBoundingClientRect().bottom - bodyRect.top);
    const step = element.clientHeight - stickyHeight - 100;
    if (step <= 0) throw new Error("Settings viewport is too small for overlapping screenshots");
    const first = Math.max(0, Math.floor(start - stickyHeight - 8));
    const last = Math.min(
      element.scrollHeight - element.clientHeight,
      Math.ceil(end - element.clientHeight),
    );
    return { start, end, first, last, step };
  }, sectionKey);
  let previousEnd = bounds.start;
  let index = 0;
  for (let offset = bounds.first; ; offset = Math.min(offset + bounds.step, bounds.last)) {
    await body.evaluate((element, scrollTop) => {
      element.scrollTop = scrollTop;
    }, offset);
    const visible = await body.evaluate((element, key) => {
      const section = element.querySelector<HTMLElement>(`[data-settings-section="${key}"]`);
      const discovery = element
        .closest(".wa-set-layout")
        ?.querySelector<HTMLElement>(".wa-set-top");
      if (!section || !discovery) throw new Error(`Missing narrow settings section: ${key}`);
      const bodyRect = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(section);
      const box = section.getBoundingClientRect();
      const sectionRect = box.height ? box : range.getBoundingClientRect();
      return {
        top: Math.max(
          sectionRect.top - bodyRect.top + element.scrollTop,
          discovery.getBoundingClientRect().bottom - bodyRect.top + element.scrollTop,
        ),
        bottom: Math.min(
          sectionRect.bottom - bodyRect.top + element.scrollTop,
          element.clientHeight + element.scrollTop,
        ),
        scrollTop: element.scrollTop,
      };
    }, sectionKey);
    expect(visible.top).toBeLessThanOrEqual(previousEnd + 1);
    expect(visible.bottom).toBeGreaterThan(visible.top);
    await expect(body).toHaveScreenshot(`settings-${name}-narrow-scroll-${++index}.png`, {
      animations: "disabled",
      maxDiffPixelRatio: 0.002,
    });
    expect(await body.evaluate((element) => element.scrollTop)).toBeCloseTo(visible.scrollTop, 0);
    previousEnd = visible.bottom;
    if (offset >= bounds.last) break;
  }
  expect(previousEnd).toBeGreaterThanOrEqual(bounds.end - 1);
}

test("keeps every settings section in the narrow side panel", async ({ extension }, testInfo) => {
  await giveSidePanelEditorOwnership(extension.page);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await openSidePanelSettings(sidepanel);
    const categories = [
      {
        category: "模型",
        section: "模型与 API",
        // Native provider options carry the advanced marker and remain hidden by default.
        keys: ["provider", "starter-templates"],
        snapshot: "provider",
      },
      {
        category: "Agent 与安全",
        section: "能力开关",
        keys: ["capabilities", "native-permissions", "browser-control", "extension-state"],
        snapshot: "capabilities",
      },
      {
        category: "交互",
        section: "快捷键与标注",
        keys: ["appearance", "shortcuts", "conversation-export", "trajectory", "reflections"],
        snapshot: "shortcuts",
      },
      {
        category: "扩展",
        section: "自定义扩展",
        keys: ["extensions", "page-extensions", "page-source-control"],
        snapshot: "extensions",
      },
      { category: "任务", section: "定时任务", keys: ["runtime"], snapshot: undefined },
      {
        category: "备份",
        section: "服务与备份",
        keys: ["services", "apps-runtime", "native-services", "about"],
        snapshot: undefined,
      },
    ] as const;
    const navigation = sidepanel.getByRole("navigation", { name: "设置分类" });
    const allKeys = categories.flatMap(({ keys }) => [...keys]);
    // settings-redesign.spec covers every category at 320/360/400; retain one 360px
    // viewport here for the legacy options/section handoff and stable slice snapshots.
    for (const width of [360]) {
      await sidepanel.setViewportSize({ width, height: 900 });
      await expect(navigation).toBeVisible();
      for (const { category, section, keys, snapshot } of categories) {
        await navigation.getByRole("button", { name: category, exact: true }).click();
        await expectSettingsFit(sidepanel, [section], false);
        const visibleKeys = new Set<string>(keys);
        for (const key of allKeys) {
          const target = sidepanel.locator(`[data-settings-section="${key}"]`);
          if (visibleKeys.has(key)) await expect(target).toBeVisible();
          else await expect(target).toBeHidden();
        }
        if (width === 360 && snapshot) {
          const region = sidepanel.getByRole("region", { name: section });
          await region.scrollIntoViewIfNeeded();
          await expect(region).toBeVisible();
          const [regionBox, scrollBox] = await Promise.all([
            region.boundingBox(),
            sidepanel.locator(".wa-set-scroll").boundingBox(),
          ]);
          await testInfo.attach(`settings-screenshot-geometry-${snapshot}`, {
            body: Buffer.from(JSON.stringify({ regionBox, scrollBox })),
            contentType: "application/json",
          });
          // Snapshot the fixed scroll viewport instead of the full-height region.
          // Playwright cannot settle an element larger than its scrolling viewport.
          await expect(sidepanel.locator(".wa-set-scroll")).toHaveScreenshot(
            `settings-${snapshot}-narrow.png`,
            {
              animations: "disabled",
              maxDiffPixelRatio: 0.002,
            },
          );
          if (
            process.platform === "linux" &&
            ["provider", "capabilities", "extensions"].includes(snapshot)
          ) {
            await expectNarrowSectionSlices(sidepanel, snapshot, snapshot);
          }
        }
        if (category === "模型") {
          const geometry = await sidepanel.evaluate(() => {
            const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
            const field = root.querySelector(".wa-provider-form .wa-set-field");
            const label = field?.querySelector(".wa-set-field-head > label");
            const control = field?.querySelector(".wa-set-seg,input,.wa-secret-input");
            if (!label || !control) throw new Error("Missing redesigned provider field");
            return {
              labelTop: Math.round(label.getBoundingClientRect().top),
              controlTop: Math.round(control.getBoundingClientRect().top),
            };
          });
          expect(geometry.controlTop).toBeGreaterThan(geometry.labelTop);
        }
        if (category === "备份") {
          const nativeServices = sidepanel.getByRole("region", {
            name: "Chrome 原生服务、数据与诊断",
          });
          for (const name of ["Native Companion", "Google Drive 备份", "数据与备份"]) {
            await expect(nativeServices.getByRole("region", { name, exact: true })).toBeVisible();
          }
          await expect(nativeServices.getByRole("button", { name: "选择文件" })).toBeVisible();
          const actionHeights = await nativeServices
            .locator(".wa-set-btn:visible")
            .evaluateAll((buttons) =>
              buttons.map((button) => button.getBoundingClientRect().height),
            );
          expect(actionHeights.length).toBeGreaterThan(0);
          expect(new Set(actionHeights)).toEqual(new Set([32]));
        }
        await sidepanel.screenshot({
          path: testInfo.outputPath(`sidepanel-${width}-${category}.png`),
          fullPage: true,
        });
      }
    }
  } finally {
    await sidepanel.close();
  }
});

test("captures the settings reference at the desktop reference width", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.setViewportSize({ width: 805, height: 1200 });
    await options.getByRole("checkbox", { name: "显示高级选项" }).check();
    await options
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "模型", exact: true })
      .click();
    await expectSettingsFit(options, [], true);
    const geometry = await options.locator(".wa-settings-view").evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const card = element.querySelector<HTMLElement>(".wa-settings-card");
      const body = element.querySelector<HTMLElement>(".wa-settings-body");
      return {
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
        cardHeight: Math.round(card?.getBoundingClientRect().height ?? 0),
        bodyClientHeight: body?.clientHeight ?? 0,
        bodyScrollHeight: body?.scrollHeight ?? 0,
        bodyOverflowY: body ? getComputedStyle(body).overflowY : "",
      };
    });
    expect(geometry.width).toBe(805);
    expect(geometry.height).toBeGreaterThan(1_200);
    expect(geometry.cardHeight).toBeGreaterThan(0);
    expect(geometry.bodyOverflowY).toBe("visible");
    expect(geometry.bodyScrollHeight).toBeLessThanOrEqual(geometry.bodyClientHeight + 1);
    await options.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await expect
      .poll(() => options.evaluate(() => document.documentElement.scrollTop))
      .toBeGreaterThan(0);
    await options.evaluate(() => scrollTo(0, 0));
    await options.screenshot({
      path: testInfo.outputPath("settings-reference-805.png"),
      fullPage: true,
    });
  } finally {
    await options.close();
  }
});

test("connects to the HTTP Server while keeping archive ownership separate", async ({
  extension,
  providerServer,
}) => {
  const options = await extension.openExtensionPage("options.html");
  const userServerUrl = `${providerServer.primaryUrl}/remote/assist`;
  try {
    await options
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "服务与备份", exact: true })
      .click();
    await options.getByLabel("Server 地址").fill(userServerUrl);
    await selectOption(options.getByLabel("鉴权方式"), "token");
    await options.getByLabel("Server Token", { exact: true }).fill("e2e-server-token");
    await expect(options.getByText("所有更改已保存")).toBeVisible();

    await options.getByRole("button", { name: "检测连接" }).click();
    await expect(options.locator(".wa-server-test-status")).toHaveText(
      "已连接 · 0.5.0 · 可用工具 0",
    );
    await expect(options.locator(".wa-service-status")).toHaveText("已连接 · 0.5.0 · 有工具诊断");
    await expect(options.getByRole("button", { name: /同步配置|从 Server 恢复/ })).toHaveCount(0);

    await options
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "交互", exact: true })
      .click();
    await options.getByLabel("面板快捷键").fill("alt+z");
    await options.getByLabel("面板快捷键").blur();
    await expect(options.getByText("所有更改已保存")).toBeVisible();
    await expect(options.getByLabel("面板快捷键")).toHaveValue("alt+z");
  } finally {
    await options.close();
  }
});
