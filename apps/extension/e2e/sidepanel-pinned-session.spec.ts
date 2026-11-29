import { type AgentRun, ConversationDraftSchema } from "@duoflow/contracts";
import { expect, test, trustedRpc } from "./fixtures/extension";

test("super compaction updates the visible transcript in side panel and wide read-only tab", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(110_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  providerServer.agentResponder = ({ messages }) =>
    String(messages[0]?.content).startsWith("你是对话摘要助手")
      ? { content: "摘要：已核对页面字段与表单逻辑；下一步是验证输入。" }
      : { content: `旧回复。${"已核对页面字段、有效值和表单校验。".repeat(250)}` };

  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 380, height: 760 });
  const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
  for (const [index, prompt] of ["压缩前的第一条", "压缩前的第二条"].entries()) {
    await expect(input).toHaveValue("");
    await input.fill(prompt);
    await expect(input).toHaveValue(prompt);
    await input.press("Enter");
    await expect(
      side.getByTestId("message-scroll-boundary").getByText(prompt, { exact: true }),
    ).toBeVisible();
    await expect(side.locator(".wa-message-assistant .wa-message-content")).toHaveCount(index + 1);
    await expect(side.locator(".wa-composer")).toHaveAttribute("data-task-state", "idle", {
      timeout: 30_000,
    });
  }

  const runs = (await trustedRpc(side, "run.list", {})) as AgentRun[];
  const run = runs.find((entry) => entry.target?.url === page.url());
  if (!run) throw new Error("Missing run for super compaction");

  await input.fill("/super-compact");
  await input.press("Enter");
  await expect(side.locator(".wa-context-summary-card")).toHaveCount(1);
  await expect(side.getByText("压缩前的第一条", { exact: true })).toHaveCount(0);
  await expect(side.getByText("压缩前的第二条", { exact: true })).toHaveCount(0);

  const wide = await extension.context.newPage();
  await wide.goto(`chrome-extension://${extension.id}/sidepanel.html?mode=tab&runId=${run.id}`);
  await expect(wide.locator(".wa-context-summary-card")).toHaveCount(1);
  await expect(wide.getByText("压缩前的第一条", { exact: true })).toHaveCount(0);
});

test("browsing keeps the chat and sending or starting a new chat uses the active page", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const firstPage = extension.page;
  await firstPage.goto(`${providerServer.primaryUrl}/basic`);
  providerServer.agentResponder = ({ prompt }) => ({ content: `收到：${prompt}` });
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 360, height: 760 });
  const target = panel.getByRole("button", { name: "回到该页" });
  const input = panel.getByRole("combobox", { name: "给 Agent 的指令" });
  await expect(target).toContainText("E2E Basic");
  await input.fill("在原页面执行");
  await input.press("Enter");
  await expect(panel.getByText("收到：在原页面执行", { exact: true })).toBeVisible();
  const getRuns = async () => (await trustedRpc(panel, "run.list", {})) as AgentRun[];
  await expect
    .poll(async () =>
      (await getRuns()).some(
        (run) => run.status === "completed" && run.target?.url === firstPage.url(),
      ),
    )
    .toBe(true);
  const original = (await getRuns()).find((run) => run.target?.url === firstPage.url());
  if (!original) throw new Error("Missing original conversation");
  await expect(panel.locator(".wa-composer")).toHaveAttribute("data-task-state", "idle", {
    timeout: 30_000,
  });
  await expect(input).toHaveValue("");
  await input.fill("在新页面继续");

  const secondPage = await extension.context.newPage();
  await secondPage.goto(`${providerServer.secondaryUrl}/next`);
  await secondPage.bringToFront();
  // Sticky Tab Binding: browsing to Tab B keeps the completed conversation anchored to Tab A
  // and offers an explicit "切到当前页" button to rebind.
  await expect(target).toContainText("任务页面 · E2E Basic");
  const switchBtn = panel.getByTestId("switch-to-browsed-tab-chip");
  await expect(switchBtn).toContainText("切到当前页 · E2E Next");
  await expect(panel.getByText("收到：在原页面执行", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("在新页面继续");
  const context = panel.locator(".wa-r9-page-context");
  await expect
    .poll(() => context.evaluate((row) => row.scrollWidth - row.clientWidth))
    .toBeLessThanOrEqual(1);

  await expect
    .poll(async () => {
      const draft = await trustedRpc(panel, "draft.get", {
        conversationId: original.conversationId,
      });
      return ConversationDraftSchema.parse(draft).text;
    })
    .toBe("在新页面继续");
  await expect(panel.getByRole("button", { name: "在此页继续" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "打开此页会话" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "发送指令" })).toBeEnabled();
  await panel.screenshot({ path: testInfo.outputPath("sidepanel-current-page.png") });

  // Sending directly while browsing Tab B continues on original Tab A!
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.getByText("收到：在新页面继续", { exact: true })).toBeVisible();
  await expect(panel.locator(".wa-composer")).toHaveAttribute("data-task-state", "idle", {
    timeout: 30_000,
  });
  expect(
    (await getRuns()).find((run) => run.conversationId === original.conversationId),
  ).toMatchObject({
    target: expect.objectContaining({ url: firstPage.url() }),
  });

  // Explicitly clicking "切到当前页" rebinds the conversation to Tab B.
  await expect(switchBtn).toBeVisible();
  await switchBtn.click();
  await expect(target).toContainText("当前页面 · E2E Next");
  await input.fill("显式切到新页面执行");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.getByText("收到：显式切到新页面执行", { exact: true })).toBeVisible();
  await expect(panel.getByText("收到：在原页面执行", { exact: true })).toBeVisible();
  await expect(target).toContainText("E2E Next");
  expect((await getRuns()).find((run) => run.target?.url === secondPage.url())).toMatchObject({
    conversationId: original.conversationId,
  });
  await panel.getByRole("button", { name: "新建会话" }).click();
  await expect(panel.getByText("收到：显式切到新页面执行", { exact: true })).toHaveCount(0);
  await expect(target).toContainText("当前页面 · E2E Next");
  const newRun = (await getRuns()).find(
    (run) => run.target?.url === secondPage.url() && run.conversationId !== original.conversationId,
  );
  if (!newRun) throw new Error("Missing new conversation on the active page");
  await expect(input).toBeEnabled();
  await input.fill("第二页的新会话");
  await expect
    .poll(async () => {
      const draft = await trustedRpc(panel, "draft.get", { conversationId: newRun.conversationId });
      return ConversationDraftSchema.parse(draft).text;
    })
    .toBe("第二页的新会话");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.getByText("收到：第二页的新会话", { exact: true })).toBeVisible();
  expect(
    (await getRuns()).find((run) => run.target?.url === secondPage.url())?.conversationId,
  ).toBe(newRun.conversationId);
});

