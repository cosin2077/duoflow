import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

const captureDir = resolve(process.cwd(), "../../docs/reviews/r9-sidepanel");

test.afterEach(({ providerServer }) => {
  delete providerServer.agentResponder;
});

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

test("R9 single-row header, overflow navigation, history, dark mode and screenshots", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await giveSidePanelEditorOwnership(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  panel.setDefaultTimeout(10_000);
  await mkdir(captureDir, { recursive: true });

  await expect(panel.locator(".wa-chat-header")).toBeVisible();
  await expect(panel.locator(".wa-chat-header")).toHaveJSProperty("clientHeight", 48);
  await panel.setViewportSize({ width: 400, height: 820 });
  await panel.screenshot({ path: resolve(captureDir, "A-chat-empty.png") });

  await panel.getByRole("button", { name: "管理首屏预设模板" }).click();
  await expect(panel.locator(".wa-r9-sub-header")).toContainText("设置");
  const settingsTabs = panel.getByRole("navigation", { name: "设置分类" });
  await expect(settingsTabs.getByRole("button", { name: "模型", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "总结当前页", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "模板名称" })).toBeVisible();
  await panel.screenshot({ path: resolve(captureDir, "C-settings-template-edit.png") });
  await panel.getByRole("button", { name: "首屏预设模板", exact: true }).click();
  const settingsShots = [
    ["模型", "C-settings-model.png"],
    ["Agent 与安全", "C-settings-agent-security.png"],
    ["交互", "C-settings-interaction.png"],
    ["扩展", "C-settings-extensions.png"],
    ["任务", "C-settings-tasks.png"],
    ["备份", "C-settings-backup.png"],
  ] as const;
  for (const [category, filename] of settingsShots) {
    await settingsTabs.getByRole("button", { name: category, exact: true }).click();
    await panel.screenshot({ path: resolve(captureDir, filename) });
  }
  await panel.setViewportSize({ width: 360, height: 820 });
  await panel.emulateMedia({ colorScheme: "dark" });
  await settingsTabs.getByRole("button", { name: "模型", exact: true }).click();
  await panel.screenshot({ path: resolve(captureDir, "C-settings-dark-360.png") });
  await panel.emulateMedia({ colorScheme: "light" });
  await panel.setViewportSize({ width: 400, height: 820 });
  await panel.getByRole("button", { name: "返回对话" }).click();

  const takeInput = panel.getByRole("button", { name: "在侧栏输入" });
  if (await takeInput.isVisible().catch(() => false)) await takeInput.click();
  providerServer.agentResponder = () => ({ hold: true, progress: "正在生成回复…" });
  const input = panel.getByRole("combobox", { name: "给 Agent 的指令" });
  const sendButton = panel.getByRole("button", { name: "发送指令", exact: true });
  await expect(sendButton).toBeDisabled();
  await input.fill("检查当前页面");
  await expect(sendButton).toBeEnabled();
  await input.fill("");
  await expect(sendButton).toBeDisabled();
  await panel
    .locator(".wa-conversation-empty-state button")
    .filter({ hasText: "总结这个页面" })
    .click();
  await expect(panel.locator(".wa-message-list")).toContainText("总结当前页面");
  await expect(panel.getByText("正在生成回复…", { exact: true })).toBeVisible();
  await panel.setViewportSize({ width: 400, height: 820 });
  await panel.screenshot({ path: resolve(captureDir, "B-chat-running.png") });
  await expect(panel.getByRole("button", { name: "停止任务" })).toBeVisible();

  const more = panel.getByRole("button", { name: "更多对话操作" });
  await more.click();
  const menu = panel.getByRole("menu", { name: "更多对话操作" });
  await expect(menu.getByRole("menuitem", { name: "历史会话" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "任务" })).toContainText("1");
  await expect(menu.getByRole("menuitem", { name: "页面源码" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "设置" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "固定到此标签页" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "导出本会话轨迹" })).toBeVisible();
  await panel.screenshot({ path: resolve(captureDir, "F-more-menu.png") });
  await menu.getByRole("menuitem", { name: "页面源码" }).click();
  await expect(panel.locator(".wa-r9-sub-header")).toContainText("页面源码");
  await panel.getByRole("button", { name: "返回对话" }).click();
  await menu.waitFor({ state: "detached" });

  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置" }).click();
  await expect(panel.locator(".wa-settings-sidepanel")).toBeVisible();
  await panel.getByRole("button", { name: "返回对话" }).click();

  await panel.getByRole("button", { name: "会话标题：打开历史与重命名" }).click();
  const history = panel.getByRole("dialog", { name: "历史会话" });
  await expect(history).toBeVisible();
  await expect(history.locator(".wa-conversation-row")).toHaveCount(1);
  await expect(history.getByRole("searchbox", { name: "搜索会话" })).toBeVisible();
  await history.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  await panel.screenshot({ path: resolve(captureDir, "F2-history.png") });
  await history.getByRole("menuitem", { name: /^切换到/u }).click();
  await expect(history).toBeHidden();

  await panel.setViewportSize({ width: 360, height: 820 });
  await panel.emulateMedia({ colorScheme: "dark" });
  await panel.screenshot({ path: resolve(captureDir, "G-dark-360.png") });
  await panel.emulateMedia({ colorScheme: "light" });
  await panel.setViewportSize({ width: 320, height: 820 });
  await expect
    .poll(() =>
      panel
        .locator(".wa-extension-shell")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    )
    .toBe(true);
  await panel.setViewportSize({ width: 400, height: 820 });
  await panel.getByRole("button", { name: "停止任务" }).click();
  const stopConfirm = panel.getByRole("alertdialog", { name: "停止当前任务？" });
  await expect(stopConfirm).toBeVisible();
  await stopConfirm.getByRole("button", { name: "确认停止" }).click();
});
