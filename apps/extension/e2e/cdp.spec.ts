import { expect, test } from "./fixtures/extension";

test("captures page console output continuously and clears queued document records", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.evaluate(() => console.error("continuous-console-capture-marker"));
  await extension.page.waitForTimeout(300);

  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("CONSOLE_LOG_CAPTURE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("console_logs"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("continuous-console-capture-marker"),
      }),
    );

  await extension.page.evaluate(() => console.warn("console-log-clear-marker"));
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CONSOLE_LOG_CLEAR");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("console_logs"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: '{"ok":true,"cleared":true}',
      }),
    );

  await extension.page.evaluate(() => console.log("console-log-after-clear-marker"));
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("CONSOLE_LOG_CAPTURE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("console_logs"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("console-log-after-clear-marker"),
      }),
    );
  const observations = (await extension.toolCalls("console_logs")).map(
    ({ observation }) => observation ?? "",
  );
  const afterClearRead = observations.find((observation) =>
    observation.includes("console-log-after-clear-marker"),
  );
  expect(afterClearRead).toBeDefined();
  expect(afterClearRead).not.toContain("console-log-clear-marker");
});

test("captures a full-page screenshot through the real CDP controller", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/wide`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CDP_SCREENSHOT");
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
  await expect
    .poll(async () => (await extension.artifacts()).map(({ name }) => name).sort())
    .toEqual(["full-page-hd.png", "full-page-model.png"]);
  await expect
    .poll(() => extension.toolCalls("take_screenshot"))
    .toContainEqual(
      expect.objectContaining({
        observation: expect.stringContaining("coord_space=fullpage"),
        artifactIds: [expect.any(String)],
      }),
    );

  await extension.page.waitForTimeout(16_000);
  const releasedAfterIdle = await (await extension.worker()).evaluate(async (targetUrl) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === targetUrl);
    if (tab?.id === undefined) throw new Error("CDP E2E tab is missing");
    try {
      await chrome.debugger.detach({ tabId: tab.id });
      return false;
    } catch {
      return true;
    }
  }, extension.page.url());
  expect(releasedAfterIdle).toBe(true);
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CDP_SCREENSHOT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect
    .poll(() => extension.toolCalls("take_screenshot"))
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "committed", artifactIds: [expect.any(String)] }),
        expect.objectContaining({ status: "committed", artifactIds: [expect.any(String)] }),
      ]),
    );
});
