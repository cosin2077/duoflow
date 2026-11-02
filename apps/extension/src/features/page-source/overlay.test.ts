import "fake-indexeddb/auto";

import { domainError } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { PageSourceOverlayService } from "./overlay";

const databases: WebAssistDatabase[] = [];
afterEach(async () => Promise.all(databases.splice(0).map((database) => database.delete())));

function setup(
  userScriptsAvailable = true,
  authorizeJavaScript: () => Promise<void> = async () => undefined,
) {
  const database = new WebAssistDatabase(`web-assist-overlays-${crypto.randomUUID()}`);
  databases.push(database);
  const insertCSS = vi.fn(async () => undefined);
  const removeCSS = vi.fn(async () => undefined);
  const executeUserScript = vi.fn(async () => undefined);
  const registerUserScript = vi.fn(async () => undefined);
  const unregisterUserScript = vi.fn(async () => undefined);
  const currentTarget = vi.fn(async () => ({
    documentId: "document-1",
    url: "https://example.test/page",
  }));
  const gateway = {
    insertCSS,
    removeCSS,
    executeUserScript,
    registerUserScript,
    unregisterUserScript,
    userScriptsAvailable: async () => userScriptsAvailable,
    currentTarget,
    now: () => 10,
  };
  return {
    database,
    insertCSS,
    removeCSS,
    executeUserScript,
    registerUserScript,
    unregisterUserScript,
    currentTarget,
    service: new PageSourceOverlayService(database, gateway, authorizeJavaScript),
  };
}

