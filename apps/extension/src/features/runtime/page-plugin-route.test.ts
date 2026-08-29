import { createId, RuntimePluginSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { PageScopeRevocations } from "../extensions/page-scope-lease";
import { DocumentRegistry } from "../supervisor/document-registry";
import { createPagePluginRoute } from "./page-plugin-route";

describe("Page Plugin message route", () => {
  it("binds a page registration to the live document and current conversation", async () => {
    const documents = new DocumentRegistry();
    documents.register({
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.com/article",
      navigationEpoch: 1,
      registeredAt: 1,
    });
    const leases = new PageScopeRevocations();
    const conversationId = createId("conversation");
    const registerPage = vi.fn(async (input: unknown) =>
      RuntimePluginSchema.parse({
        ...(input as Record<string, unknown>),
        taskIds: [],
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const route = createPagePluginRoute({
      documents,
      loadAccess: async () => ({
        enhancedControl: true,
        runJs: true,
        pageRuntimePlugins: true,
      }),
      findLatestForTab: async () => ({ conversationId }),
      plugins: {
        capturePageOwnerLease: (owner) => leases.capture(owner),
        registerPage,
        list: async () => [],
        unregister: async () => false,
      },
    });

    const response = await route(
      {
        version: 1,
        id: createId("request"),
        method: "page.runtime.plugin.register",
        params: {
          documentId: "document-1",
          plugin: {
            id: "page-review",
            name: "Page Review",
            capabilities: {
              subscriptions: ["document.ready"],
              emits: [],
              schedules: false,
            },
            subscriptions: [{ event: "document.ready", instruction: "检查页面" }],
          },
        },
      },
      { tabId: 7, frameId: 0 },
    );

    expect(response).toMatchObject({ ok: true });
    expect(registerPage).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptions: [expect.objectContaining({ conversationId })],
        owner: expect.objectContaining({
          kind: "page",
          origin: "https://example.com",
          tabId: 7,
          frameId: 0,
          documentId: "document-1",
        }),
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("ignores unrelated RPC messages", () => {
    const route = createPagePluginRoute({
      documents: new DocumentRegistry(),
      loadAccess: async () => ({
        enhancedControl: false,
        runJs: false,
        pageRuntimePlugins: false,
      }),
      findLatestForTab: async () => undefined,
      plugins: {
        capturePageOwnerLease: vi.fn(),
        registerPage: vi.fn(),
        list: async () => [],
        unregister: async () => false,
      },
    });

    expect(
      route({ version: 1, id: createId("request"), method: "system.status", params: {} }, {}),
    ).toBeUndefined();
  });
});
