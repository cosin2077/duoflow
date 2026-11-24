import { PRODUCT_NAME } from "@web-assist/brand";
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
  const open = page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` });
  await open.waitFor();
  const close = page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` });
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
  if (expectHeading) await expect(page.getByRole("heading", { name: PRODUCT_NAME })).toBeVisible();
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

test("keeps the side panel compact and synchronizes its chat preferences with Options", async ({
  extension,
}, testInfo) => {
  await giveSidePanelEditorOwnership(extension.page);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 360, height: 900 });
  await openSidePanelSettings(sidepanel);
  const categories = [
    ["模型与接口", "model"],
    ["Agent 安全", "agent"],
    ["快捷指令", "commands"],
    ["自动化通用", "general"],
  ] as const;
  const nav = sidepanel.getByRole("navigation", { name: "设置分类" });

  for (const [label, focus] of categories) {
    await nav.getByRole("button", { name: label, exact: true }).click();
    await expectSettingsFit(sidepanel, [], false);
    await expect(sidepanel.locator(".wa-provider-form")).toHaveCount(0);
    const openOptions = sidepanel.getByRole("button", { name: "在新标签页打开完整设置" });
    await expect(openOptions).toBeInViewport();
    await sidepanel.screenshot({ path: testInfo.outputPath(`quick-settings-${focus}-360.png`) });
    const opened = extension.context.waitForEvent("page");
    await openOptions.click();
    const options = await opened;
    try {
      await expect(options).toHaveURL(
        (url) => url.pathname === "/options.html" && url.searchParams.get("focus") === focus,
      );
      await expect(options.getByRole("navigation", { name: "设置分类" })).toBeVisible();
    } finally {
      await options.close();
    }
  }

  const sendMode = sidepanel.getByRole("combobox", { name: "运行中发送方式", exact: true });
  await selectOption(sendMode, "steer");
  const history = sidepanel.getByRole("combobox", { name: "压缩后的历史显示", exact: true });
  await selectOption(history, "full");
  await expect
    .poll(async () => {
      const { agent } = await extension.rpc<{
        agent: { runningSendMode: string; historyDisplayMode: string };
      }>("settings.get", {});
      return [agent.runningSendMode, agent.historyDisplayMode];
    })
    .toEqual(["steer", "full"]);

  const options = await extension.openExtensionPage("options.html");
  const optionsNav = options.getByRole("navigation", { name: "设置分类" });
  await optionsNav.getByRole("button", { name: "模型与 API 引擎" }).click();
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  const optionsHistory = options.getByRole("combobox", { name: "压缩后的历史显示", exact: true });
  await expect(optionsHistory).toHaveText("完整历史");
  await selectOption(optionsHistory, "context");
  await expect(history).toHaveText("模型上下文（推荐）");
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
    await options.getByLabel("打开侧栏快捷键").fill("alt+z");
    await options.getByLabel("打开侧栏快捷键").blur();
    await expect(options.getByText("所有更改已保存")).toBeVisible();
    await expect(options.getByLabel("打开侧栏快捷键")).toHaveValue("alt+z");
  } finally {
    await options.close();
  }
});
