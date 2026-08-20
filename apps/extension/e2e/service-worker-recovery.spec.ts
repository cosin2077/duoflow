import { expect, test } from "./fixtures/extension";

test("recovers an active run after the extension service worker restarts", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("RECOVER_WORKER");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => providerServer.requestCount("RECOVER_WORKER")).toBe(1);

  await extension.reload();
  await extension.page.reload();

  await expect.poll(() => providerServer.requestCount("RECOVER_WORKER")).toBeGreaterThanOrEqual(2);
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(extension.page.getByText("后台恢复完成")).toBeVisible();
});
