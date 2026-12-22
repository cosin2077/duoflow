import { createId, RpcRequestSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import type { BackgroundMessageHandlerDependencies } from "./background-handler";
import { createBackgroundMessageHandler } from "./background-handler";

function request(method: string, params: unknown = {}) {
  return RpcRequestSchema.parse({ version: 1, id: createId("request"), method, params });
}

function dependencies() {
  const publicSettings = vi.fn(async () => ({ public: true }));
  const conversationVisibility = vi.fn(async () => undefined);
  return {
    extensionId: "extension-id",
    pagePluginRoute: vi.fn(() => undefined),
    pageSiteToolRoute: vi.fn(() => undefined),
    openSettings: vi.fn(async () => undefined),
    openUrl: vi.fn(async () => ({ id: 7 })),
    captureVisible: vi.fn(async () => "data:image/png;base64,AA=="),
    isTrusted: vi.fn(() => true),
    publicSettings,
    conversationVisibility,
    trustedRoutes: {
      settings: vi.fn(async (input: unknown) => ({ routed: "settings", input })),
      drive: vi.fn(async (input: unknown) => ({ routed: "drive", input })),
      companion: vi.fn(async (input: unknown) => ({ routed: "companion", input })),
      server: vi.fn(async (input: unknown) => ({ routed: "server", input })),
      runtime: vi.fn(async (input: unknown) => ({ routed: "runtime", input })),
      "remote-control": vi.fn(async (input: unknown) => ({ routed: "remote", input })),
      "page.source": vi.fn(async (input: unknown) => ({ routed: "source", input })),
    },
    registerDocument: vi.fn(async () => ({ registered: true })),
    captureConsole: vi.fn(async () => ({ accepted: 1 })),
    routeAgent: vi.fn(async () => ({ agent: true })),
    fallback: vi.fn(async () => ({ fallback: true })),
  } satisfies BackgroundMessageHandlerDependencies;
}

describe("background runtime message handler", () => {
  it.each(["system.background-tabs.list", "system.background-tabs.stop"])(
    "checks the Chrome sender for %s before routing",
    async (method) => {
      const deps = dependencies();
      const handle = createBackgroundMessageHandler(deps);
      const input = request(method, { id: "remote:a2a_test" });
      const sender = { id: "extension-id", url: "https://site.test" };
      deps.isTrusted.mockReturnValueOnce(false);
      await expect(handle(input, sender)).resolves.toMatchObject({
        ok: false,
        error: { code: "PERMISSION_DENIED" },
      });
      expect(deps.isTrusted).toHaveBeenCalledWith(sender, "extension-id");
      expect(deps.trustedRoutes.runtime).not.toHaveBeenCalled();
      await expect(
        handle(input, {
          id: "extension-id",
          url: "chrome-extension://extension-id/sidepanel.html",
        }),
      ).resolves.toMatchObject({ routed: "runtime" });
      expect(deps.fallback).not.toHaveBeenCalled();
    },
  );
  it("restricts favicon reads to authenticated top-level content documents", async () => {
    const deps = {
      ...dependencies(),
      readFavicon: vi.fn(async () => "data:image/png;base64,AA=="),
    };
    const handle = createBackgroundMessageHandler(deps);
    const input = request("extension.favicon.read", { url: "https://example.test/favicon.ico" });
    const sender = { id: "extension-id", tab: { id: 7 }, frameId: 0, documentId: "doc" };
    await expect(handle(input, sender)).resolves.toMatchObject({ ok: true });
    for (const invalid of [
      { ...sender, id: "other" },
      { ...sender, frameId: 1 },
      { ...sender, documentId: undefined },
      { ...sender, tab: undefined },
    ]) {
      await expect(handle(input, invalid)).resolves.toMatchObject({
        ok: false,
        error: { code: "PERMISSION_DENIED" },
      });
    }
    expect(deps.readFavicon).toHaveBeenCalledOnce();
  });

  it("accepts visibility reports only from top-level extension documents", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);
    const report = request("agent.ui.visibility", {
      conversationIds: ["conversation-1"],
      targetTabId: 9,
    });
    const sender = {
      id: "extension-id",
      url: "chrome-extension://extension-id/content.js",
      documentId: "document-1",
      frameId: 0,
      tab: { id: 9 },
    };

    await expect(handle(report, sender)).resolves.toMatchObject({
      ok: true,
      value: { accepted: true },
    });
    expect(deps.conversationVisibility).toHaveBeenCalledWith(["conversation-1"], sender, 9);
    await expect(handle(report, { ...sender, frameId: 2 })).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    await expect(
      handle(report, {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
        documentId: "sidepanel-document",
        frameId: 0,
      }),
    ).resolves.toMatchObject({ ok: true, value: { accepted: true } });
    await expect(handle(report, { ...sender, id: "website-origin" })).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
  });

  it("does not consume messages addressed to the offscreen clipboard document", () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);
    const message = {
      type: "duoflow.offscreen.clipboard.write",
      requestId: "request-1",
      text: "content",
    };

    expect(handle(message, { id: "extension-id" })).toBeUndefined();
    expect(
      handle(
        {
          type: "duoflow.offscreen.download.revoke",
          requestId: "request-2",
          downloadId: "download-1",
        },
        { id: "extension-id" },
      ),
    ).toBeUndefined();
    expect(
      handle(
        {
          type: "duoflow.offscreen.pdf.extract",
          url: "https://example.test/paper.pdf",
        },
        { id: "extension-id" },
      ),
    ).toBeUndefined();
    expect(
      handle(
        {
          type: "duoflow.page.selection.changed",
          text: "selected text",
          url: "https://example.test/article",
        },
        { id: "extension-id", tab: { id: 1 } },
      ),
    ).toBeUndefined();
    expect(deps.fallback).not.toHaveBeenCalled();
  });

  it("routes extension surfaces, URL opening, and visible capture through narrow adapters", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);

    const opened = request("extension.open", { view: "settings" });
    const url = request("extension.url.open", { url: "https://example.test/source" });
    const capture = request("capture.visible", {});

    await expect(handle(opened, { tab: { id: 3 } })).resolves.toMatchObject({
      ok: true,
      value: { opened: true },
    });
    await expect(handle(url, {})).resolves.toMatchObject({
      ok: true,
      value: { opened: true, tabId: 7 },
    });
    await expect(handle(capture, { tab: { windowId: 9 } })).resolves.toMatchObject({
      ok: true,
      value: "data:image/png;base64,AA==",
    });
    expect(deps.openSettings).toHaveBeenCalledWith(3, undefined);
    expect(deps.openUrl).toHaveBeenCalledWith("https://example.test/source");
    expect(deps.captureVisible).toHaveBeenCalledWith(9);
  });

  it("allows trusted extension pages to invoke capture.visible with explicit or resolved windowId", async () => {
    const deps = {
      ...dependencies(),
      isTrusted: vi.fn(() => true),
      resolveActiveWindowId: vi.fn(async () => 42),
    };
    const handle = createBackgroundMessageHandler(deps);

    await expect(
      handle(request("capture.visible", { windowId: 15 }), {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
      }),
    ).resolves.toMatchObject({ ok: true, value: "data:image/png;base64,AA==" });
    expect(deps.captureVisible).toHaveBeenCalledWith(15);

    await expect(
      handle(request("capture.visible", {}), {
        id: "extension-id",
        url: "chrome-extension://extension-id/sidepanel.html",
      }),
    ).resolves.toMatchObject({ ok: true, value: "data:image/png;base64,AA==" });
    expect(deps.resolveActiveWindowId).toHaveBeenCalledOnce();
    expect(deps.captureVisible).toHaveBeenCalledWith(42);
  });

  it("opens the custom tools editor without accepting arbitrary page destinations", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);

    await expect(
      handle(request("extension.open", { view: "settings", focus: "custom-tools" }), {
        tab: { id: 8 },
      }),
    ).resolves.toMatchObject({ ok: true, value: { opened: true } });
    await expect(
      handle(request("extension.open", { view: "settings", focus: "https://evil.test" }), {
        tab: { id: 8 },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(deps.openSettings).toHaveBeenCalledWith(8, "custom-tools");
    expect(deps.openSettings).toHaveBeenCalledTimes(1);
  });

  it("opens Options at model setup from Page Chat", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);
    await expect(
      handle(request("extension.open", { view: "settings", focus: "model" }), {
        tab: { id: 8 },
      }),
    ).resolves.toMatchObject({ ok: true, value: { opened: true } });
    expect(deps.openSettings).toHaveBeenCalledWith(8, "model");
  });

  it("allows only extension pages to open site-scoped settings", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);
    const message = request("extension.open", {
      view: "settings",
      focus: "model",
      siteScope: true,
    });
    deps.isTrusted.mockReturnValueOnce(false);
    await expect(handle(message, { tab: { id: 8 } })).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    expect(deps.openSettings).not.toHaveBeenCalled();

    await expect(handle(message, {})).resolves.toMatchObject({ ok: true });
    expect(deps.openSettings).toHaveBeenCalledExactlyOnceWith(undefined, "model", undefined, true);
  });

  it("opens trajectory settings with a bounded conversation filter", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);

    await expect(
      handle(
        request("extension.open", {
          view: "settings",
          focus: "trajectory",
          conversationId: "conversation_example",
        }),
        { tab: { id: 5 } },
      ),
    ).resolves.toMatchObject({ ok: true, value: { opened: true } });
    expect(deps.openSettings).toHaveBeenCalledWith(5, "trajectory", "conversation_example");
    await expect(
      handle(
        request("extension.open", {
          view: "settings",
          conversationId: "conversation_example",
        }),
        { tab: { id: 5 } },
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
  });

  it("rejects privileged routes from an untrusted sender before dispatch", async () => {
    const deps = dependencies();
    deps.isTrusted.mockReturnValue(false);
    const handle = createBackgroundMessageHandler(deps);

    await expect(handle(request("settings.read"), { tab: { id: 4 } })).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    expect(deps.trustedRoutes.settings).not.toHaveBeenCalled();
  });

  it("routes public settings separately and supplies the real content sender", async () => {
    const deps = dependencies();
    const { publicSettings } = deps;
    deps.isTrusted.mockReturnValue(false);
    const handle = createBackgroundMessageHandler(deps);
    const contentSender = {
      id: "extension-id",
      url: "https://docs.example.test/",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 4 },
    };

    await expect(handle(request("settings.public.get"), contentSender)).resolves.toEqual({
      public: true,
    });
    expect(publicSettings).toHaveBeenCalledWith(
      expect.objectContaining({ method: "settings.public.get" }),
      contentSender,
    );
    expect(deps.trustedRoutes.settings).not.toHaveBeenCalled();
  });

  it("keeps page plugin, document, agent, and generic routing in explicit order", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);
    const sender = { tab: { id: 4 }, frameId: 0 };

    await handle(request("document.register"), sender);
    await handle(request("agent.list"), sender);
    await handle(request("unknown.route"), sender);

    expect(deps.pageSiteToolRoute).toHaveBeenCalledTimes(3);
    expect(deps.registerDocument).toHaveBeenCalledOnce();
    expect(deps.routeAgent).toHaveBeenCalledOnce();
    expect(deps.fallback).toHaveBeenCalledOnce();
  });

  it("routes trajectory exports and previews through Agent authorization", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);
    const sender = { tab: { id: 4 }, frameId: 0, documentId: "chrome-doc" };
    for (const method of [
      "trajectory.export-conversation",
      "trajectory.export-latest-request",
      "trajectory.preview-latest-request",
    ]) {
      const input = request(method, { runId: "run_fixture" });
      await handle(input, sender);
      expect(deps.routeAgent).toHaveBeenLastCalledWith(input, sender);
    }
    expect(deps.fallback).not.toHaveBeenCalled();
  });

  it("routes page console capture with the actual extension content sender", async () => {
    const deps = dependencies();
    const handle = createBackgroundMessageHandler(deps);
    const sender = {
      id: "extension-id",
      url: "https://example.test/",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 4 },
    };

    await expect(handle(request("console.capture"), sender)).resolves.toEqual({ accepted: 1 });
    await expect(
      handle(request("console.capture.ready", { documentId: "doc" }), sender),
    ).resolves.toEqual({ accepted: 1 });
    expect(deps.captureConsole).toHaveBeenCalledWith(
      expect.objectContaining({ method: "console.capture" }),
      sender,
    );
    expect(deps.captureConsole).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "console.capture.ready" }),
      sender,
    );
    await expect(
      handle(
        request("console.capture.snapshot", {
          documentId: "doc",
          snapshot: { sequence: 0, entries: [] },
        }),
        sender,
      ),
    ).resolves.toEqual({ accepted: 1 });
    expect(deps.captureConsole).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "console.capture.snapshot" }),
      sender,
    );
  });
});
