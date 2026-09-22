import { createId, RequestIdSchema, RpcResponseSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import type { DocumentIdentity } from "./document-identity";
import {
  createContentLifecycleMessageHandler,
  createContentMessageHandler,
  createContentPermissionMessageHandler,
  installDocumentRegistrationLifecycle,
} from "./runtime";

describe("content runtime messaging", () => {
  it("keeps the same document alive through BFCache and registers it again on restore", async () => {
    const currentWindow = new EventTarget();
    const register = vi.fn(async () => undefined);
    const lifecycle = installDocumentRegistrationLifecycle(currentWindow, register);
    await Promise.resolve();
    expect(register).toHaveBeenCalledTimes(1);

    const pagehide = new Event("pagehide");
    Object.defineProperty(pagehide, "persisted", { value: true });
    currentWindow.dispatchEvent(pagehide);
    expect(register).toHaveBeenCalledTimes(1);

    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    currentWindow.dispatchEvent(pageshow);
    await Promise.resolve();

    expect(register).toHaveBeenCalledTimes(2);
    lifecycle.dispose();
    currentWindow.dispatchEvent(pageshow);
    await Promise.resolve();
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("returns the live document identity so a restarted worker can rebuild its registry", async () => {
    const identity: DocumentIdentity = {
      documentId: "content-document",
      url: "https://example.test/page",
      top: true,
      navigationEpoch: 1,
    };
    const dispatchPageRequest = vi.fn();
    const request = {
      version: 1 as const,
      id: RequestIdSchema.parse(createId("request")),
      method: "document.identity",
      params: {},
    };

    const response = RpcResponseSchema.parse(
      await createContentMessageHandler(identity, dispatchPageRequest)(request),
    );

    expect(response).toEqual({ version: 1, id: request.id, ok: true, value: identity });
    expect(dispatchPageRequest).not.toHaveBeenCalled();
  });

  it.each(["page.execute", "page.tools.list", "page.tools.execute"])(
    "routes %s through the page RPC router",
    async (method) => {
      const identity: DocumentIdentity = {
        documentId: "content-document",
        url: "https://example.test/page",
        top: true,
        navigationEpoch: 1,
      };
      const response = {
        version: 1 as const,
        id: RequestIdSchema.parse(createId("request")),
        ok: true as const,
        value: [],
      };
      const dispatchPageRequest = vi.fn(async () => response);
      const request = {
        version: 1 as const,
        id: response.id,
        method,
        params: {},
      };

      await expect(
        createContentMessageHandler(identity, dispatchPageRequest)(request),
      ).resolves.toEqual(response);
      expect(dispatchPageRequest).toHaveBeenCalledWith(request);
    },
  );

  it("forwards enhanced-control permission revocation to the page runtime", () => {
    const revoke = vi.fn();
    const handler = createContentPermissionMessageHandler(revoke);
    handler({ type: "web-assist.permission.revoked", permission: "enhancedControl" });
    expect(revoke).toHaveBeenCalledWith("enhancedControl");
    handler({ type: "web-assist.settings.changed" });
    expect(revoke).toHaveBeenCalledOnce();
  });

  it("accepts only SPA lifecycle messages for the live document", () => {
    const dispatch = vi.fn();
    const handler = createContentLifecycleMessageHandler(
      {
        documentId: "content-document",
        url: "https://example.test/page",
        top: true,
        navigationEpoch: 1,
      },
      dispatch,
    );
    handler({
      type: "web-assist.lifecycle.spa-navigation",
      documentId: "stale-document",
      url: "https://example.test/old",
    });
    expect(dispatch).not.toHaveBeenCalled();
    handler({
      type: "web-assist.lifecycle.spa-navigation",
      documentId: "content-document",
      url: "https://example.test/new",
      navigationId: 4,
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "spa_navigation",
      documentId: "content-document",
      url: "https://example.test/new",
      navigationId: 4,
    });
  });
});
