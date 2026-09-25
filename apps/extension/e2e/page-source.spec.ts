import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";

interface RpcResult {
  ok: boolean;
  value?: unknown;
  error?: { code?: string; message?: string };
}

async function rpc(page: Page, method: string, params: unknown): Promise<RpcResult> {
  return page.evaluate(
    async ({ method, params }) =>
      chrome.runtime.sendMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method,
        params,
      }),
    { method, params },
  );
}

async function tabIdFor(page: Page, url: string): Promise<number> {
  return page.evaluate(async (targetUrl) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === targetUrl);
    if (tab?.id === undefined) throw new Error(`Target tab is missing: ${targetUrl}`);
    return tab.id;
  }, url);
}

async function debuggerAttached(page: Page, tabId: number): Promise<boolean> {
  return page.evaluate(
    async (targetTabId) =>
      (await chrome.debugger.getTargets()).some(
        (target) => target.tabId === targetTabId && target.attached,
      ),
    tabId,
  );
}

test("captures, searches and reads HTML, JavaScript and CSS, then rolls back an overlay", async ({
  extension,
  providerServer,
}) => {
  await extension.enablePermissions(["pageSource"]);
  const targetUrl = `${providerServer.primaryUrl}/page-source`;
  await extension.page.goto(targetUrl);
  await expect(extension.page.getByRole("heading", { name: "Page Source Fixture" })).toBeVisible();

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    const tabId = await tabIdFor(sidepanel, targetUrl);
    const debuggerAttachedBefore = await debuggerAttached(sidepanel, tabId);
    const captured = await rpc(sidepanel, "page.source.capture", { tabId });
    expect(captured, JSON.stringify(captured)).toMatchObject({ ok: true });
    const resources = captured.value as Array<{
      id: string;
      kind: string;
      url: string;
      availability: string;
      sourceMapUrl?: string;
    }>;
    expect(resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "dom", availability: "available" }),
        expect.objectContaining({ kind: "script", url: expect.stringContaining("page-source.js") }),
        expect.objectContaining({
          kind: "stylesheet",
          url: expect.stringContaining("page-source.css"),
        }),
        expect.objectContaining({
          kind: "script",
          url: expect.stringContaining("/src/page-source.ts"),
          sourceMapUrl: expect.stringContaining("page-source.js.map"),
        }),
      ]),
    );

    const scriptSearch = await rpc(sidepanel, "page.source.search", {
      tabId,
      text: "PAGE_SOURCE_FIXTURE",
    });
    const cssSearch = await rpc(sidepanel, "page.source.search", {
      tabId,
      text: "--page-source-accent",
    });
    const mappedSourceSearch = await rpc(sidepanel, "page.source.search", {
      tabId,
      text: "RESTORED_SOURCE_MAP_FIXTURE",
    });
    const generatedMappedSearch = await rpc(sidepanel, "page.source.search", {
      tabId,
      text: 'window.RESTORED_SOURCE_MAP_FIXTURE = "generated source"',
    });
    expect(scriptSearch).toMatchObject({ ok: true });
    expect(cssSearch).toMatchObject({ ok: true });
    expect(mappedSourceSearch).toMatchObject({ ok: true });
    expect(generatedMappedSearch).toMatchObject({ ok: true });
    const scriptHit = (scriptSearch.value as Array<{ resourceId: string; snippet: string }>)[0];
    expect(scriptHit?.snippet).toContain("PAGE_SOURCE_FIXTURE");
    expect((cssSearch.value as Array<{ snippet: string }>)[0]?.snippet).toContain(
      "--page-source-accent",
    );
    const mappedSourceHit = (mappedSourceSearch.value as Array<{ resourceId: string }>)[0];
    expect(mappedSourceHit).toBeDefined();
    const mappedSourceRead = await rpc(sidepanel, "page.source.read", {
      resourceId: mappedSourceHit?.resourceId,
      startLine: 1,
      lineCount: 20,
    });
    expect(mappedSourceRead).toMatchObject({ ok: true });
    expect((mappedSourceRead.value as { text: string }).text).toContain(
      "RESTORED_SOURCE_MAP_FIXTURE",
    );
    const generatedMappedHit = (
      generatedMappedSearch.value as Array<{
        resourceId: string;
        originalLocation?: { url: string; line: number; column: number };
      }>
    )[0];
    expect(generatedMappedHit?.originalLocation).toEqual({
      url: `${providerServer.primaryUrl}/src/page-source.ts`,
      line: 1,
      column: 1,
    });

    const read = await rpc(sidepanel, "page.source.read", {
      resourceId: scriptHit?.resourceId,
      startLine: 1,
      lineCount: 20,
    });
    expect(read).toMatchObject({ ok: true });
    expect((read.value as { text: string }).text).toContain("PAGE_SOURCE_FIXTURE");

    const applied = await rpc(sidepanel, "page.source.overlay.apply", {
      tabId,
      kind: "css",
      code: "#page-source-target { outline: 7px solid rgb(1, 2, 3); }",
      persistent: false,
    });
    expect(applied).toMatchObject({ ok: true });
    await expect
      .poll(() =>
        extension.page
          .locator("#page-source-target")
          .evaluate((element) => getComputedStyle(element).outlineWidth),
      )
      .toBe("7px");

    const overlayId = (applied.value as { id: string }).id;
    await expect(
      rpc(sidepanel, "page.source.overlay.toggle", { id: overlayId, enabled: false }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      rpc(sidepanel, "page.source.overlay.toggle", { id: overlayId, enabled: true }),
    ).resolves.toMatchObject({ ok: true });
    await expect
      .poll(() =>
        extension.page
          .locator("#page-source-target")
          .evaluate((element) => getComputedStyle(element).outlineWidth),
      )
      .toBe("7px");
    await expect(
      rpc(sidepanel, "page.source.overlay.remove", { id: overlayId }),
    ).resolves.toMatchObject({
      ok: true,
      value: true,
    });
    await expect
      .poll(() =>
        extension.page
          .locator("#page-source-target")
          .evaluate((element) => getComputedStyle(element).outlineWidth),
      )
      .not.toBe("7px");

    await expect
      .poll(() => debuggerAttached(sidepanel, tabId), { timeout: 20_000 })
      .toBe(debuggerAttachedBefore);
  } finally {
    await sidepanel.close();
  }
});

test("returns PROTECTED_TARGET for Chrome pages without leaving a debugger session", async ({
  extension,
}) => {
  await extension.enablePermissions(["pageSource"]);
  const protectedPage = await extension.context.newPage();
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await protectedPage.goto("chrome://extensions/");
    const tabId = await tabIdFor(sidepanel, "chrome://extensions/");
    const debuggerAttachedBefore = await debuggerAttached(sidepanel, tabId);
    await expect(rpc(sidepanel, "page.source.capture", { tabId })).resolves.toMatchObject({
      ok: false,
      error: { code: "PROTECTED_TARGET" },
    });
    await expect(debuggerAttached(sidepanel, tabId)).resolves.toBe(debuggerAttachedBefore);
  } finally {
    await sidepanel.close();
    await protectedPage.close();
  }
});