describe("PageSourceOverlayService", () => {
  it.each(["css", "javascript"] as const)(
    "retains a %s overlay when removal fails and permits a later retry",
    async (kind) => {
      const { service, database, removeCSS, unregisterUserScript } = setup();
      const overlay = await service.apply({
        tabId: 3,
        documentId: "document-1",
        url: "https://example.test/page",
        kind,
        code: kind === "css" ? "body { color: red; }" : "window.fixture = true;",
        persistent: true,
      });
      const cleanup = kind === "css" ? removeCSS : unregisterUserScript;
      cleanup.mockRejectedValueOnce(new Error("cleanup failed"));
      await expect(service.remove(overlay.id)).rejects.toBeDefined();
      await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
        enabled: true,
      });
      await expect(service.remove(overlay.id)).resolves.toBe(true);
      await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toBeUndefined();
    },
  );

  it.each(["css", "javascript"] as const)(
    "reports a failed %s revocation without falsely clearing its active record",
    async (kind) => {
      const { service, database, removeCSS, unregisterUserScript } = setup();
      const overlay = await service.apply({
        tabId: 3,
        documentId: "document-1",
        url: "https://example.test/page",
        kind,
        code: kind === "css" ? "body { color: red; }" : "window.fixture = true;",
        persistent: true,
      });
      const cleanup = kind === "css" ? removeCSS : unregisterUserScript;
      cleanup.mockRejectedValueOnce(new Error("cleanup failed"));
      await expect(service.revokeAll()).rejects.toBeDefined();
      await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
        enabled: true,
      });
      await service.revokeAll();
      await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
        enabled: false,
      });
    },
  );

  it("does not report CSS disabled if removing the active stylesheet failed", async () => {
    const { service, database, removeCSS } = setup();
    const overlay = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { color: red; }",
      persistent: true,
    });
    removeCSS.mockRejectedValueOnce(new Error("cleanup failed"));
    await expect(service.setEnabled(overlay.id, false)).rejects.toBeDefined();
    await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
      enabled: true,
      applications: [{ tabId: 3, documentId: "document-1" }],
    });
  });

  it("applies, replays and rolls back persistent CSS by exact document identity", async () => {
    const { service, insertCSS, removeCSS } = setup();
    const overlay = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { outline: 2px solid red; }",
      persistent: true,
      urlPattern: "https://example.test/*",
    });
    await service.replay(3, "document-2", "https://example.test/next");
    await service.remove(overlay.id);

    expect(insertCSS).toHaveBeenNthCalledWith(1, 3, "body { outline: 2px solid red; }");
    expect(insertCSS).toHaveBeenNthCalledWith(2, 3, "body { outline: 2px solid red; }");
    expect(removeCSS).toHaveBeenCalledWith(3, "body { outline: 2px solid red; }");
  });

  it("revokes persistent CSS from every tab where it was replayed", async () => {
    const { service, removeCSS, database } = setup();
    const overlay = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { outline: 2px solid red; }",
      persistent: true,
      urlPattern: "https://example.test/*",
    });
    await service.replay(4, "document-2", "https://example.test/next");
    await service.replay(5, "document-3", "https://example.test/final");

    await service.revokeAll();

    expect(removeCSS.mock.calls).toEqual(
      expect.arrayContaining([
        [3, overlay.code],
        [4, overlay.code],
        [5, overlay.code],
      ]),
    );
    await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
      enabled: false,
      applications: [],
    });
  });

  it("retains every applied tab when persistent CSS replays concurrently", async () => {
    const { service, database, removeCSS } = setup();
    const overlay = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { color: red; }",
      persistent: true,
    });

    await Promise.all([
      service.replay(4, "document-2", "https://example.test/next"),
      service.replay(5, "document-3", "https://example.test/final"),
    ]);
    await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
      applications: [
        { tabId: 3, documentId: "document-1" },
        { tabId: 4, documentId: "document-2" },
        { tabId: 5, documentId: "document-3" },
      ],
    });

    await service.revokeAll();
    expect(removeCSS.mock.calls).toEqual(
      expect.arrayContaining([
        [3, overlay.code],
        [4, overlay.code],
        [5, overlay.code],
      ]),
    );
  });

  it("does not insert persistent CSS twice when the same document is recovered", async () => {
    const { service, insertCSS, database } = setup();
    const overlay = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { color: red; }",
      persistent: true,
    });

    await service.replay(3, "document-1", "https://example.test/page");

    expect(insertCSS).toHaveBeenCalledTimes(1);
    await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
      applications: [{ tabId: 3, documentId: "document-1" }],
    });
  });

  it("removes replayed CSS when the applied-tab budget is exhausted", async () => {
    const setupResult = setup();
    const overlay = await setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { color: red; }",
      persistent: true,
    });
    await setupResult.database.pageSourceOverlays.put({
      ...overlay,
      applications: Array.from({ length: 200 }, (_, index) => ({
        tabId: index + 1,
        documentId: `document-${index + 1}`,
      })),
    });

    await expect(
      setupResult.service.replay(201, "document-201", "https://example.test/next"),
    ).rejects.toThrow();
    expect(setupResult.removeCSS).toHaveBeenCalledWith(201, overlay.code);
  });

  it("rolls back a replay that commits after permission revocation", async () => {
    const setupResult = setup();
    const overlay = await setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { color: red; }",
      persistent: true,
    });
    let finishWrite: () => void = () => undefined;
    const writing = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const originalPut = setupResult.database.pageSourceOverlays.put.bind(
      setupResult.database.pageSourceOverlays,
    );
    vi.spyOn(setupResult.database.pageSourceOverlays, "put")
      .mockImplementationOnce(originalPut)
      .mockImplementationOnce((...arguments_) =>
        originalPut(...arguments_).then(async (result) => {
          await writing;
          return result;
        }),
      );

    const replay = setupResult.service.replay(4, "document-2", "https://example.test/next");
    await vi.waitFor(() => expect(setupResult.insertCSS).toHaveBeenCalledTimes(2));
    const revoke = setupResult.service.revokeAll();
    finishWrite();
    await Promise.all([replay, revoke]);

    expect(setupResult.removeCSS).toHaveBeenCalledWith(4, overlay.code);
    await expect(setupResult.database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
      enabled: false,
      applications: [],
    });
  });

  it("releases historical tab applications before replaying a new document", async () => {
    const setupResult = setup();
    const overlay = await setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { color: red; }",
      persistent: true,
    });
    await setupResult.service.replay(4, "document-2", "https://example.test/next");

    await setupResult.service.replay(4, "document-3", "https://other.example/page");

    await expect(setupResult.database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
      applications: [{ tabId: 3, documentId: "document-1" }],
    });
  });

  it("requires userScripts for JavaScript and rejects protected targets", async () => {
    const unavailable = setup(false).service;
    await expect(
      unavailable.apply({
        tabId: 3,
        documentId: "document-1",
        url: "https://example.test/page",
        kind: "javascript",
        code: "document.body.dataset.overlay = 'yes'",
        persistent: false,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });

    const available = setup().service;
    await expect(
      available.apply({
        tabId: 3,
        documentId: "document-1",
        url: "chrome://extensions/",
        kind: "css",
        code: "body {}",
        persistent: false,
      }),
    ).rejects.toMatchObject({ code: "PROTECTED_TARGET" });
  });

  it("requires Enhanced Page Control before applying or re-enabling JavaScript", async () => {
    let authorized = true;
    const authorizeJavaScript = vi.fn(async () => {
      if (!authorized) {
        throw domainError("PERMISSION_DENIED", "Enhanced Page Control is disabled");
      }
    });
    const setupResult = setup(true, authorizeJavaScript);
    const overlay = await setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "javascript",
      code: "document.body.dataset.overlay = 'yes'",
      persistent: true,
    });
    await setupResult.service.setEnabled(overlay.id, false);
    authorized = false;

    await expect(
      setupResult.service.apply({
        tabId: 3,
        documentId: "document-1",
        url: "https://example.test/page",
        kind: "javascript",
        code: "document.body.dataset.overlay = 'no'",
        persistent: false,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(setupResult.service.setEnabled(overlay.id, true)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
  });

  it("revokes JavaScript overlays without disabling unrelated CSS overlays", async () => {
    const setupResult = setup();
    const css = await setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { color: red; }",
      persistent: true,
    });
    const script = await setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "javascript",
      code: "document.body.dataset.overlay = 'yes'",
      persistent: true,
    });

    await setupResult.service.revokeAll("javascript");

    await expect(setupResult.database.pageSourceOverlays.get(css.id)).resolves.toMatchObject({
      enabled: true,
    });
    await expect(setupResult.database.pageSourceOverlays.get(script.id)).resolves.toMatchObject({
      enabled: false,
    });
  });

  it("disables active CSS and persistent JavaScript overlays when permission is revoked", async () => {
    const { service, database, removeCSS, unregisterUserScript } = setup();
    const css = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { outline: 2px solid red; }",
      persistent: true,
    });
    const script = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "javascript",
      code: "document.body.dataset.overlay = 'yes'",
      persistent: true,
    });

    await service.revokeAll();

    expect(removeCSS).toHaveBeenCalledWith(3, css.code);
    expect(unregisterUserScript).toHaveBeenCalledWith(script.userScriptId);
    await expect(database.pageSourceOverlays.toArray()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: css.id, enabled: false }),
        expect.objectContaining({ id: script.id, enabled: false }),
      ]),
    );
  });

  it("rolls back CSS that finishes inserting after permission revocation", async () => {
    const setupResult = setup();
    let finishInsert: () => void = () => undefined;
    const inserting = new Promise<void>((resolve) => {
      finishInsert = resolve;
    });
    setupResult.insertCSS.mockImplementationOnce(async () => {
      await inserting;
      return undefined;
    });

    const pending = setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { outline: 2px solid red; }",
      persistent: true,
    });
    await vi.waitFor(() => expect(setupResult.insertCSS).toHaveBeenCalledOnce());
    await setupResult.service.revokeAll();
    finishInsert();

    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(setupResult.removeCSS).toHaveBeenCalledWith(3, "body { outline: 2px solid red; }");
    await expect(setupResult.database.pageSourceOverlays.toArray()).resolves.toEqual([]);
  });

  it("does not re-enable CSS after the tab navigates outside its bound pattern", async () => {
    const setupResult = setup();
    const overlay = await setupResult.service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "css",
      code: "body { outline: 2px solid red; }",
      persistent: true,
      urlPattern: "https://example.test/*",
    });
    await setupResult.service.setEnabled(overlay.id, false);
    setupResult.currentTarget.mockResolvedValueOnce({
      documentId: "document-2",
      url: "https://other.example/page",
    });

    await expect(setupResult.service.setEnabled(overlay.id, true)).rejects.toMatchObject({
      code: "STALE_TARGET",
    });
    expect(setupResult.insertCSS).toHaveBeenCalledTimes(1);
  });

  it("records a non-persistent JavaScript overlay it has already executed", async () => {
    const { service, database, executeUserScript, registerUserScript } = setup();
    const overlay = await service.apply({
      tabId: 3,
      documentId: "document-1",
      url: "https://example.test/page",
      kind: "javascript",
      code: "window.fixture = true;",
      persistent: false,
    });

    expect(executeUserScript).toHaveBeenCalledWith(3, "window.fixture = true;");
    expect(registerUserScript).not.toHaveBeenCalled();
    // The script ran in the page, so the audit record and its application trace must exist even
    // though there is no userScriptId to revoke.
    await expect(database.pageSourceOverlays.get(overlay.id)).resolves.toMatchObject({
      enabled: true,
      kind: "javascript",
      applications: [{ tabId: 3, documentId: "document-1" }],
    });
    expect(overlay.userScriptId).toBeUndefined();
  });
});
