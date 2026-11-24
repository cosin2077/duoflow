import { PRODUCT_NAME } from "@web-assist/brand";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";
import { installVisualSeed, visualTime } from "./helpers/r11-seed";
import { captureWidths, compareDesign, inspectKeyboard, reviewRoot } from "./helpers/r11-visual";

test.use({ deviceScaleFactor: 2 });
const round = process.env.R11_ROUND ?? "baseline";

for (const running of [false, true]) {
  test(`R11 design comparison ${running ? "running" : "empty and navigation"}`, async ({
    extension,
    providerServer,
  }) => {
    test.setTimeout(180_000);
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.context.route("https://github.com/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<!doctype html><title>Web Assist PR #42 · GitHub</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22%3E%3Crect width=%2216%22 height=%2216%22 rx=%223%22 fill=%22%23f97316%22/%3E%3C/svg%3E"><h1>Web Assist</h1><button id="comment-submit">Comment</button>',
      }),
    );
    await extension.page.goto("https://github.com/cosin2077/web-assist/pull/42");
    await extension.page.bringToFront();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();
    const close = extension.page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}`, exact: true });
    if (await close.isVisible()) await close.click();
    const tabId = await (await extension.worker()).evaluate(
      async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
    );
    if (tabId === undefined) throw new Error("Missing host tab");
    await installVisualSeed(extension.context, tabId, running);
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.clock.setFixedTime(visualTime);
    await panel.setViewportSize({ width: 400, height: 820 });
    await expect(panel.locator(".wa-chat-header")).toBeVisible();
    await expect(
      panel.getByRole("combobox", {
        name: running ? "给 Agent 的补充指令" : "给 Agent 的指令",
        exact: true,
      }),
    ).toBeVisible();
    if (running) {
      await expect(panel.locator(".wa-message-list")).toContainText("这个 PR 主要做了三件事");
      // The pending approval card renders its real action set. "始终允许此站点" is not a
      // product capability: approval scopes are once|conversation only.
      const approval = panel.getByRole("region", { name: "Agent 请求权限" });
      await expect(approval.getByRole("button", { name: "拒绝", exact: true })).toBeVisible();
      await expect(approval.getByRole("button", { name: "批准并继续" })).toBeVisible();
      await expect(approval.getByText("待确认", { exact: true })).toBeVisible();
      await compareDesign(panel, "B-chat-running", round);
      await captureWidths(panel, "B-chat-running", round);
      await panel.setViewportSize({ width: 360, height: 820 });
      await panel.emulateMedia({ colorScheme: "dark" });
      await compareDesign(panel, "G-dark-360", round);
      return;
    }
    await expect(panel.locator(".wa-conversation-empty-state")).toBeVisible();
    await compareDesign(panel, "A-chat-empty", round);
    await captureWidths(panel, "A-chat-empty", round);
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await expect(panel.getByRole("menuitem", { name: "页面源码", exact: true })).toBeVisible();
    await compareDesign(panel, "F-more-menu", round);
    await captureWidths(panel, "F-more-menu", round, async () => {
      if (!(await panel.getByRole("menu", { name: "更多对话操作" }).isVisible()))
        await panel.getByRole("button", { name: "更多对话操作" }).click();
    });
    await panel.keyboard.press("Escape");
    await panel.getByRole("button", { name: "会话标题：打开历史与重命名" }).click();
    await expect(panel.locator(".wa-conversation-row")).toHaveCount(6);
    await panel.getByRole("menuitem", { name: "切换到 对比三款显示器价格", exact: true }).click();
    await panel.getByRole("button", { name: "会话标题：打开历史与重命名" }).click();
    await compareDesign(panel, "F2-history", round);
    await captureWidths(panel, "F2-history", round);
    await panel.keyboard.press("Escape");
    for (const [label, name] of [
      ["设置", "C-settings"],
      ["任务", "D-tasks"],
      ["页面源码", "E-page-source"],
    ] as const) {
      await panel.getByRole("button", { name: "更多对话操作" }).click();
      await panel.getByRole("menuitem", { name: label, exact: true }).click();
      await expect(panel.locator(".wa-r9-sub-header")).toContainText(label);
      if (label === "任务")
        await expect(panel.getByRole("navigation", { name: "运行列表" })).toBeVisible();
      if (label === "任务")
        await panel
          .getByRole("navigation", { name: "运行列表" })
          .getByRole("button")
          .filter({ hasText: "总结当前页面要点" })
          .click();
      if (label === "设置") {
        // The menu click can leave the pointer over the API Key scope action.
        // Compare the default form, keeping hover/focus coverage in the scope test.
        await panel.mouse.move(0, 0);
        const widths = await panel
          .locator(".wa-set-tabs button")
          .evaluateAll((elements) =>
            elements.map((element) => element.getBoundingClientRect().width),
          );
        expect(widths).toHaveLength(6);
        expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
        await expect(panel.locator(".wa-set-body[hidden]")).toBeHidden();
      }
      if (label === "页面源码") {
        await expect(panel.getByText("main.4f2a.js", { exact: true }).first()).toBeVisible();
        await panel.getByText("main.4f2a.js", { exact: true }).first().click();
        await panel.getByRole("button", { name: "选择第 119 行", exact: true }).click();
      }
      await compareDesign(panel, name, round);
      await captureWidths(panel, name, round);
      if (label === "设置") {
        const tabs = panel.getByRole("navigation", { name: "设置分类" });
        for (const [category, key] of [
          ["Agent 与安全", "agent"],
          ["交互", "interaction"],
          ["扩展", "extensions"],
          ["任务", "tasks"],
          ["备份", "backup"],
        ] as const) {
          await tabs.getByRole("button", { name: category, exact: true }).click();
          await captureWidths(panel, `C-settings-${key}`, round);
        }
        await tabs.getByRole("button", { name: "模型", exact: true }).click();
      }
      await inspectKeyboard(panel, name, round);
      await panel.getByRole("button", { name: "返回对话" }).click();
    }
    await mkdir(resolve(reviewRoot, round), { recursive: true });
  });
}
