import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("running composers and side panel header stay visually restrained", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "正在处理请求" });
  const page = extension.page;
  await page.setViewportSize({ width: 400, height: 820 });
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const pageComposer = page.locator(".wa-page-panel .wa-composer");
  await pageComposer.locator("textarea").fill("检查这个页面");
  await pageComposer.getByRole("button", { name: "发送指令" }).click();
  await expect(pageComposer).toHaveClass(/is-active/u);
  await pageComposer.locator("textarea").fill("新的问题");
  await expect(pageComposer.locator(".wa-composer-hint")).toBeHidden();
  await expect(pageComposer.getByRole("button", { name: "排队" })).toHaveAttribute(
    "data-tip",
    /Ctrl\/⌘\+Enter/u,
  );
  await page.screenshot({ path: testInfo.outputPath("page-running-400.png") });
  await page.setViewportSize({ width: 320, height: 820 });
  await expect(pageComposer.locator(".wa-composer-hint")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("page-running-320.png") });

  await isolateSidepanelEditorPort(page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 360, height: 820 });
  const header = panel.locator(".wa-chat-header");
  await expect(header).toBeVisible();
  const iconMetrics = await header
    .locator(".wa-header-actions button:visible")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        const icon = button.querySelector("svg")?.getBoundingClientRect();
        return {
          name: button.getAttribute("aria-label"),
          deltaX: icon ? Math.abs((rect.left + rect.right - icon.left - icon.right) / 2) : 0,
          deltaY: icon ? Math.abs((rect.top + rect.bottom - icon.top - icon.bottom) / 2) : 0,
        };
      }),
    );
  expect(iconMetrics.length).toBeGreaterThan(0);
  for (const metric of iconMetrics) {
    expect(metric.deltaX, metric.name ?? "icon").toBeLessThan(1);
    expect(metric.deltaY, metric.name ?? "icon").toBeLessThan(1);
  }
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-header-360.png") });
  await panel.setViewportSize({ width: 320, height: 820 });
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-header-320.png") });
  await panel.emulateMedia({ colorScheme: "dark" });
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-header-dark-320.png") });
});

test("options density and older notifications work in the loaded extension", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 1280, height: 820 });
  const density = options.getByRole("group", { name: "设置布局密度" });
  for (const [value, label] of [
    ["compact", "紧凑"],
    ["medium", "适当"],
    ["spacious", "宽松"],
  ] as const) {
    await density.getByRole("button", { name: label }).click();
    await expect(options.locator(".wa-settings-view")).toHaveAttribute(
      "data-settings-density",
      value,
    );
    await expect(options.getByText("所有更改已保存", { exact: true })).toBeVisible();
    await expect(options.locator(".wa-page-toasts")).toHaveCount(0, { timeout: 10_000 });
    await options.screenshot({ path: testInfo.outputPath(`options-${value}-1280.png`) });
  }
  await options.emulateMedia({ colorScheme: "dark" });
  await options.screenshot({ path: testInfo.outputPath("options-spacious-dark-1280.png") });
  await options.reload();
  await expect(
    options.getByRole("group", { name: "设置布局密度" }).getByRole("button", { name: "宽松" }),
  ).toHaveAttribute("aria-pressed", "true");

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  await (await extension.worker()).evaluate(
    async ({ pageUrl }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (tab?.id === undefined) throw new Error("test tab missing");
      for (let index = 1; index <= 5; index++)
        await chrome.tabs.sendMessage(tab.id, {
          type: "web-assist.shell.notify",
          kind: "error",
          message: `测试错误 ${index}`,
        });
    },
    { pageUrl: page.url() },
  );
  const stack = page.locator(".wa-page-toasts");
  await expect(stack.getByRole("button", { name: "查看" })).toBeVisible();
  await stack.getByRole("button", { name: "查看" }).click();
  await expect(stack.getByRole("list", { name: "较早的通知" })).toContainText("测试错误 1");
  await page.screenshot({ path: testInfo.outputPath("notifications-expanded-1280.png") });
});

test("welcome, conversation header and side panel remain usable at narrow and short sizes", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.setViewportSize({ width: 720, height: 520 });
  const shell = page.locator(".wa-page-panel .wa-chat-shell");
  const scroll = shell.locator(".wa-message-scroll");
  await expect(
    shell.locator(".wa-r9-template-list").getByRole("button", { name: "总结当前页" }),
  ).toBeVisible();
  const top = await scroll.evaluate((node) => ({
    height: node.clientHeight,
    content: node.scrollHeight,
  }));
  expect(top.content).toBeGreaterThanOrEqual(top.height);
  await scroll.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  expect(await scroll.evaluate((node) => node.scrollTop)).toBeGreaterThanOrEqual(0);
  await expect(shell.locator("textarea")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("page-welcome-720x520-scrolled.png") });
  const welcomeActions = await shell
    .locator(".wa-header-actions > button:visible")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
  await shell.locator("textarea").fill("总结当前页");
  await shell.getByRole("button", { name: "发送指令" }).click();
  await expect(shell.locator(".wa-message-user")).toBeVisible();
  const conversationActions = await shell
    .locator(".wa-header-actions > button:visible")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
  expect(conversationActions.filter((name) => name !== "在侧栏输入")).toEqual(
    welcomeActions.filter((name) => name !== "在侧栏输入"),
  );
  await page.screenshot({ path: testInfo.outputPath("page-conversation-720x520.png") });
  await page.setViewportSize({ width: 320, height: 520 });
  await expect(shell.locator("textarea")).toBeVisible();
  expect(await shell.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
    1,
  );
  await page.screenshot({ path: testInfo.outputPath("page-conversation-320x520.png") });

  await isolateSidepanelEditorPort(page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  for (const [width, height] of [
    [320, 320],
    [320, 480],
    [360, 600],
    [400, 820],
  ] as const) {
    await panel.setViewportSize({ width, height });
    await expect(panel.locator(".wa-chat-header")).toBeVisible();
    await expect(panel.locator(".wa-composer textarea")).toBeVisible();
    await panel.screenshot({ path: testInfo.outputPath(`sidepanel-${width}x${height}.png`) });
  }
});

test("stopping before a reply allows regeneration without an error", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "等待模型回答" });
  const page = extension.page;
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const shell = page.locator(".wa-page-panel .wa-chat-shell");
  await shell.locator("textarea").fill("停止后重新生成");
  await shell.getByRole("button", { name: "发送指令" }).click();
  await expect(shell.getByText("等待模型回答", { exact: true })).toBeVisible();
  await shell.getByRole("button", { name: "停止任务", exact: true }).click();
  await shell
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止" })
    .click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  providerServer.agentResponder = () => ({ content: "重新生成成功" });
  await shell.locator(".wa-message-user").hover();
  await shell.locator(".wa-message-user").getByRole("button", { name: "重新生成这条回复" }).click();
  await expect(
    shell
      .locator(".wa-message-assistant .wa-message-content")
      .getByText("重新生成成功", { exact: true }),
  ).toBeVisible();
  await expect(shell.getByText("无法重新生成回复", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("page-regenerated-after-stop.png") });
});
