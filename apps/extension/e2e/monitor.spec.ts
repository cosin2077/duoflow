import { PRODUCT_NAME } from "@web-assist/brand";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import type { RuntimeTask } from "@web-assist/contracts";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const execFileAsync = promisify(execFile);
const guardScript = process.env.WA_E2E_SESSION_GUARD ?? "";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness, targetPage: Page = extension.page) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session || !guardScript) return async () => undefined;
  const binding = await extension.computerBinding(targetPage);
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    "playwright-live-wxt-dev",
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = async () =>
    execFileAsync("python3", [
      guardScript,
      "check",
      resource,
      ...common,
      "--browser-pid",
      String(binding.browserPid),
      "--target-id",
      binding.targetId,
    ]);
  await check();
  return check;
}

test("registers an independent monitor, restores after worker restart and saves one terminal result", async ({
  extension,
  providerServer,
}) => {
  let check = await reserve(extension);
  await check();
  const selectedPath = process.env.WEB_ASSIST_E2E_EXTENSION_PATH ?? "";
  expect(selectedPath).toMatch(/chrome-mv3-dev$/u);
  await extension.configureProvider(providerServer.primaryUrl);
  await check();
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await check();
  await extension.page.evaluate(() => {
    const element = document.createElement("div");
    element.id = "monitor-price";
    element.textContent = "100";
    document.body.append(element);
  });
  await check();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("MONITOR_PRICE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const approval = extension.page.getByRole("button", { name: "批准并继续" });
  await expect(approval).toBeVisible();
  await approval.click();
  await check();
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
  await extension.page.goto(`${providerServer.primaryUrl}/monitor-away`);
  await check();
  await expect
    .poll(async () => (await tasks()).find((task) => task.id === monitor.id)?.monitor?.state, {
      timeout: 20000,
    })
    .toBe("blocked");
  await extension.reload();
  await check();
  const reopenedPage = await extension.context.newPage();
  await reopenedPage.goto(`${providerServer.primaryUrl}/basic`);
  check = await reserve(extension, reopenedPage);
  await check();
  await reopenedPage.evaluate(() => {
    const element = document.createElement("div");
    element.id = "monitor-price";
    element.textContent = "80";
    document.body.append(element);
  });
  await check();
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
  await check();
  expect((await tasks()).some((task) => task.id === monitor.id)).toBe(false);
});
