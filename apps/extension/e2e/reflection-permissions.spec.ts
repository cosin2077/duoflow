import { expect, test } from "./fixtures/extension";

test("persists permission before the first message, blocks synthetic changes and restores menu focus", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "PERMISSION_RUNNING" });
  const page = extension.page;
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const trigger = page.getByRole("button", { name: "会话运行权限：跟随全局设置" });
  await trigger.click();
  await page
    .getByRole("menuitemradio", { name: "只读", exact: true })
    .evaluate((button) => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await expect(trigger).toBeVisible();
  await trigger.click();
  await page.getByRole("menuitemradio", { name: "只读", exact: true }).click();
  const readOnly = page.getByRole("button", { name: "会话运行权限：只读" });
  await expect(readOnly).toBeEnabled();
  await readOnly.click();
  await page.getByRole("menu", { name: "会话运行权限：只读" }).press("Escape");
  await expect(readOnly).toBeFocused();
  await page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("PERMISSION_HOLD");
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("PERMISSION_RUNNING", { exact: true })).toBeVisible();
  await expect(readOnly).toBeDisabled();
  await page.getByRole("button", { name: "停止当前任务", exact: true }).click();
  await expect(readOnly).toBeEnabled();
  const runs = await extension.rpc<Array<{ mode: string; fullAccessEnabled?: boolean }>>(
    "run.list",
    {},
  );
  expect(runs).toContainEqual(
    expect.objectContaining({ mode: "read_only", fullAccessEnabled: false }),
  );
  await page.reload();
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(readOnly).toBeEnabled();
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(trigger).toBeEnabled();
});

test("records a sanitized local diagnostic in read-only mode and exports it from settings", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ messages }) =>
    messages.some(
      (message) => message.role === "tool",
    )
      ? { content: "REFLECTION_SAVED" }
      : {
          name: "record_reflection",
          args: {
            title: "两次受阻",
            context: "测试日志链路",
            attempts: "先尝试一次，再调整参数重试；password=fixture-private-password",
            errors: "Bearer fixture-private-token",
            occurrences: 2,
            possibleCause: "尚未确认",
            outcome: "保留实际回执",
          },
        };
  const page = extension.page;
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("button", { name: "会话运行权限：跟随全局设置" }).click();
  await page.getByRole("menuitemradio", { name: "只读", exact: true }).click();
  await expect(page.getByRole("button", { name: "会话运行权限：只读" })).toBeEnabled();
  await page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("REFLECTION_REQUEST");
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("REFLECTION_SAVED", { exact: true })).toBeVisible();
  expect(await extension.toolCalls("record_reflection")).toContainEqual(
    expect.objectContaining({ status: "committed" }),
  );
  const exported = await extension.rpc<{ records: unknown[] }>("agent.reflections.export", {});
  expect(exported.records).toHaveLength(1);
  expect(JSON.stringify(exported)).not.toMatch(/fixture-private-password|fixture-private-token/);
  const settings = await extension.context.newPage();
  try {
    await settings.goto(`chrome-extension://${extension.id}/options.html`);
    await settings.getByRole("button", { name: "交互", exact: true }).click();
    await expect(settings.getByText("1 条记录", { exact: true })).toBeVisible();
    const download = settings.waitForEvent("download");
    await settings.getByRole("button", { name: "导出反思 JSON" }).click();
    expect((await download).suggestedFilename()).toMatch(/^web-assist-reflections-.*\.json$/);
  } finally {
    await settings.close();
  }
});
