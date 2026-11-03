import type { RuntimeTask } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";

test("registers an independent monitor, restores after worker restart and saves one terminal result", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.evaluate(() => {
    const element = document.createElement("div");
    element.id = "monitor-price";
    element.textContent = "100";
    document.body.append(element);
  });
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("MONITOR_PRICE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const approval = extension.page.getByRole("button", { name: "批准并继续" });
  await expect(approval).toBeVisible();
  await approval.click();
  await expect(
    extension.page.getByText("监控已登记，等待不占用Agent运行；命中后可在任务中查看。"),
  ).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  const tasks = () => extension.rpc<RuntimeTask[]>("runtime.task.list", {});
  await expect
    .poll(async () => (await tasks()).find((task) => task.monitor)?.monitor?.checks ?? 0)
    .toBeGreaterThan(0);
  const monitor = (await tasks()).find((task) => task.monitor);
  if (!monitor?.monitor) throw new Error("missing monitor");
  await expect(
    extension.rpc("runtime.task.enabled", { id: monitor.id, enabled: true }),
  ).rejects.toBeDefined();
  await extension.reload();
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.evaluate(() => {
    const element = document.createElement("div");
    element.id = "monitor-price";
    element.textContent = "80";
    document.body.append(element);
  });
  await expect
    .poll(async () => (await tasks()).find((task) => task.id === monitor.id)?.monitor?.state, {
      timeout: 20000,
    })
    .toBe("matched");
  const matched = (await tasks()).find((task) => task.id === monitor.id);
  expect(matched).toMatchObject({
    enabled: false,
    nextRunAt: null,
    monitor: { evidence: { text: "80" }, baseline: { text: "100" } },
  });
  await expect
    .poll(async () => (await tasks()).find((task) => task.id === monitor.id)?.monitor?.notification)
    .toMatch(/sent|failed|uncertain/u);
  expect(providerServer.requestCount("MONITOR_PRICE")).toBe(2);
  await extension.rpc("runtime.monitor.manage", {
    id: matched?.id,
    action: "remove",
    expectedRevision: (await tasks()).find((task) => task.id === monitor.id)?.monitor?.revision,
  });
  expect((await tasks()).some((task) => task.id === monitor.id)).toBe(false);
});
