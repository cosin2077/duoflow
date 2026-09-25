import { expect, test } from "./fixtures/extension";

test("runs a persisted lifecycle hook asynchronously in its exact-origin MAIN world", async ({
  extension,
  providerServer,
}) => {
  const diagnostics: string[] = [];
  extension.page.on("console", (message) => diagnostics.push(`page:${message.text()}`));
  extension.page.on("pageerror", (error) => diagnostics.push(`pageerror:${error.message}`));
  const cdp = await extension.context.newCDPSession(extension.page);
  await cdp.send("Runtime.enable");
  cdp.on("Runtime.consoleAPICalled", ({ type, args, executionContextId }) => {
    diagnostics.push(
      `cdp:${executionContextId}:${type}:${args.map((argument) => argument.value ?? argument.description ?? "").join(" ")}`,
    );
  });
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const worker = await extension.worker();
  worker.on("console", (message) => diagnostics.push(`worker:${message.text()}`));
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  const origin = new URL(pageUrl).origin;
  const now = Date.now();
  const hook = {
    schemaVersion: 1,
    id: "hook_chromium_e2e",
    name: "Chromium 生命周期验证",
    scope: { type: "origin", origin },
    triggers: ["document_start"],
    source: `async ({ window, pageWindow, event, log }) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      window.__webAssistLifecycleE2E = {
        trigger: event.type,
        sharedWindow: pageWindow === window,
      };
      log("chromium lifecycle complete");
      return { completed: true };
    }`,
    options: { debounceMs: 50, timeoutMs: 2_000, maxRunsPerDocument: 5 },
    enabled: true,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.evaluate(async (value) => {
      await chrome.storage.local.set({ "lifecycle-hooks.v1": [value] });
    }, hook);
  } finally {
    await options.close();
  }
  expect(await extension.rpc<Array<{ id: string }>>("settings.lifecycle-hooks.load", {})).toEqual(
    [expect.objectContaining({ id: hook.id })],
  );
  expect(
    await extension.rpc<{ permissions: { enhancedControl: { enabled: boolean } } }>(
      "settings.get",
      {},
    ),
  ).toMatchObject({ permissions: { enhancedControl: { enabled: true } } });

  await extension.page.goto(`${providerServer.secondaryUrl}/basic`);
  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect
    .poll(() =>
      extension.page.evaluate(() =>
        (window as Window & { __webAssistLifecycleE2E?: unknown }).__webAssistLifecycleE2E,
      ),
    )
    .toBeUndefined();

  await extension.page.goto(pageUrl);
  const directResult = await worker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
    if (tab?.id === undefined) throw new Error("Lifecycle E2E target tab is missing");
    return chrome.userScripts.execute({
      target: { tabId: tab.id, frameIds: [0] },
      world: "MAIN",
      injectImmediately: true,
      js: [{ code: "(() => { window.__webAssistDirectScriptE2E = true; return true; })()" }],
    });
  }, pageUrl);
  expect(directResult).toEqual([expect.objectContaining({ result: true })]);
  await expect
    .poll(() =>
      extension.page.evaluate(
        () => (window as Window & { __webAssistDirectScriptE2E?: boolean }).__webAssistDirectScriptE2E,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      extension.page.evaluate(() =>
        (window as Window & {
          __webAssistLifecycleE2E?: { trigger: string; sharedWindow: boolean };
        }).__webAssistLifecycleE2E,
      ),
    )
    .toEqual({ trigger: "document_start", sharedWindow: true })
  .catch((error: unknown) => {
      console.error("Lifecycle E2E diagnostics", diagnostics, directResult);
      throw error;
    });
  await extension.page.reload();
  await expect
    .poll(() =>
      extension.page.evaluate(() =>
        (window as Window & {
          __webAssistLifecycleE2E?: { trigger: string; sharedWindow: boolean };
        }).__webAssistLifecycleE2E,
      ),
    )
    .toEqual({ trigger: "document_start", sharedWindow: true });
  await cdp.detach();
});