test("side panel searches all saved tabs and continues closed-tab history from the active page", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const first = extension.page;
  const second = await extension.context.newPage();
  const longTitle = "这是来自第一个域名的很长会话标题".repeat(4);
  const sent: string[] = [];
  providerServer.agentResponder = ({ prompt }) => {
    sent.push(prompt);
    return { content: `收到：${prompt}` };
  };

  await first.goto(`${providerServer.primaryUrl}/basic`);
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 320, height: 620 });
  const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
  const target = side.getByRole("button", { name: "回到该页" });

  await first.bringToFront();
  await expect(target).toContainText("E2E Basic");
  await input.fill(longTitle);
  await input.press("Enter");
  await expect(side.getByText(`收到：${longTitle}`, { exact: true })).toBeVisible();
  await expect(side.locator(".wa-composer")).toHaveAttribute("data-task-state", "idle", {
    timeout: 30_000,
  });

  await second.goto(`${providerServer.secondaryUrl}/next`);
  await second.bringToFront();
  await expect(side.getByTestId("switch-to-browsed-tab-chip")).toContainText("E2E Next");
  await side.getByRole("button", { name: "新建会话", exact: true }).click();
  await input.fill("另一个域名的会话");
  await input.press("Enter");
  await expect(side.getByText("收到：另一个域名的会话", { exact: true })).toBeVisible();
  await expect(side.locator(".wa-composer")).toHaveAttribute("data-task-state", "idle", {
    timeout: 30_000,
  });

  const runs = (await trustedRpc(side, "run.list", {})) as AgentRun[];
  for (const [page, title] of [
    [first, longTitle],
    [second, "另一个域名的会话"],
  ] as const) {
    const run = runs.find((entry) => entry.target?.url === page.url());
    if (!run) throw new Error("Missing saved conversation");
    await trustedRpc(side, "agent.history.rename", { runId: run.id, title });
  }

  await first.close();
  await second.bringToFront();

  const historyButton = side.getByRole("button", { name: "打开历史会话" });
  await historyButton.click();
  const history = side.getByRole("dialog", { name: "历史会话" });
  const old = history.getByRole("menuitem", { name: `切换到 ${longTitle}` });
  await expect(old.getByText("127.0.0.1", { exact: true })).toBeVisible();
  await expect(
    history.getByRole("menuitem", { name: "切换到 另一个域名的会话" }).getByText("localhost"),
  ).toBeVisible();
  const title = old.getByTitle(longTitle, { exact: true });
  await expect(title).toBeVisible();
  expect(
    await title.evaluate((element) => ({
      truncated: element.scrollWidth > element.clientWidth,
      overflow: getComputedStyle(element).textOverflow,
    })),
  ).toEqual({ truncated: true, overflow: "ellipsis" });
  await side.mouse.move(2, 400);
  await side.screenshot({ path: testInfo.outputPath("sidepanel-global-history-320.png") });
  await history.getByRole("searchbox", { name: "搜索会话" }).fill("127.0.0.1");
  await expect(history.getByRole("menuitem", { name: /切换到/u })).toHaveCount(1);
  await old.click();
  await expect(side.getByText(`收到：${longTitle}`, { exact: true })).toBeVisible();
  await input.fill("从历史继续");
  const sentBeforeContinuation = sent.length;
  // Original tab was closed: sending directly warns instead of silently hijacking Tab 2.
  await input.press("Enter");
  await expect(side.getByText(/原绑定标签页已关闭/u)).toBeVisible();
  expect(sent.length).toBe(sentBeforeContinuation);
  // Clicking "切到当前页" explicitly rebinds to the active tab and sends cleanly.
  await side.getByTestId("switch-to-browsed-tab-chip").click();
  await input.click();
  await input.press("Enter");
  await expect(side.getByText("收到：从历史继续", { exact: true })).toBeVisible();
  expect(sent.slice(sentBeforeContinuation)).toContain("从历史继续");
  await expect(side.getByRole("button", { name: "确认更改目标" })).toHaveCount(0);
  await expect(side.getByText(`收到：${longTitle}`, { exact: true })).toBeVisible();
});
