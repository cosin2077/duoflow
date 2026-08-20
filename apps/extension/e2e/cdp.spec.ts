import { expect, test } from "./fixtures/extension";

test("captures a full-page screenshot through the real CDP controller", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/tall`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("CDP_SCREENSHOT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect(extension.page.getByText("全页截图已保存")).toBeVisible();
  await expect
    .poll(() => extension.artifacts())
    .toContainEqual(
      expect.objectContaining({
        kind: "screenshot",
        mimeType: "image/png",
        size: expect.any(Number),
      }),
    );

  const acquireAfterIdleDetach = () =>
    extension.worker().then((worker) =>
      worker.evaluate(async (targetUrl) => {
        const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === targetUrl);
        if (tab?.id === undefined) throw new Error("CDP E2E tab is missing");
        try {
          await chrome.debugger.attach({ tabId: tab.id }, "1.3");
          await chrome.debugger.detach({ tabId: tab.id });
          return true;
        } catch {
          return false;
        }
      }, extension.page.url()),
    );
  await expect.poll(acquireAfterIdleDetach, { timeout: 20_000 }).toBe(true);
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("CDP_SCREENSHOT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect
    .poll(() => extension.toolCalls("cdp_capture_screenshot"))
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "committed", artifactIds: [expect.any(String)] }),
        expect.objectContaining({ status: "committed", artifactIds: [expect.any(String)] }),
      ]),
    );
});
