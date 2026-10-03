import { expect, test } from "./fixtures/extension";

test("verifies sandbox runtime errors, CSP isolation, visual pixels, and cleanup", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();

  const composer = extension.page.getByRole("textbox", { name: "给 Agent 的指令" });
  await composer.fill("SANDBOX_JS_ERROR");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "需要批准的操作" })).toBeVisible();
  await expect.poll(() => extension.toolCalls("create_file")).toHaveLength(1);
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect
    .poll(async () => (await extension.toolCalls("create_file"))[0]?.status)
    .toBe("committed");
  await expect
    .poll(() => extension.toolCalls("verify_js"))
    .toContainEqual(expect.objectContaining({ status: "planned" }));
  await expect(extension.page.getByRole("heading", { name: "需要批准的操作" })).toBeVisible();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect
    .poll(() => extension.toolCalls("verify_js"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("sandbox runtime boom"),
      }),
    );
  await expect
    .poll(() => extension.toolCalls("verify_js"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("sandbox delayed console boom"),
      }),
    );
  await expect(extension.page.getByText("JavaScript sandbox 捕获完成")).toBeVisible();

  await composer.fill("SANDBOX_HTML_VISUAL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "需要批准的操作" })).toBeVisible();
  await expect.poll(() => extension.toolCalls("create_file")).toHaveLength(2);
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect
    .poll(async () => (await extension.toolCalls("create_file"))[1]?.status)
    .toBe("committed");
  await expect
    .poll(() => extension.toolCalls("verify_html"))
    .toContainEqual(expect.objectContaining({ status: "planned" }));
  await expect(extension.page.getByRole("heading", { name: "需要批准的操作" })).toBeVisible();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect(extension.page.getByText("HTML sandbox 验证完成")).toBeVisible();
  await expect
    .poll(() => extension.toolCalls("verify_html"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        artifactIds: [expect.any(String)],
        observation: expect.stringContaining("sandbox network blocked"),
      }),
    );
  await expect
    .poll(() => extension.toolCalls("verify_html"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("sandbox html delayed runtime boom"),
      }),
    );
  expect(providerServer.sandboxPingRequests).toBe(0);
  await expect
    .poll(() => extension.screenshotPixelStats())
    .toContainEqual(expect.objectContaining({ coloredPixels: expect.any(Number) }));
  const pixels = await extension.screenshotPixelStats();
  expect(pixels.some(({ coloredPixels }) => coloredPixels > 10_000)).toBe(true);
  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
});
