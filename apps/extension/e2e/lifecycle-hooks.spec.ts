import { expect, test } from "./fixtures/extension";

test("runs a persisted lifecycle hook asynchronously in its exact-origin MAIN world", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  const hook = {
    schemaVersion: 1,
    id: "hook_chromium_e2e",
    name: "Chromium 生命周期验证",
    scope: { type: "origin", origin: new URL(pageUrl).origin },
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
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.evaluate(async (value) => {
      await chrome.storage.local.set({ "lifecycle-hooks.v1": [value] });
    }, hook);
  } finally {
    await options.close();
  }
  expect(await extension.rpc<Array<{ id: string }>>("settings.lifecycle-hooks.load", {})).toEqual([
    expect.objectContaining({ id: hook.id }),
  ]);
  await extension.page.goto(`${providerServer.secondaryUrl}/basic`);
  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect
    .poll(() =>
      extension.page.evaluate(
        () => (window as Window & { __webAssistLifecycleE2E?: unknown }).__webAssistLifecycleE2E,
      ),
    )
    .toBeUndefined();

  await extension.page.goto(pageUrl);
  await expect
    .poll(() =>
      extension.page.evaluate(
        () =>
          (
            window as Window & {
              __webAssistLifecycleE2E?: { trigger: string; sharedWindow: boolean };
            }
          ).__webAssistLifecycleE2E,
      ),
    )
    .toEqual({ trigger: "document_start", sharedWindow: true });
  await extension.page.reload();
  await expect
    .poll(() =>
      extension.page.evaluate(
        () =>
          (
            window as Window & {
              __webAssistLifecycleE2E?: { trigger: string; sharedWindow: boolean };
            }
          ).__webAssistLifecycleE2E,
      ),
    )
    .toEqual({ trigger: "document_start", sharedWindow: true });
});
