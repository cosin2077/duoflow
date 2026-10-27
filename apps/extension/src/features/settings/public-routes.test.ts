import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { PublicSettingsPatchSchema, PublicSettingsSnapshotSchema } from "./public";
import { createPublicSettingsMessageRoute } from "./public-routes";

const snapshot = PublicSettingsSnapshotSchema.parse({
  status: {
    providerConfigured: false,
    enhancedControlEnabled: false,
    companionEnabled: false,
    driveConfigured: false,
  },
  agent: { historyDisplayMode: "context", settingsDensity: "medium", desktopNotifications: true },
  capabilities: { showUsageStats: false },
  shortcuts: {
    panel: "a",
    translate: "alt+t",
    highlight: "alt+y",
    note: "alt+n",
    screenshot: "alt+s",
    screenshotMode: "page",
    highlightEngine: "mark",
    highlightColor: "yellow",
    noteColor: "blue",
  },
  pageLayout: {},
});

function request(method: string, params: unknown = {}) {
  return { version: 1 as const, id: createId("request"), method, params };
}

function sender(overrides: Record<string, unknown> = {}) {
  return {
    id: "extension-id",
    url: "https://docs.example.test/reader",
    documentId: "chrome-document-1",
    frameId: 0,
    tab: { id: 7 },
    ...overrides,
  };
}

function route() {
  const store = {
    getPublicSnapshot: vi.fn(async () => snapshot),
    savePublicSettings: vi.fn(async (patch: unknown) => {
      PublicSettingsPatchSchema.parse(patch);
      return snapshot;
    }),
  };
  const messageRoute = createPublicSettingsMessageRoute({
    extensionId: "extension-id",
    store,
    getDocument: () => ({
      tabId: 7,
      frameId: 0,
      documentId: "web-assist-document-1",
      chromeDocumentId: "chrome-document-1",
      url: "https://docs.example.test/reader",
    }),
  });
  return { messageRoute, store };
}

describe("public settings RPC", () => {
  it("returns the public projection for the bound content document", async () => {
    const { messageRoute, store } = route();

    await expect(messageRoute(request("settings.public.get"), sender())).resolves.toMatchObject({
      ok: true,
      value: snapshot,
    });
    expect(store.getPublicSnapshot).toHaveBeenCalledOnce();
  });

  it("rejects a sender from another origin or document before storage access", async () => {
    const { messageRoute, store } = route();

    await expect(
      messageRoute(request("settings.public.get"), sender({ url: "https://evil.example/" })),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    await expect(
      messageRoute(request("settings.public.get"), sender({ documentId: "chrome-document-2" })),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(store.getPublicSnapshot).not.toHaveBeenCalled();
  });

  it("accepts the side panel, which has no content document", async () => {
    const { messageRoute, store } = route();

    await expect(
      messageRoute(
        request("settings.public.patch", { patch: { agent: { extensionEnabled: false } } }),
        sender({
          url: "chrome-extension://extension-id/sidepanel.html",
          tab: undefined,
          documentId: undefined,
          frameId: undefined,
        }),
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(store.savePublicSettings).toHaveBeenCalledWith(
      expect.objectContaining({ agent: expect.objectContaining({ extensionEnabled: false }) }),
    );
  });

  it("rejects another extension page before storage access", async () => {
    const { messageRoute, store } = route();

    await expect(
      messageRoute(
        request("settings.public.get"),
        sender({
          url: "chrome-extension://someone-else/sidepanel.html",
          tab: undefined,
          documentId: undefined,
          frameId: undefined,
        }),
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(store.getPublicSnapshot).not.toHaveBeenCalled();
  });

  it("validates a public patch and never dispatches privileged fields", async () => {
    const { messageRoute, store } = route();

    await expect(
      messageRoute(
        request("settings.public.patch", {
          patch: { permissions: { enhancedControl: { enabled: true } } },
        }),
        sender(),
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(store.savePublicSettings).not.toHaveBeenCalled();
  });
});
