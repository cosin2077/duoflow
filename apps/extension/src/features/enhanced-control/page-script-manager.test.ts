import { describe, expect, it, vi } from "vitest";

import { ENHANCED_PAGE_SCRIPT_ID, EnhancedPageScriptManager } from "./page-script-manager";

function createBrowser(initiallyRegistered = false) {
  const registered = new Set(initiallyRegistered ? [ENHANCED_PAGE_SCRIPT_ID] : []);
  const scripting = {
    getRegisteredContentScripts: vi.fn(async () => [...registered].map((id) => ({ id }))),
    registerContentScripts: vi.fn(async (scripts: chrome.scripting.RegisteredContentScript[]) => {
      for (const script of scripts) registered.add(script.id);
    }),
    unregisterContentScripts: vi.fn(async ({ ids }: chrome.scripting.ContentScriptFilter) => {
      for (const id of ids ?? []) registered.delete(id);
    }),
    executeScript: vi.fn(async () => []),
  };
  const tabs = {
    query: vi.fn(async () => [{ id: 7 }, { id: 9 }, {}]),
  };
  return { registered, scripting, tabs };
}

describe("EnhancedPageScriptManager", () => {
  it("registers MAIN-world control and activates it in existing tabs only after enablement", async () => {
    const browser = createBrowser();
    const manager = new EnhancedPageScriptManager(browser.scripting, browser.tabs);

    await manager.reconcile(true);

    expect(browser.registered).toEqual(new Set([ENHANCED_PAGE_SCRIPT_ID]));
    expect(browser.scripting.registerContentScripts).toHaveBeenCalledWith([
      {
        id: ENHANCED_PAGE_SCRIPT_ID,
        js: ["page-tools.js"],
        // Only real HTTP(S) pages can host the MAIN-world wrapper.
        matches: ["http://*/*", "https://*/*"],
        allFrames: true,
        runAt: "document_start",
        world: "MAIN",
        // Registration is re-derived from the permission setting at every startup, so it must not
        // outlive the browser session and survive a revoked grant.
        persistAcrossSessions: false,
      },
    ]);
    expect(browser.scripting.executeScript).toHaveBeenCalledTimes(2);
    expect(browser.scripting.executeScript).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        files: ["page-tools.js"],
        target: { tabId: 7, allFrames: true },
        world: "MAIN",
        injectImmediately: true,
      }),
    );
  });

  it("unregisters control and disposes wrappers in every existing page when disabled", async () => {
    const browser = createBrowser(true);
    const manager = new EnhancedPageScriptManager(browser.scripting, browser.tabs);

    await manager.reconcile(false);

    expect(browser.registered.size).toBe(0);
    expect(browser.scripting.unregisterContentScripts).toHaveBeenCalledWith({
      ids: [ENHANCED_PAGE_SCRIPT_ID],
    });
    expect(browser.scripting.executeScript).toHaveBeenCalledTimes(2);
    expect(browser.scripting.executeScript).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        func: expect.any(Function),
        target: { tabId: 7, allFrames: true },
        world: "MAIN",
        injectImmediately: true,
      }),
    );
  });

  it("serializes rapid setting changes so the last requested state wins", async () => {
    const browser = createBrowser();
    const manager = new EnhancedPageScriptManager(browser.scripting, browser.tabs);

    await Promise.all([manager.reconcile(true), manager.reconcile(false)]);

    expect(browser.registered.size).toBe(0);
    expect(browser.scripting.registerContentScripts).toHaveBeenCalledOnce();
    expect(browser.scripting.unregisterContentScripts).toHaveBeenCalledOnce();
  });
});
