import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test.afterEach(({ providerServer }) => {
  // Provider is worker-scoped; do not leak this file's custom plans to later specs.
  delete providerServer.agentResponder;
});

test("shares Inline permission with its promoted main conversation", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: "INLINE_PERMISSION_DONE" });
  const page = extension.page,
    bounds = await page.locator("h1").boundingBox();
  if (!bounds) throw new Error("fixture heading missing");
  await page.mouse.move(bounds.x + 3, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 3, bounds.y + bounds.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "问 Agent" }).click();
  const inline = page.getByRole("dialog", { name: "Inline Agent" });
  await inline.getByRole("button", { name: "会话运行权限：跟随全局设置" }).click();
  await page.getByRole("menuitemradio", { name: "自动执行", exact: true }).click();
  await expect(inline.getByRole("button", { name: "会话运行权限：自动执行" })).toBeEnabled();
  await inline.getByRole("combobox", { name: "围绕选区提问" }).fill("INLINE_PERMISSION");
  await inline.getByRole("button", { name: "发送 Inline 问题" }).click();
  await expect(inline.getByText("INLINE_PERMISSION_DONE", { exact: true })).toBeVisible();
  await inline.getByRole("button", { name: "打开主会话" }).click();
  const main = page.locator(".wa-page-panel");
  await expect(main.getByRole("button", { name: "会话运行权限：自动执行" })).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  const icon = main.getByRole("button", { name: "会话运行权限：自动执行" });
  await expect
    .poll(async () => Math.abs(((await icon.boundingBox())?.height ?? 0) - 44))
    .toBeLessThanOrEqual(1);
  await expect.poll(async () => (await icon.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
  const permissionLabel = icon.locator(".wa-r9-permission-label");
  await expect(permissionLabel).toBeVisible();
  await expect(permissionLabel).toHaveText("自动执行");
  expect(await permissionLabel.evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(
    true,
  );
  expect(await icon.evaluate((trigger) => trigger.scrollWidth <= trigger.clientWidth)).toBe(true);
  await icon.click();
  await expect(page.getByRole("menuitemradio", { name: "自动执行", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("persists permission before the first message, blocks synthetic changes and restores menu focus", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "PERMISSION_RUNNING" });
  const page = extension.page;
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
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
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("PERMISSION_HOLD");
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("PERMISSION_RUNNING", { exact: true })).toBeVisible();
  await expect(readOnly).toBeDisabled();
  await page.getByRole("button", { name: "停止任务", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止" })
    .click();
  await expect(readOnly).toBeEnabled();
  const runs = await extension.rpc<Array<{ mode: string; fullAccessEnabled?: boolean }>>(
    "run.list",
    {},
  );
  expect(runs).toContainEqual(
    expect.objectContaining({ mode: "read_only", fullAccessEnabled: false }),
  );
  await page.reload();
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(readOnly).toBeEnabled();
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(readOnly).toBeEnabled();
  await readOnly.click();
  await page.getByRole("menuitemradio", { name: "跟随全局设置", exact: true }).click();
  await expect(trigger).toBeEnabled();
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(trigger).toBeEnabled();
});

test("keeps page composer touch targets at 44px at 390px without losing the running permission", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "TOUCH_PERMISSION_RUNNING" });
  const page = extension.page;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const composer = page.locator(".wa-composer");
  for (const selector of [
    ".wa-attach-button",
    ".wa-deep-research-toggle",
    ".wa-permission-control .wa-more-button",
    ".wa-send-button",
  ]) {
    const box = await composer.locator(selector).boundingBox();
    expect(Math.abs((box?.height ?? 0) - 44), selector).toBeLessThanOrEqual(1);
    if (selector === ".wa-permission-control .wa-more-button") {
      expect(box?.width, selector).toBeGreaterThanOrEqual(44);
      const trigger = composer.locator(selector);
      const label = trigger.locator(".wa-r9-permission-label");
      await expect(label).toBeVisible();
      await expect(label).toHaveText("跟随全局");
      expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(await trigger.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
    } else if (selector !== ".wa-send-button")
      expect(Math.abs((box?.width ?? 0) - 44), selector).toBeLessThanOrEqual(1);
    else expect(box?.width).toBeGreaterThanOrEqual(44);
  }
  await composer.locator("textarea").fill("PAGE_TOUCH_RUN");
  await composer.locator("textarea").press("Enter");
  await expect(page.getByText("TOUCH_PERMISSION_RUNNING", { exact: true })).toBeVisible();
  await expect(composer.getByRole("button", { name: "会话运行权限：跟随全局设置" })).toBeDisabled();
  const stopButton = composer.locator(".wa-composer-stop");
  await expect
    .poll(() =>
      stopButton.evaluate((element) =>
        element
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
          .every((animation) => animation.playState === "finished"),
      ),
    )
    .toBe(true);
  const stop = await stopButton.boundingBox();
  expect(Math.abs((stop?.width ?? 0) - 44)).toBeLessThanOrEqual(1);
  expect(Math.abs((stop?.height ?? 0) - 44)).toBeLessThanOrEqual(1);
});

test("records a sanitized local diagnostic in read-only mode and exports it from settings", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ messages }) =>
    messages.some((message) => message.role === "tool")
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
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await page.getByRole("button", { name: "会话运行权限：跟随全局设置" }).click();
  await page.getByRole("menuitemradio", { name: "只读", exact: true }).click();
  await expect(page.getByRole("button", { name: "会话运行权限：只读" })).toBeEnabled();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("REFLECTION_REQUEST");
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
