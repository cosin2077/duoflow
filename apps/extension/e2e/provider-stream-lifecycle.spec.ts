import { expect, test } from "./fixtures/extension";

test("cancels the actual provider HTTP stream after DONE while preserving the final answer", async ({
  extension,
  providerServer,
}) => {
  const initialCloses = providerServer.earlyStreamCloses;
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
    .fill("STREAM_DONE_KEEP_OPEN");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("流结束文本已保留", { exact: true })).toBeVisible();
  await expect.poll(async () => (await extension.runStatuses()).includes("completed")).toBe(true);
  await expect.poll(() => providerServer.earlyStreamCloses).toBe(initialCloses + 1);
  expect(providerServer.requests.get("STREAM_DONE_KEEP_OPEN")).toBe(1);
});

test("preserves partial output, fails native stream errors and dispatches no buffered tool", async ({
  extension,
  providerServer,
}) => {
  const initialCloses = providerServer.earlyStreamCloses;
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
    .fill("STREAM_NATIVE_ERROR");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("连接失败前的正文已保留", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  expect(await extension.toolCalls("page_snapshot")).toEqual([]);
  expect(providerServer.requestCount("STREAM_NATIVE_ERROR")).toBe(1);
  await expect.poll(() => providerServer.earlyStreamCloses).toBe(initialCloses + 1);
});
