import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("recovers an active run after the extension service worker restarts", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.enableAutomaticRecovery();
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("RECOVER_WORKER");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => providerServer.requestCount("RECOVER_WORKER")).toBe(1);

  await extension.reload();
  await extension.page.reload();

  await expect.poll(() => providerServer.requestCount("RECOVER_WORKER")).toBeGreaterThanOrEqual(2);
  const recoveredWorker = await extension.worker();
  await expect
    .poll(async () => {
      const notifications = await recoveredWorker.evaluate(() => chrome.notifications.getAll());
      return Object.keys(notifications).some((id) =>
        /^web-assist\.run:run_[^:]+:running:/u.test(id),
      );
    })
    .toBe(true);
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  if (!(await extension.page.locator(".wa-page-panel").isVisible()))
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(extension.page.getByText("后台恢复完成")).toBeVisible();
});

test("keeps a user-stopped conversation frozen across a service worker restart", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.enableAutomaticRecovery();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("STOP_FREEZE_ACTIVE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => providerServer.requestCount("STOP_FREEZE_ACTIVE")).toBe(1);
  await extension.page.getByRole("button", { name: "停止任务" }).click();
  await extension.page
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止" })
    .click();

  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect
    .poll(() => extension.automationStates())
    .toContainEqual(expect.objectContaining({ frozen: true, stopCode: "USER_STOPPED" }));

  await extension.reload();
  await extension.page.reload();
  await expect.poll(() => providerServer.requestCount("STOP_FREEZE_ACTIVE")).toBe(1);
  await expect
    .poll(() => extension.automationStates())
    .toContainEqual(expect.objectContaining({ frozen: true, stopCode: "USER_STOPPED" }));
});

test("stops a persisted active run after the extension is reloaded", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.enableAutomaticRecovery();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("STOP_FREEZE_ACTIVE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => providerServer.requestCount("STOP_FREEZE_ACTIVE")).toBe(1);

  await extension.reload();
  await extension.page.reload();
  if (!(await extension.page.locator(".wa-page-panel").isVisible()))
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("button", { name: "停止任务" }).click();
  await extension.page
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止" })
    .click();

  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect
    .poll(() => extension.automationStates())
    .toContainEqual(expect.objectContaining({ frozen: true, stopCode: "USER_STOPPED" }));
});
