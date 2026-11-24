import { expect, test } from "./fixtures/extension";

test("lists ordinary and protected tabs through the native browser control tool", async ({
  extension,
  providerServer,
}) => {
  await extension.enablePermissions(["browserControl"]);
  await extension.configureProvider(providerServer.primaryUrl);
  const protectedPage = await extension.context.newPage();
  await protectedPage.goto("chrome://extensions/");
  let sidepanel: import("@playwright/test").Page | undefined;
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    sidepanel = await extension.openExtensionPage("sidepanel.html");
    const input = sidepanel.getByRole("combobox", { name: "给 Agent 的指令" });
    await input.fill("BROWSER_TAB_LIST");
    await input.press("Enter");

    await expect
      .poll(async () => extension.toolCalls("browser_tabs_list"))
      .toEqual([expect.objectContaining({ status: "committed" })]);
    const [call] = await extension.toolCalls("browser_tabs_list");
    expect(call?.observation).toContain('"targetClass":"injectable"');
    expect(call?.observation).toContain('"targetClass":"protected"');
    expect(call?.observation).toContain("chrome://extensions/");
  } finally {
    await sidepanel?.close();
    await protectedPage.close();
  }
});

test("activates a target tab and focuses its other Chrome window", async ({
  extension,
  providerServer,
}) => {
  await extension.enablePermissions(["browserControl"]);
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const worker = await extension.worker();
  const windows = await worker.evaluate(async (url) => {
    const source = (await chrome.tabs.query({ url }))[0];
    if (source?.id === undefined) throw new Error("Source tab missing");
    const created = await chrome.windows.create({ url: "about:blank", focused: false });
    const target = created?.tabs?.[0];
    if (created?.id === undefined || target?.id === undefined)
      throw new Error("Target window missing");
    await chrome.windows.update(source.windowId, { focused: true });
    return { targetTabId: target.id, targetWindowId: created.id, sourceWindowId: source.windowId };
  }, `${providerServer.primaryUrl}/basic`);
  let sidepanel: import("@playwright/test").Page | undefined;
  try {
    expect(windows.targetWindowId).not.toBe(windows.sourceWindowId);
    await expect
      .poll(() =>
        worker.evaluate(
          async (id) => (await chrome.windows.get(id)).focused,
          windows.targetWindowId,
        ),
      )
      .toBe(false);
    sidepanel = await extension.openExtensionPage("sidepanel.html");
    const input = sidepanel.getByRole("combobox", { name: "给 Agent 的指令" });
    await input.fill(`BROWSER_TAB_ACTIVATE:${windows.targetTabId}`);
    await input.press("Enter");
    await expect
      .poll(() => extension.toolCalls("browser_tab_update"))
      .toEqual([expect.objectContaining({ status: "committed" })]);
    await expect
      .poll(() =>
        worker.evaluate(
          async ({ targetTabId, targetWindowId }) => ({
            focused: (await chrome.windows.get(targetWindowId)).focused,
            active: (await chrome.tabs.get(targetTabId)).active,
          }),
          windows,
        ),
      )
      .toEqual({ focused: true, active: true });
  } finally {
    await sidepanel?.close();
    await worker.evaluate((id) => chrome.windows.remove(id), windows.targetWindowId);
  }
});
