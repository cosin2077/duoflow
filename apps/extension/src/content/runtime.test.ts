import { createId, RequestIdSchema, RpcResponseSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import type { DocumentIdentity } from "./document-identity";
import { createContentMessageHandler } from "./runtime";

describe("content runtime messaging", () => {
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
});
