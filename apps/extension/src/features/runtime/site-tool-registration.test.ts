import { describe, expect, it } from "vitest";

import {
  normalizeSiteToolRegistration,
  pageRegistrationCustomTools,
  SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY,
  SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY,
  SiteToolRegistrationStore,
  siteToolCapabilityDigests,
  siteToolManifestText,
  stableSiteToolHash,
} from "./site-tool-registration";

function createStorage() {
  const values = new Map<string, unknown>();
  const area = {
    async get(key: string) {
      return values.has(key) ? { [key]: values.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    async remove(key: string) {
      values.delete(key);
    },
  };
  return { area, values };
}

function input(
  options: {
    context?: Record<string, unknown>;
    name?: string;
    implementation?: string;
    runtime?: "page" | "privileged";
  } = {},
) {
  return {
    persist: true,
    context: options.context ?? { site: "example" },
    tools: [
      {
        name: options.name ?? "site_lookup",
        description: "读取站点数据",
        parameters: { type: "object", properties: {} },
        implementation: options.implementation ?? "async () => 'ok'",
        implementationKind: "string" as const,
        runtime: options.runtime ?? "page",
        connectOrigins: ["https://api.example.test"],
        manifest: {
          dom: "read" as const,
          connectOrigins: ["https://api.example.test"],
          storage: "none" as const,
          surfaces: ["agent" as const],
          timeoutMs: 10_000,
        },
      },
    ],
  };
}

function approvalRecord(
  options: {
    context?: Record<string, unknown>;
    name?: string;
    implementation?: string;
    approvedAt?: number;
  } = {},
) {
  const manifest = normalizeSiteToolRegistration("https://example.test", {
    ...input({
      ...(options.context === undefined ? {} : { context: options.context }),
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.implementation === undefined ? {} : { implementation: options.implementation }),
    }),
  });
  return {
    capabilityHash: stableSiteToolHash(manifest),
    manifestText: siteToolManifestText(manifest),
    origin: manifest.origin,
    approvedAt: options.approvedAt ?? 1,
    replacedNames: manifest.tools.map(({ name }) => name),
    persistedTools: pageRegistrationCustomTools(manifest),
  };
}

describe("site tool registration store", () => {
  it("normalizes full capability manifests and hashes their code and permissions", async () => {
    const baseTool = input().tools[0];
    if (!baseTool) throw new Error("expected registration fixture tool");
    const first = normalizeSiteToolRegistration("https://example.test", {
      ...input(),
      tools: [
        {
          ...baseTool,
          connectOrigins: ["https://api.example.test", "https://docs.example.test"],
          manifest: {
            ...baseTool.manifest,
            connectOrigins: ["https://api.example.test", "https://docs.example.test"],
          },
        },
      ],
    });
    const sameWithReorderedOrigins = normalizeSiteToolRegistration("https://example.test", {
      ...input(),
      tools: [
        {
          ...baseTool,
          connectOrigins: ["https://docs.example.test", "https://api.example.test"],
          manifest: {
            ...baseTool.manifest,
            connectOrigins: ["https://docs.example.test", "https://api.example.test"],
          },
        },
      ],
    });
    const changedCode = normalizeSiteToolRegistration(
      "https://example.test",
      input({ implementation: "async () => 'changed'" }),
    );

    expect(siteToolManifestText(first)).toBe(siteToolManifestText(sameWithReorderedOrigins));
    expect(stableSiteToolHash(first)).not.toBe(stableSiteToolHash(changedCode));
    expect(await siteToolCapabilityDigests(first)).not.toEqual(
      await siteToolCapabilityDigests(changedCode),
    );
    expect(() => normalizeSiteToolRegistration("https://example.test/path", input())).toThrow(
      "精确的 HTTP(S) Origin",
    );
    expect(() =>
      normalizeSiteToolRegistration("https://example.test", {
        ...input(),
        tools: [
          {
            ...input().tools[0],
            connectOrigins: ["https://unreviewed.example.test"],
          },
        ],
      }),
    ).toThrow("connectOrigins 与 capability manifest 不一致");
  });

  it("serializes concurrent approvals and invalidates superseded persistent tool code", async () => {
    const local = createStorage();
    const session = createStorage();
    const store = new SiteToolRegistrationStore(local.area, session.area);
    const revision = store.getAuthorizationRevision();
    await Promise.all([
      store.approve(approvalRecord({ implementation: "async () => 'old'" }), revision),
      store.approve(approvalRecord({ implementation: "async () => 'new'" }), revision),
    ]);

    expect(await store.listPersistent("https://example.test")).toMatchObject([
      { name: "site_lookup", implementation: "async () => 'new'" },
    ]);
    expect(local.values.get(SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY)).toHaveLength(1);
  });

  it("removes prior approval when a replacement becomes a page-only registration", async () => {
    const local = createStorage();
    const session = createStorage();
    const store = new SiteToolRegistrationStore(local.area, session.area);
    const revision = store.getAuthorizationRevision();
    await store.approve(approvalRecord({ implementation: "async () => 'old'" }), revision);
    await store.approve(
      {
        capabilityHash: "replacement",
        manifestText: "replacement-page-function",
        origin: "https://example.test",
        approvedAt: 2,
        replacedNames: ["site_lookup"],
        persistedTools: [],
      },
      revision,
    );

    expect(await store.listPersistent("https://example.test")).toEqual([]);
    expect(local.values.get(SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY)).toHaveLength(1);
  });

  it("rejects an approval racing with permission revocation and clears session registrations", async () => {
    const local = createStorage();
    const session = createStorage();
    const store = new SiteToolRegistrationStore(local.area, session.area);
    const revision = store.getAuthorizationRevision();
    const pendingApproval = store.approve(
      approvalRecord({ implementation: "async () => 'late'" }),
      revision,
    );
    const pendingSession = store.saveSessionTools(
      {
        documentId: "document-1",
        origin: "https://example.test",
        tabId: 7,
        frameId: 0,
        tools: pageRegistrationCustomTools(
          normalizeSiteToolRegistration("https://example.test", input({ runtime: "privileged" })),
        ),
        updatedAt: 1,
      },
      { expectedRevision: revision },
    );
    const clearing = store.clearAll();

    await expect(pendingApproval).rejects.toThrow("权限撤销");
    await expect(pendingSession).rejects.toThrow("权限撤销");
    await clearing;
    expect(local.values.has(SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY)).toBe(false);
    expect(session.values.has(SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY)).toBe(false);
  });

  it("replaces and clears session tools by document identity without affecting other tabs", async () => {
    const local = createStorage();
    const session = createStorage();
    const store = new SiteToolRegistrationStore(local.area, session.area);
    const first = pageRegistrationCustomTools(
      normalizeSiteToolRegistration("https://example.test", input({ runtime: "privileged" })),
    );
    const replacement = pageRegistrationCustomTools(
      normalizeSiteToolRegistration(
        "https://example.test",
        input({ runtime: "privileged", implementation: "async () => 'replacement'" }),
      ),
    );
    const additionalTool = pageRegistrationCustomTools(
      normalizeSiteToolRegistration("https://example.test", {
        ...input(),
        tools: [{ ...input().tools[0], name: "site_lookup_two", runtime: "privileged" }],
      }),
    );
    await store.saveSessionTools({
      documentId: "document-1",
      origin: "https://example.test",
      tabId: 7,
      frameId: 0,
      toolContexts: { site_lookup: { marker: "session-site" } },
      tools: first,
      updatedAt: 1,
    });
    await store.saveSessionTools({
      documentId: "document-1",
      origin: "https://example.test",
      tabId: 7,
      frameId: 0,
      toolContexts: { site_lookup_two: { marker: "additional-site" } },
      tools: additionalTool,
      updatedAt: 2,
    });
    await store.saveSessionTools({
      documentId: "document-2",
      origin: "https://example.test",
      tabId: 8,
      frameId: 0,
      tools: first,
      updatedAt: 1,
    });
    await store.saveSessionTools(
      {
        documentId: "document-1",
        origin: "https://example.test",
        tabId: 7,
        frameId: 0,
        toolContexts: { site_lookup: { marker: "replacement-site" } },
        tools: replacement,
        updatedAt: 2,
      },
      { replaceNames: ["site_lookup"] },
    );

    expect(await store.listSessionTools("https://example.test", "document-1")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ implementation: "async () => 'replacement'" }),
        expect.objectContaining({ name: "site_lookup_two" }),
      ]),
    );
    expect(await store.listSessionTools("https://example.test", "document-2")).toMatchObject([
      { implementation: "async () => 'ok'" },
    ]);
    expect(await store.listSessionToolsWithContext("https://example.test", "document-1")).toEqual(
      expect.arrayContaining([
        {
          tool: expect.objectContaining({ name: "site_lookup" }),
          registrationContext: { marker: "replacement-site" },
        },
        {
          tool: expect.objectContaining({ name: "site_lookup_two" }),
          registrationContext: { marker: "additional-site" },
        },
      ]),
    );
    await store.clearDocument("document-1");
    expect(await store.listSessionTools("https://example.test", "document-1")).toEqual([]);
    expect(await store.listSessionTools("https://example.test", "document-2")).toHaveLength(1);
  });

  it("restores the approved registration context with persistent string tools", async () => {
    const local = createStorage();
    const session = createStorage();
    const store = new SiteToolRegistrationStore(local.area, session.area);
    const revision = store.getAuthorizationRevision();
    await store.approve(approvalRecord({ context: { marker: "approved-context" } }), revision);

    await expect(store.listPersistentWithContext("https://example.test")).resolves.toEqual([
      {
        tool: expect.objectContaining({ name: "site_lookup", implementation: "async () => 'ok'" }),
        registrationContext: { marker: "approved-context" },
      },
    ]);
  });
});
