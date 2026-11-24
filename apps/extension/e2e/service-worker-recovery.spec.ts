import { expect, test } from "./fixtures/extension";

test("recovers an active run after the extension service worker restarts", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.enableAutomaticRecovery();
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const side = await extension.openExtensionPage("sidepanel.html");
  const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
  await input.fill("RECOVER_WORKER");
  await input.press("Enter");
  await expect.poll(() => providerServer.requestCount("RECOVER_WORKER")).toBe(1);
  await side.close();

  await extension.reload();
  await extension.page.reload();

  await expect.poll(() => providerServer.requestCount("RECOVER_WORKER")).toBeGreaterThanOrEqual(2);
  const recoveredWorker = await extension.worker();
  await expect
    .poll(async () => {
      const notifications = await recoveredWorker.evaluate(() => chrome.notifications.getAll());
      return Object.keys(notifications).some((id) =>
        /^duoflow\.run:run_[^:]+:(?:running|completed):/u.test(id),
      );
    })
    .toBe(true);
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  const recoveredSide = await extension.openExtensionPage("sidepanel.html");
  try {
    await expect(recoveredSide.getByText("后台恢复完成")).toBeVisible();
  } finally {
    await recoveredSide.close();
  }
});

test("keeps a user-stopped conversation frozen across a service worker restart", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.enableAutomaticRecovery();
  const side = await extension.openExtensionPage("sidepanel.html");
  const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
  await input.fill("STOP_FREEZE_ACTIVE");
  await input.press("Enter");
  await expect.poll(() => providerServer.requestCount("STOP_FREEZE_ACTIVE")).toBe(1);
  await side.getByRole("button", { name: "停止任务" }).click();
  await side
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止" })
    .click();
  await side.close();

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
  const side = await extension.openExtensionPage("sidepanel.html");
  const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
  await input.fill("STOP_FREEZE_ACTIVE");
  await input.press("Enter");
  await expect.poll(() => providerServer.requestCount("STOP_FREEZE_ACTIVE")).toBe(1);
  await side.close();

  await extension.reload();
  await extension.page.reload();
  const reloadedSide = await extension.openExtensionPage("sidepanel.html");
  try {
    await reloadedSide.locator(".wa-composer textarea").fill("");
    await reloadedSide.getByRole("button", { name: "停止任务" }).click();
    await reloadedSide
      .getByRole("alertdialog", { name: "停止当前任务？" })
      .getByRole("button", { name: "确认停止" })
      .click();
  } finally {
    await reloadedSide.close();
  }

  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect
    .poll(() => extension.automationStates())
    .toContainEqual(expect.objectContaining({ frozen: true, stopCode: "USER_STOPPED" }));
});
