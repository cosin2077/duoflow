import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("workbench follows the reference layout and keeps its controls reachable", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) => ({ content: `已完成：${prompt}` });
  const page = extension.page;
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const shell = page.locator(".wa-page-panel .wa-chat-shell");
  const prompts = [
    "总结当前页",
    "整理产品定价",
    "提取页面要点",
    "归纳技术文章",
    "重构侧栏交互",
    "检查接口异常",
    "调研浏览器插件",
    "汇总本周任务",
  ];
  for (const [index, prompt] of prompts.entries()) {
    if (index > 0) {
      await shell.getByRole("button", { name: "新建会话" }).click();
      await expect(shell.getByRole("heading", { name: "新对话" })).toBeVisible();
    }
    await shell.locator("textarea").fill(prompt);
    await shell.getByRole("button", { name: "发送指令" }).click();
    await expect(shell.locator(".wa-message-assistant .wa-message-content")).toContainText(
      `已完成：${prompt}`,
    );
  }
  await shell.getByRole("button", { name: "工作台", exact: true }).click();
  const workbench = shell.getByRole("dialog", { name: "工作台" });
  await expect(workbench).toBeVisible();
  await expect(workbench.getByRole("tab", { name: "会话" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(workbench.getByRole("searchbox", { name: "搜索会话" })).toBeVisible();
  await expect(workbench.getByRole("button", { name: "导出本会话轨迹" })).toBeVisible();
  await expect(workbench.getByRole("button", { name: "管理执行轨迹" })).toBeVisible();
  const list = workbench.locator(".wa-conversation-list");
  await expect(workbench.getByRole("menuitem", { name: /切换到/u })).toHaveCount(prompts.length);
  expect(await list.evaluate((node) => node.scrollHeight)).toBeGreaterThan(
    await list.evaluate((node) => node.clientHeight),
  );
  await page.screenshot({ path: testInfo.outputPath("workbench-1280x820.png") });
  await workbench.getByRole("button", { name: "已完成", exact: true }).click();
  await expect(workbench.getByRole("menuitem", { name: /切换到/u })).toHaveCount(prompts.length);
  await workbench.getByRole("button", { name: "全部" }).click();

  for (const [width, height] of [
    [400, 700],
    [320, 568],
    [320, 320],
    [320, 240],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(async () => {
        const rect = await shell.boundingBox();
        return rect ? rect.width <= width + 1 && rect.x >= -1 : false;
      })
      .toBe(true);
    const box = await workbench.boundingBox();
    const shellBox = await shell.boundingBox();
    const footerBox = await workbench.locator(".wa-conversation-footer").boundingBox();
    if (!box || !shellBox || !footerBox) throw new Error("workbench geometry unavailable");
    expect(box.x).toBeGreaterThanOrEqual(shellBox.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(shellBox.x + shellBox.width + 1);
    expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(shellBox.y + shellBox.height + 1);
    await expect(workbench.getByRole("button", { name: "管理执行轨迹" })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`workbench-${width}x${height}.png`) });
  }

  await page.setViewportSize({ width: 400, height: 700 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(workbench.getByRole("button", { name: "管理执行轨迹" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("workbench-dark-400x700.png") });

  await workbench.getByRole("tab", { name: "摘录" }).click();
  await expect(workbench.getByRole("tabpanel", { name: "摘录" })).toBeVisible();
  await workbench.getByRole("tab", { name: "任务" }).click();
  await expect(workbench.getByRole("tabpanel", { name: "任务" })).toBeVisible();
  await workbench.getByRole("button", { name: "关闭工作台" }).click();
  await expect(workbench).toHaveCount(0);
});

test("side panel history remains searchable after the shared menu update", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await isolateSidepanelEditorPort(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 320, height: 480 });
  await panel.getByRole("button", { name: "打开历史会话" }).click();
  const history = panel.getByRole("dialog", { name: "历史会话" });
  await expect(history.getByRole("searchbox", { name: "搜索会话" })).toBeVisible();
  await history.getByRole("searchbox", { name: "搜索会话" }).fill("没有这个会话");
  await expect(history.getByText("没有匹配的会话")).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-history-320x480.png") });
  await history.getByRole("button", { name: "返回对话" }).click();
  await expect(history).toHaveCount(0);
});
