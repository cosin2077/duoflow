import { parsePromptEnvelopeXml } from "@duoflow/agent-core";
import { CustomToolSchema, domainError, SettingsSnapshotSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import { DynamicExtensionGateway } from "../extensions/gateway";
import { RuntimeCustomizationService } from "./runtime-customization-service";

describe("RuntimeCustomizationService", () => {
  it("assembles persisted customization and reserves its tool names for external providers", async () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        enhancedControl: { enabled: true, acknowledgedAt: 1 },
        companion: { enabled: true, acknowledgedAt: 1 },
      },
      extensions: {
        systemPrompt: "先列证据。",
        globalMemory: "使用中文。",
        globalToolsRaw: JSON.stringify([
          {
            name: "collect_titles",
            description: "收集标题",
            parameters: { type: "object", properties: {}, additionalProperties: false },
            implementation: "async () => document.title",
          },
        ]),
      },
    });
    const setCompanionHostName = vi.fn();
    const loadCompanionTools = vi.fn(async () => []);
    const loadServerTools = vi.fn(async () => []);
    const service = new RuntimeCustomizationService({
      allBuiltInToolDefinitions: [],
      pageExtensions: new DynamicExtensionGateway(),
      loadSettings: async () => settings,
      loadMemories: async () => [],
      loadPageSiteTools: async () => [],
      setCompanionHostName,
      hasNativeMessagingPermission: async () => true,
      loadCompanionTools,
      loadServerTools,
      listPageTools: async () => [],
      executePageTool: async () => ({ observation: "" }),
    });

    const customization = await service.load("https://example.com/article");

    expect(customization.systemPrompt).toContain("先列证据。");
    expect(customization.systemPrompt).not.toContain("<MEMORY>");
    const contextMessages = Reflect.get(customization, "contextMessages");
    const parsedContext = parsePromptEnvelopeXml(String(contextMessages?.[0]));
    expect(parsedContext).toMatchObject({
      tag: "duoflow_context",
      kind: "context",
      attrs: { source: "memory", trust: "persistent" },
    });
    expect(JSON.parse(parsedContext?.payload ?? "")).toMatchObject({
      global: { overview: ["使用中文。"] },
    });
    expect(customization.tools.map(({ definition }) => definition.name)).toEqual([
      "collect_titles",
    ]);
    expect(setCompanionHostName).toHaveBeenCalledWith(settings.services.companion.hostName);
    expect(loadCompanionTools).toHaveBeenCalledWith(new Set(["collect_titles"]));
    expect(loadServerTools).toHaveBeenCalledWith(
      settings.services.server,
      new Set(["collect_titles"]),
    );
  });

  it("estimates page tool definitions without revoking an executable registration", async () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        enhancedControl: { enabled: true, acknowledgedAt: 1 },
        pageExtensions: { enabled: true, acknowledgedAt: 1 },
      },
    });
    const gateway = new DynamicExtensionGateway();
    const register = vi.spyOn(gateway, "register");
    const service = new RuntimeCustomizationService({
      allBuiltInToolDefinitions: [],
      pageExtensions: gateway,
      loadSettings: async () => settings,
      loadMemories: async () => [],
      loadPageSiteTools: async () => [],
      setCompanionHostName: vi.fn(),
      hasNativeMessagingPermission: async () => false,
      loadCompanionTools: async () => [],
      loadServerTools: async () => [],
      listPageTools: async () => [
        {
          name: "page_fixture",
          description: "Fixture",
          parameters: { type: "object", properties: {} },
          manifest: {
            dom: "read",
            storage: "none",
            connectOrigins: [],
            surfaces: ["agent"],
            timeoutMs: 10000,
          },
        },
      ],
      executePageTool: async () => ({ observation: "registration retained" }),
    });
    const target = {
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/article",
    };
    const loaded = await service.load(target.url, target);
    const estimate = await service.load(target.url, target, { estimateOnly: true });
    expect(register).toHaveBeenCalledTimes(1);
    expect(estimate.pageTools.map(({ definition }) => definition)).toEqual(
      loaded.pageTools.map(({ definition }) => definition),
    );
    const executable = loaded.pageTools[0];
    if (!executable) throw new Error("missing tool");
    expect(
      await executable.execute({ arguments: {} } as never, { site: target.url, target }),
    ).toEqual({ observation: "registration retained" });
    await expect(
      estimate.pageTools[0]?.execute({ arguments: {} } as never, { site: target.url, target }),
    ).rejects.toThrow("仅估算");
  });

  it("loads approved site tools only for the active origin, document and enabled permission", async () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        enhancedControl: { enabled: true, acknowledgedAt: 1 },
        pageExtensions: { enabled: true, acknowledgedAt: 1 },
      },
    });
    let currentSettings = settings;
    const registeredTool = CustomToolSchema.parse({
      name: "approved_site_data",
      description: "读取本站获批数据",
      parameters: { type: "object", properties: {} },
      implementation: "async () => 'approved'",
      runtime: "privileged",
    });
    const loadPageSiteTools = vi.fn(async (origin: string, target: { documentId: string }) =>
      origin === "https://example.test" && target.documentId === "document-1"
        ? [{ tool: registeredTool, registrationContext: { marker: "approved-site" } }]
        : [],
    );
    const service = new RuntimeCustomizationService({
      allBuiltInToolDefinitions: [],
      pageExtensions: new DynamicExtensionGateway(),
      loadSettings: async () => currentSettings,
      loadMemories: async () => [],
      loadPageSiteTools,
      setCompanionHostName: vi.fn(),
      hasNativeMessagingPermission: async () => false,
      loadCompanionTools: async () => [],
      loadServerTools: async () => [],
      listPageTools: async () => [],
      executePageTool: async () => ({ observation: "" }),
    });
    const target = {
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/article",
    };

    const active = await service.load(target.url, target);
    const otherDocument = await service.load(target.url, {
      ...target,
      documentId: "document-2",
    });
    currentSettings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        enhancedControl: { enabled: true, acknowledgedAt: 1 },
        pageExtensions: { enabled: false },
      },
    });
    const revoked = await service.load(target.url, target);

    expect(loadPageSiteTools).toHaveBeenNthCalledWith(1, "https://example.test", {
      documentId: "document-1",
    });
    expect(loadPageSiteTools).toHaveBeenNthCalledWith(2, "https://example.test", {
      documentId: "document-2",
    });
    expect(loadPageSiteTools).toHaveBeenNthCalledWith(3, "https://example.test", {
      documentId: "document-1",
    });
    expect(active.tools.map(({ definition }) => definition.name)).toContain("approved_site_data");
    expect(
      active.tools.find(({ definition }) => definition.name === "approved_site_data"),
    ).toMatchObject({ registrationContext: { marker: "approved-site" } });
    expect(otherDocument.tools.map(({ definition }) => definition.name)).not.toContain(
      "approved_site_data",
    );
    expect(revoked.tools.map(({ definition }) => definition.name)).not.toContain(
      "approved_site_data",
    );
  });

  it("ignores stale or unreachable page tool listings during estimateOnly preview/export loads", async () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        enhancedControl: { enabled: true, acknowledgedAt: 1 },
        pageExtensions: { enabled: true, acknowledgedAt: 1 },
      },
    });
    const listPageTools = vi.fn(async () => {
      throw domainError("STALE_TARGET", "The target document has been replaced");
    });
    const service = new RuntimeCustomizationService({
      allBuiltInToolDefinitions: [],
      pageExtensions: new DynamicExtensionGateway(),
      loadSettings: async () => settings,
      loadMemories: async () => [],
      loadPageSiteTools: async () => [],
      setCompanionHostName: vi.fn(),
      hasNativeMessagingPermission: async () => false,
      loadCompanionTools: async () => [],
      loadServerTools: async () => [],
      listPageTools,
      executePageTool: async () => ({ observation: "" }),
    });
    const target = {
      tabId: 9,
      frameId: 0,
      documentId: "stale-doc-1",
      url: "https://github.com/cosin2077/opendive",
    };

    const estimate = await service.load(target.url, target, { estimateOnly: true });
    expect(listPageTools).toHaveBeenCalledTimes(1);
    expect(estimate.pageTools).toEqual([]);
    const live = await service.load(target.url, target);
    expect(listPageTools).toHaveBeenCalledTimes(2);
    expect(live.pageTools).toEqual([]);
  });
});
