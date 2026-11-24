import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test("captures page console output continuously and clears queued document records", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.evaluate(() => console.error("continuous-console-capture-marker"));
  await extension.page.waitForTimeout(300);

  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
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

test("captures full-page screenshots and recovers after a debugger detach", async ({
  extension,
  providerServer,
}) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  await check();
  await extension.page.goto(`${providerServer.primaryUrl}/wide`);
  await check();
  await extension.page.evaluate(() => {
    const sentinel = document.createElement("div");
    sentinel.id = "screenshot-owned-ui-sentinel";
    sentinel.setAttribute("data-web-assist-root", "");
    sentinel.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:rgb(255,0,255)";
    document.body.append(sentinel);
  });
  await check();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await check();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CDP_SCREENSHOT");
  await check();
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect(extension.page.getByText("全页截图已保存")).toBeVisible();
  await check();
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
  await expect
    .poll(() =>
      extension.page
        .locator("#screenshot-owned-ui-sentinel")
        .evaluate((element) => getComputedStyle(element).display),
    )
    .toBe("block");
  const artifacts = await extension.artifacts();
  const modelScreenshot = artifacts.find(({ name }) => name === "full-page-model.png");
  if (!modelScreenshot) throw new Error("model screenshot artifact is missing");
  const pixelStats = await extension.screenshotPixelStats({ includeImage: true });
  const screenshot = pixelStats.find(({ artifactId }) => artifactId === modelScreenshot.id);
  if (!screenshot?.pngBase64) throw new Error("model screenshot image bytes are missing");
  const sentinelPixels = await extension.page.evaluate(async (pngBase64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${pngBase64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("screenshot pixel canvas is unavailable");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset] === 255 && pixels[offset + 1] === 0 && pixels[offset + 2] === 255)
        count += 1;
    }
    return count;
  }, screenshot.pngBase64);
  expect(sentinelPixels).toBe(0);

  const debuggerDetached = await (await extension.worker()).evaluate(async (targetUrl) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === targetUrl);
    if (tab?.id === undefined) throw new Error("CDP E2E tab is missing");
    try {
      await chrome.debugger.detach({ tabId: tab.id });
      return true;
    } catch {
      return false;
    }
  }, extension.page.url());
  expect(debuggerDetached).toBe(true);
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
