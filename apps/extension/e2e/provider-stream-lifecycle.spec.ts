import { expect, test } from "./fixtures/extension";

test("cancels the actual provider HTTP stream after DONE while preserving the final answer", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
    .fill("STREAM_DONE_KEEP_OPEN");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("流结束文本已保留", { exact: true })).toBeVisible();
  await expect.poll(async () => (await extension.runStatuses()).includes("completed")).toBe(true);
  await expect.poll(() => providerServer.earlyStreamCloses).toBe(1);
  expect(providerServer.requests.get("STREAM_DONE_KEEP_OPEN")).toBe(1);
});
