import { expect, test } from "./fixtures/extension";

test("surfaces active, recovered, and failed runs through the action badge and Chrome notifications", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
    .fill("NOTIFICATION_ACTIVE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  const worker = await extension.worker();
  await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe("1");

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    const runId = await sidepanel.evaluate(async () => {
      const request = async (method: string, params: unknown) => {
        const response = await chrome.runtime.sendMessage({
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method,
          params,
        });
        if (!response?.ok) throw new Error(response?.error?.message ?? "Extension RPC failed");
        return response.value;
      };
      const runs = (await request("run.list", {})) as Array<{ id: string; status: string }>;
      const active = runs.find(({ status }) =>
        ["running", "waiting_model", "waiting_tool", "waiting_document"].includes(status),
      );
      if (!active) throw new Error("Active run is missing");
      await request("run.transition", { id: active.id, type: "paused", payload: {} });
      await request("run.transition", { id: active.id, type: "resumed", payload: {} });
      return active.id;
    });

    await expect
      .poll(async () => {
        const notifications = await worker.evaluate(() => chrome.notifications.getAll());
        return Object.keys(notifications).some((id) =>
          id.startsWith(`web-assist.run:${runId}:running:`),
        );
      })
      .toBe(true);

    await sidepanel.evaluate(async (id) => {
      const response = await chrome.runtime.sendMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method: "run.transition",
        params: { id, type: "failed", payload: {} },
      });
      if (!response?.ok) throw new Error(response?.error?.message ?? "Extension RPC failed");
    }, runId);

    await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe("!");
    await expect(
      extension.page.getByRole("status").filter({ hasText: "Agent 任务失败" }),
    ).toBeVisible();
    await extension.page.screenshot({ path: testInfo.outputPath("failed-run-toast.png") });
    await expect
      .poll(async () => {
        const notifications = await worker.evaluate(() => chrome.notifications.getAll());
        return Object.keys(notifications).some((id) =>
          id.startsWith(`web-assist.run:${runId}:failed:`),
        );
      })
      .toBe(true);
  } finally {
    await sidepanel.close();
    await worker.evaluate(async () => {
      const notifications = await chrome.notifications.getAll();
      await Promise.all(Object.keys(notifications).map((id) => chrome.notifications.clear(id)));
    });
  }
});
