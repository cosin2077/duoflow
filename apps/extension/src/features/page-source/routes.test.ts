import { createId, domainError } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { RpcRouter } from "../../platform/messaging/router";
import { registerPageSourceRoutes } from "./routes";
import type { PageSourceWorkspaceApi } from "./source";

function request(method: string, params: unknown) {
  return { version: 1 as const, id: createId("request"), method, params };
}

describe("page source routes", () => {
  it("resolves the current document and exposes capture, search, read and overlay commands", async () => {
    const resource = {
      id: "source-1",
      tabId: 5,
      documentId: "document-1",
      kind: "dom" as const,
      source: "dom" as const,
      url: "https://example.test/",
      mimeType: "text/html",
      size: 15,
      sha256: "a".repeat(64),
      capturedAt: 1,
      availability: "available" as const,
      redacted: false,
      truncated: false,
    };
    const overlay = {
      id: "overlay-1",
      tabId: 5,
      documentId: "document-1",
      origin: "https://example.test",
      urlPattern: "https://example.test/*",
      kind: "css" as const,
      code: "body { color: red; }",
      persistent: false,
      enabled: true,
      applications: [{ tabId: 5, documentId: "document-1" }],
      createdAt: 1,
      updatedAt: 1,
    };
    const workspace = {
      capture: vi.fn(async () => [resource]),
      list: vi.fn(async () => []),
      search: vi.fn(async () => [
        {
          resourceId: "source-1",
          kind: "dom" as const,
          url: "https://example.test/",
          line: 1,
          snippet: "fixture",
        },
      ]),
      read: vi.fn(async () => ({
        resource,
        startLine: 1,
        endLine: 1,
        text: "fixture",
        hasMore: false,
      })),
      applyOverlay: vi.fn(async () => overlay),
      removeOverlay: vi.fn(async () => true),
      listOverlays: vi.fn(async () => []),
      setOverlayEnabled: vi.fn(async () => ({ ...overlay, enabled: false })),
    } satisfies Pick<
      PageSourceWorkspaceApi,
      | "capture"
      | "list"
      | "search"
      | "read"
      | "applyOverlay"
      | "removeOverlay"
      | "listOverlays"
      | "setOverlayEnabled"
    >;
    const router = registerPageSourceRoutes(new RpcRouter(), workspace, async () => ({
      documentId: "document-1",
      url: "https://example.test/",
    }));

    const captured = await router.dispatch(request("page.source.capture", { tabId: 5 }));
    const applied = await router.dispatch(
      request("page.source.overlay.apply", {
        tabId: 5,
        kind: "css",
        code: "body { color: red; }",
        persistent: false,
      }),
    );

    expect(captured.ok).toBe(true);
    expect(workspace.capture).toHaveBeenCalledWith({ tabId: 5, documentId: "document-1" });
    expect(applied.ok).toBe(true);
    expect(workspace.applyOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 5, documentId: "document-1", url: "https://example.test/" }),
    );
  });

  it("returns an explicit stale target error when no document is bound", async () => {
    const workspace: Pick<
      PageSourceWorkspaceApi,
      | "capture"
      | "list"
      | "search"
      | "read"
      | "applyOverlay"
      | "removeOverlay"
      | "listOverlays"
      | "setOverlayEnabled"
    > = {
      capture: vi.fn<PageSourceWorkspaceApi["capture"]>(),
      list: vi.fn<PageSourceWorkspaceApi["list"]>(),
      search: vi.fn<PageSourceWorkspaceApi["search"]>(),
      read: vi.fn<PageSourceWorkspaceApi["read"]>(),
      applyOverlay: vi.fn<PageSourceWorkspaceApi["applyOverlay"]>(),
      removeOverlay: vi.fn<PageSourceWorkspaceApi["removeOverlay"]>(),
      listOverlays: vi.fn<PageSourceWorkspaceApi["listOverlays"]>(),
      setOverlayEnabled: vi.fn<PageSourceWorkspaceApi["setOverlayEnabled"]>(),
    };
    const router = registerPageSourceRoutes(new RpcRouter(), workspace, async () => undefined);

    await expect(
      router.dispatch(request("page.source.capture", { tabId: 7 })),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "STALE_TARGET" },
    });
  });

  it("rejects trusted UI routes when the page source permission is revoked", async () => {
    const capture = vi.fn<PageSourceWorkspaceApi["capture"]>();
    const workspace = {
      capture,
      list: vi.fn<PageSourceWorkspaceApi["list"]>(),
      search: vi.fn<PageSourceWorkspaceApi["search"]>(),
      read: vi.fn<PageSourceWorkspaceApi["read"]>(),
      applyOverlay: vi.fn<PageSourceWorkspaceApi["applyOverlay"]>(),
      removeOverlay: vi.fn<PageSourceWorkspaceApi["removeOverlay"]>(),
      listOverlays: vi.fn<PageSourceWorkspaceApi["listOverlays"]>(),
      setOverlayEnabled: vi.fn<PageSourceWorkspaceApi["setOverlayEnabled"]>(),
    };
    const router = registerPageSourceRoutes(
      new RpcRouter(),
      workspace,
      async () => ({ documentId: "document-1", url: "https://example.test/" }),
      async () => {
        throw domainError("PERMISSION_DENIED", "Page Source permission is disabled");
      },
    );

    await expect(
      router.dispatch(request("page.source.capture", { tabId: 7 })),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(capture).not.toHaveBeenCalled();
  });
});
