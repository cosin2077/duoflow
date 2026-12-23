import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

for (const environment of ["tab", "window"] as const) {
  test(`detaches an active run into ${environment} without replay`, async ({
    extension,
    providerServer,
  }) => {
    test.setTimeout(80000);
    const check = await reserveRegionAcceptanceRunner(extension, "playwright-live-mv3-production");
    await check();
    await extension.configureProvider(providerServer.primaryUrl);
    const prompt = `DETACH_RUNNING_TASK_${environment}`;
    providerServer.agentResponder = ({ prompt: incoming }) =>
      incoming === prompt ? { hold: true, progress: "Testing ongoing work" } : undefined;
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 320, height: 680 });
    const input = panel.getByRole("combobox", { name: "给 Agent 的指令" });
    await input.fill(prompt);
    await input.press("Enter");
    await expect.poll(() => providerServer.requestCount(prompt)).toBe(1);
    const runs = await extension.rpc<Array<{ id: string; target?: { tabId: number } }>>(
      "run.list",
      {},
    );
    const running = runs.find((item) => item.target);
    if (!running?.target) throw new Error("Missing bound run");
    const tabId = running.target.tabId;
    const windowId = async () =>
      (await extension.worker()).evaluate(
        async (id) => (await chrome.tabs.get(id)).windowId,
        tabId,
      );
    const before = await windowId();
    await check();
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel
      .getByText(environment === "tab" ? "转入后台继续" : "移到独立工作窗口", { exact: true })
      .click();
    const row = panel.locator(".wa-bg-tab-task-row");
    await expect(row).toContainText("后台运行中");
    await expect(row.getByText("回到会话")).toBeVisible();
    expect((await windowId()) !== before).toBe(environment === "window");
    await expect
      .poll(async () =>
        (await extension.rpc<Array<{ id: string }>>("run.list", {})).some(
          (r) => r.id !== running.id,
        ),
      )
      .toBe(true);
    await row.getByText("回到会话").click();
    await expect(panel.getByText(prompt, { exact: true }).first()).toBeVisible();
    expect(providerServer.requestCount(prompt)).toBe(1);
    await row.getByRole("button", { name: /停止/ }).click();
    await expect(row).toHaveCount(0);
    await expect
      .poll(
        async () => (await extension.rpc<{ status: string }>("run.get", { id: running.id })).status,
      )
      .toBe("aborted");
  });
}
