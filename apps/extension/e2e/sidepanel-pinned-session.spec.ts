import type { AgentRun } from "@web-assist/contracts";
import { expect, test, trustedRpc } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("super compaction updates the visible transcript in both chat surfaces", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(75_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  providerServer.agentResponder = ({ messages }) =>
    String(messages[0]?.content).startsWith("你是对话摘要助手")
      ? { content: "摘要：已核对页面字段与表单逻辑；下一步是验证输入。" }
      : { content: `旧回复。${"已核对页面字段、有效值和表单校验。".repeat(250)}` };
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const input = page.getByRole("combobox", { name: "给 Agent 的指令" });
  for (const prompt of ["压缩前的第一条", "压缩前的第二条"]) {
    await input.fill(prompt);
    await input.press("Enter");
    await expect(
      page.getByTestId("message-scroll-boundary").getByText(prompt, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "停止任务", exact: true })).toHaveCount(0, {
      timeout: 25_000,
    });
  }
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 360, height: 760 });
  await expect(side.getByText("压缩前的第二条", { exact: true })).toBeVisible();
  await input.fill("/super-compact");
  await input.press("Enter");
  for (const surface of [page, side]) {
    await expect(surface.locator(".wa-context-summary-card")).toHaveCount(1);
    await expect(surface.getByText("压缩前的第一条", { exact: true })).toHaveCount(0);
    await expect(surface.getByText("压缩前的第二条", { exact: true })).toHaveCount(0);
  }
});

test("browsing keeps the chat and target; confirmation continues the same chat on another page", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const firstPage = extension.page;
  await firstPage.goto(`${providerServer.primaryUrl}/basic`);
  await isolateSidepanelEditorPort(firstPage);
  providerServer.agentResponder = ({ prompt }) => ({ content: `收到：${prompt}` });
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 360, height: 760 });
  const target = panel.getByRole("button", { name: "回到该页" });
  const input = panel.getByRole("combobox", { name: "给 Agent 的指令" });
  await expect(target).toContainText("E2E Basic");
  await input.fill("在原页面执行");

  const secondPage = await extension.context.newPage();
  await secondPage.goto(`${providerServer.secondaryUrl}/next`);
  await secondPage.bringToFront();
  await expect(panel.getByRole("region", { name: "当前浏览页面" })).toContainText("E2E Next");
  await expect(target).toContainText("E2E Basic");
  await expect(input).toHaveValue("在原页面执行");
  const context = panel.locator(".wa-r9-page-context");
  await expect
    .poll(() => context.evaluate((row) => row.scrollWidth - row.clientWidth))
    .toBeLessThanOrEqual(1);

  const getRuns = async () => (await trustedRpc(panel, "run.list", {})) as AgentRun[];
  await input.press("Enter");
  await expect(panel.getByText("收到：在原页面执行", { exact: true })).toBeVisible();
  await expect
    .poll(async () =>
      (await getRuns()).some(
        (run) => run.status === "completed" && run.target?.url === firstPage.url(),
      ),
    )
    .toBe(true);
  const original = (await getRuns()).find((run) => run.target?.url === firstPage.url());
  expect(original).toBeDefined();

  await panel.getByRole("button", { name: "在此页继续" }).click();
  await expect(target).toContainText("E2E Basic");
  await panel.getByRole("button", { name: "确认更改目标" }).click();
  await input.fill("在新页面继续");
  await input.press("Enter");
  await expect(panel.getByText("收到：在新页面继续", { exact: true })).toBeVisible();
  await expect(panel.getByText("收到：在原页面执行", { exact: true })).toBeVisible();
  await expect(target).toContainText("E2E Next");
  expect((await getRuns()).find((run) => run.target?.url === secondPage.url())).toMatchObject({
    conversationId: original?.conversationId,
  });
});
