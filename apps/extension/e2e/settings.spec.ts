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

test("keeps every advanced section reachable in the Options categories", async ({ extension }) => {
  const options = await extension.openExtensionPage("options.html");
  const navigation = options.getByRole("navigation", { name: "设置分类" });
  const categories = {
    "Agent 安全护栏": ["capabilities", "native-permissions", "browser-control"],
    "模型与 API 引擎": ["provider", "native-provider"],
    斜杠指令与技能: [
      "slash-commands",
      "starter-templates",
      "extensions",
      "page-extensions",
      "page-source-control",
    ],
    通用与数据管理: [
      "status",
      "about",
      "conversation-export",
      "trajectory",
      "reflections",
      "runtime",
      "services",
      "native-services",
      "apps-runtime",
      "extension-state",
      "local-backup",
    ],
  } as const;
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  for (const width of [805, 1280]) {
    await options.setViewportSize({ width, height: 1000 });
    for (const [name, sections] of Object.entries(categories)) {
      await navigation.getByRole("button", { name, exact: true }).click();
      expect(await options.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      for (const key of Object.values(categories).flat()) {
        const element = options.locator(`[data-settings-section="${key}"]`).first();
        await expect(element, key).toHaveCount(1);
        if ((sections as readonly string[]).includes(key)) await expect(element, key).toBeVisible();
        else await expect(element, key).toBeHidden();
      }
    }
  }
});

async function expectNarrowSectionReachable(page: Page, sectionKey: string) {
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
      };
    }, sectionKey);
    expect(visible.top).toBeLessThanOrEqual(previousEnd + 1);
    expect(visible.bottom).toBeGreaterThan(visible.top);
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
    await sidepanel.getByRole("switch", { name: "显示高级选项" }).check();
    const categories = [
      {
        category: "模型与接口",
        section: "推理服务商",
        // Native provider options carry the advanced marker and remain hidden by default.
        keys: ["provider", "native-provider"],
      },
      {
        category: "Agent 安全",
        section: "能力开关",
        keys: ["capabilities", "native-permissions", "browser-control"],
      },
      {
        category: "快捷指令",
        section: "自定义扩展",
        keys: [
          "extensions",
          "page-extensions",
          "page-source-control",
          "slash-commands",
          "starter-templates",
        ],
      },
      {
        category: "自动化通用",
        section: "服务与备份",
        keys: [
          "extension-state",
          "local-backup",
          "services",
          "apps-runtime",
          "native-services",
          "about",
          "runtime",
          "shortcuts",
          "conversation-export",
          "trajectory",
          "reflections",
        ],
      },
    ] as const;
    const navigation = sidepanel.getByRole("navigation", { name: "设置分类" });
    const allKeys = categories.flatMap(({ keys }) => [...keys]);
    // settings-redesign.spec covers every category at 320/360/400; retain one 360px
    // viewport here to check reachability of content below the fold.
    for (const width of [360]) {
      await sidepanel.setViewportSize({ width, height: 900 });
      await expect(navigation).toBeVisible();
      for (const { category, keys } of categories) {
        await navigation.getByRole("button", { name: category, exact: true }).click();
        if (category === "自动化通用") {
          await sidepanel.getByText("编辑快捷键与标注", { exact: true }).click();
          await expect(sidepanel.getByRole("switch", { name: "使用 Mini HUD" })).toHaveCount(1);
        }
        await expectSettingsFit(sidepanel, [], false);
        const visibleKeys = new Set<string>(keys);
        for (const key of allKeys) {
          const target = sidepanel.locator(`[data-settings-section="${key}"]`).first();
          if (visibleKeys.has(key)) await expect(target).toBeVisible();
          else await expect(target).toBeHidden();
        }
        const scroller = sidepanel.locator(".wa-set-scroll");
        for (const key of keys) await expectNarrowSectionReachable(sidepanel, key);
        await scroller.evaluate((element) => {
          element.scrollTop = 0;
        });
        if (category === "模型与接口") {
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
          await expect(sidepanel.getByLabel("搜索 API Key", { exact: true })).toBeVisible();
        }
        if (category === "快捷指令") {
          const presets = sidepanel.locator('[data-settings-section="starter-templates"]');
          const addTemplate = presets.getByRole("button", { name: "添加模板" });
          await addTemplate.scrollIntoViewIfNeeded();
          await expect(addTemplate).toBeInViewport({ ratio: 1 });
          await scroller.evaluate((element) => {
            element.scrollTop = 0;
          });
        }
        if (category === "自动化通用") {
          const nativeServices = sidepanel.getByRole("region", {
            name: "Chrome 原生服务、数据与诊断",
          });
          for (const name of ["Native Companion", "Google Drive 备份"]) {
            await expect(nativeServices.getByRole("region", { name, exact: true })).toBeVisible();
          }
          await sidepanel.getByText("管理备份与诊断", { exact: true }).click();
          await expect(sidepanel.getByRole("button", { name: "选择文件" })).toBeVisible();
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

test("connects to the HTTP Server while keeping archive ownership separate", async ({
  extension,
  providerServer,
}) => {
  const options = await extension.openExtensionPage("options.html");
  const userServerUrl = `${providerServer.primaryUrl}/remote/assist`;
  try {
    await options
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "通用与数据管理", exact: true })
      .click();
    await options.getByRole("checkbox", { name: "显示高级选项" }).check();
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

    await options.getByText("编辑快捷键与标注", { exact: true }).click();
    await options.getByLabel("面板快捷键").fill("alt+z");
    await options.getByLabel("面板快捷键").blur();
    await expect(options.getByText("所有更改已保存")).toBeVisible();
    await expect(options.getByLabel("面板快捷键")).toHaveValue("alt+z");
  } finally {
    await options.close();
  }
});
