import { expect, test } from "./fixtures/extension";

test.afterEach(({ providerServer }) => {
  delete providerServer.agentResponder;
});

for (const mode of ["full", "mini"] as const) {
  test(`stops a partially streamed answer without reporting a request failure in ${mode} mode`, async ({
    extension,
    providerServer,
  }) => {
    const page = extension.page;
    const initialCloses = providerServer.streamCloses.get("PARTIAL_STOP") ?? 0;
    providerServer.agentResponder = ({ prompt }) =>
      prompt === "PARTIAL_STOP" ? { hold: true, progress: "已生成的部分内容" } : undefined;

    await extension.configureProvider(providerServer.primaryUrl);
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    if (mode === "mini") {
      await page.getByRole("button", { name: "更多对话操作" }).click();
      await page.getByRole("menuitem", { name: "打开设置" }).click();
      const settings = page.getByRole("dialog", { name: "页面设置" });
      await settings.getByRole("button", { name: "迷你助手", exact: true }).click();
      await settings.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(page.getByRole("button", { name: "拖动迷你助手" })).toBeVisible();
    }

    const composer = page.getByRole(mode === "mini" ? "textbox" : "combobox", {
      name: "给 Agent 的指令",
    });
    await composer.fill("PARTIAL_STOP");
    if (mode === "mini") await composer.press("Enter");
    else await page.getByRole("button", { name: "发送指令" }).click();
    // R8: the mini HUD projects the same canonical conversation, so scope to the answer card
    // when it is on screen (the full-panel branch keeps the previous page-level lookup).
    const streamed =
      mode === "mini"
        ? page
            .getByLabel("迷你助手", { exact: true })
            .getByText("已生成的部分内容", { exact: true })
        : page.getByText("已生成的部分内容", { exact: true });
    await expect(streamed).toBeVisible();
    await page
      .getByRole("button", { name: mode === "mini" ? "停止任务" : "停止任务", exact: true })
      .click();
    await page
      .getByRole("alertdialog", { name: "停止当前任务？" })
      .getByRole("button", { name: "确认停止", exact: true })
      .click();

    await expect.poll(() => extension.runStatuses(), { timeout: 6000 }).toContain("aborted");
    await expect(page.getByRole("button", { name: "任务正在停止" })).toHaveCount(0, {
      timeout: 6000,
    });
    await expect(page.getByText("请求失败", { exact: true })).toHaveCount(0);
    await expect(page.getByText("可以重试，或查看详情排查原因。", { exact: true })).toHaveCount(0);
    await expect
      .poll(() => providerServer.streamCloses.get("PARTIAL_STOP"))
      .toBe(initialCloses + 1);
    // R8: the mini HUD projects the same canonical conversation, so scope to the answer card
    // when it is on screen (the full-panel branch keeps the previous page-level lookup).
    const kept =
      mode === "mini"
        ? page
            .getByLabel("迷你助手", { exact: true })
            .getByText("已生成的部分内容", { exact: true })
        : page.getByText("已生成的部分内容", { exact: true });
    await expect(kept).toBeVisible();
  });
}

test("stops while the provider has not produced an answer", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "STOP_BEFORE_CONTENT" ? { hold: true } : undefined;
  await extension.configureProvider(providerServer.primaryUrl);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("STOP_BEFORE_CONTENT");
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => providerServer.requests.get("STOP_BEFORE_CONTENT")).toBe(1);
  await page.getByRole("button", { name: "停止任务", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止", exact: true })
    .click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect(page.getByRole("button", { name: "任务正在停止" })).toHaveCount(0);
  await expect(page.getByText("请求失败", { exact: true })).toHaveCount(0);
  await expect.poll(() => providerServer.streamCloses.get("STOP_BEFORE_CONTENT")).toBe(1);
});

test("stops while waiting for a page action approval", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  await extension.configureProvider(providerServer.primaryUrl);
  await page.goto(`${providerServer.primaryUrl}/trusted-input`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("TRUSTED_KEY");
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await page.getByRole("button", { name: "停止任务", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止", exact: true })
    .click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect(page.getByRole("button", { name: "任务正在停止" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Agent 请求权限" })).toHaveCount(0);
  await expect(page.getByText("请求失败", { exact: true })).toHaveCount(0);
  await expect
    .poll(() => extension.toolCalls("press_key"))
    .not.toContainEqual(expect.objectContaining({ status: "committed" }));
  await expect
    .poll(() => extension.toolCalls("press_key"))
    .toContainEqual(expect.objectContaining({ status: "uncertain" }));
  const stoppedTrace = page.locator(".wa-execution-trace").filter({ hasText: "用户已停止" });
  await expect(stoppedTrace).toHaveCount(1);
  await stoppedTrace.getByRole("button", { name: "展开执行过程" }).click();
  await expect(stoppedTrace.getByText("未执行", { exact: true })).toBeVisible();
  await expect(stoppedTrace.getByText("原因：任务已停止，这一步没有执行")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("stopped-while-awaiting-approval.png") });
});
