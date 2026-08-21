import { expect, test } from "./fixtures/extension";

test("registers the toolbar action and opens Settings as the Side Panel default", async ({
  extension,
}) => {
  await expect
    .poll(() =>
      extension
        .worker()
        .then(async (worker) =>
          worker.evaluate(
            async () => (await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick === true,
          ),
        ),
    )
    .toBe(true);

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await expect(sidepanel.getByRole("heading", { name: "Web Assist" })).toBeVisible();
    await expect(sidepanel.getByRole("region", { name: "模型与 API" })).toBeVisible();
    await expect(sidepanel.getByRole("heading", { name: "浏览器任务" })).toHaveCount(0);
  } finally {
    await sidepanel.close();
  }
});

test("injects one persistent page shell and registers the cross-origin frame executor", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(extension.page.getByRole("heading", { name: "E2E Basic" })).toBeVisible();

  await extension.page.reload();
  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);

  const frameResponse = await (await extension.worker()).evaluate(
    async ({ frameUrl, pageUrl }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (tab?.id === undefined) throw new Error("E2E tab is missing");
      const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
      const frame = frames?.find((candidate) => candidate.url === frameUrl);
      if (!frame) throw new Error("Cross-origin frame is missing");
      return chrome.tabs.sendMessage(
        tab.id,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "page.execute",
          params: { documentId: "intentionally-stale", command: { type: "snapshot" } },
        },
        { frameId: frame.frameId },
      );
    },
    {
      frameUrl: `${providerServer.secondaryUrl}/frame`,
      pageUrl: extension.page.url(),
    },
  );

  expect(frameResponse).toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
  const cdp = await extension.context.newCDPSession(extension.page);
  try {
    const { targetInfos } = await cdp.send("Target.getTargets");
    expect(targetInfos).toContainEqual(
      expect.objectContaining({ type: "iframe", url: `${providerServer.secondaryUrl}/frame` }),
    );
  } finally {
    await cdp.detach();
  }
});

test("keeps the injected agent within a narrow viewport", async ({ extension }) => {
  await extension.page.setViewportSize({ width: 360, height: 800 });
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();

  const panel = extension.page.getByRole("region", { name: "Web Assist 对话" });
  await expect(panel).toBeVisible();
  const bounds = await panel.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(360);
  await expect
    .poll(() => extension.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});

test("renders real settings and exports a redacted diagnostic download", async ({ extension }) => {
  const options = await extension.openExtensionPage("options.html");
  await expect(options.getByRole("heading", { name: "Web Assist" })).toBeVisible();
  await expect(options.getByRole("region", { name: "服务与备份" })).toBeVisible();

  const download = options.waitForEvent("download");
  await options.getByRole("button", { name: "导出脱敏诊断" }).click();

  expect((await download).suggestedFilename()).toBe("web-assist-diagnostics.json");
});
