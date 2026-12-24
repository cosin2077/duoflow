import {
  ConversationSchema,
  createId,
  MemoryEntrySchema,
  ProviderProfileSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import { SHARED_STORE_DATABASE_KEY } from "../agent/shared-store";
import { createConfigExport, importConfigSnapshot } from "./config-portable";

const databases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("config-portable (two-layer config export/import)", () => {
  it("strips API keys and server secrets on export and merges without touching conversations or local keys", async () => {
    const sourceDb = new DuoFlowDatabase(`config-src-${crypto.randomUUID()}`);
    const targetDb = new DuoFlowDatabase(`config-dst-${crypto.randomUUID()}`);
    databases.push(sourceDb, targetDb);

    const sourceSettings = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "p1",
        profiles: [
          ProviderProfileSchema.parse({
            id: "p1",
            name: "Primary",
            kind: "openai-compatible",
            baseUrl: "https://api.example.test/v1",
            model: "gpt-4o-mini",
            apiKey: "sk-super-secret-source",
          }),
          ProviderProfileSchema.parse({
            id: "p2",
            name: "Secondary",
            kind: "openai-compatible",
            baseUrl: "https://api2.example.test/v1",
            model: "dsv4",
            apiKey: "sk-super-secret-two",
          }),
        ],
      },
      services: {
        search: { provider: "tavily", apiKey: "tvly-secret", endpoint: "" },
        server: { url: "https://srv.example.test", authMode: "token", token: "srv-secret" },
      },
      extensions: {
        systemPrompt: "回答简明扼要",
        sitePrompts: { "x.com": "关注运营指标" },
      },
    });
    const mem = MemoryEntrySchema.parse({
      id: createId("memory"),
      scope: "global",
      title: "写作偏好",
      content: "使用中文要点",
      provenance: "user",
      createdAt: 10,
      updatedAt: 10,
    });
    const skillGuideKey = "skill-guide:global::demo_skill";
    await sourceDb.memories.put(mem);
    await sourceDb.globalState.put({
      key: skillGuideKey,
      value: {
        schemaVersion: 1,
        name: "demo_skill",
        description: "Demo",
        scope: "global",
        status: "published",
        version: 1,
        enabled: true,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        preconditions: [],
        successCriteria: [],
        steps: [{ action: "verify", instruction: "检查页面" }],
        sourceKind: "manual",
        validation: { status: "valid", level: "structure_only", errors: [], warnings: [] },
        createdAt: 10,
        updatedAt: 10,
      },
      updatedAt: 10,
    });

    const exported = await createConfigExport(sourceDb, sourceSettings, 1_000);
    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain("sk-super-secret");
    expect(serialized).not.toContain("tvly-secret");
    expect(serialized).not.toContain("srv-secret");

    // Target has an existing conversation and an existing local API key for p1
    const existingConv = ConversationSchema.parse({
      id: createId("conversation"),
      title: "本地重要会话",
      messageIds: [],
      createdAt: 5,
      updatedAt: 5,
      revision: 1,
    });
    await targetDb.conversations.put(existingConv);
    const storeData = new Map<string, unknown>();
    const targetSettingsStore = new SettingsStore({
      async get(key: string) {
        return { [key]: storeData.get(key) };
      },
      async set(items) {
        for (const [k, v] of Object.entries(items)) storeData.set(k, v);
      },
      async remove(key: string) {
        storeData.delete(key);
      },
      async setAccessLevel() {},
    });
    await targetSettingsStore.saveProviderProfile(
      ProviderProfileSchema.parse({
        id: "p1",
        name: "Local Primary",
        kind: "openai-compatible",
        baseUrl: "https://api.example.test/v1",
        model: "gpt-4o-mini",
        apiKey: "sk-local-preserved-key",
      }),
    );

    const summary = await importConfigSnapshot(targetDb, targetSettingsStore, serialized, "merge");
    expect(summary).toEqual({ mode: "merge", profiles: 2, memories: 1, skills: 1 });

    // Existing conversation is completely untouched
    expect(await targetDb.conversations.get(existingConv.id)).toMatchObject({
      title: "本地重要会话",
    });
    // Existing local API key for p1 is preserved
    const updatedSettings = await targetSettingsStore.getSnapshot();
    expect(updatedSettings.providers.profiles.find((p) => p.id === "p1")?.apiKey).toBe(
      "sk-local-preserved-key",
    );
    expect(updatedSettings.providers.profiles.find((p) => p.id === "p2")?.model).toBe("dsv4");
    expect(updatedSettings.extensions.sitePrompts["x.com"]).toBe("关注运营指标");
    expect(await targetDb.memories.get(mem.id)).toMatchObject({ title: "写作偏好" });
    expect(await targetDb.globalState.get(skillGuideKey)).toMatchObject({
      key: skillGuideKey,
      value: expect.objectContaining({ name: "demo_skill" }),
    });
  });

  it("strips search.apiKeys from portable export and drops local secrets on origin change", async () => {
    const sourceDb = new DuoFlowDatabase(`config-sec-src-${crypto.randomUUID()}`);
    const targetDb = new DuoFlowDatabase(`config-sec-dst-${crypto.randomUUID()}`);
    databases.push(sourceDb, targetDb);

    const exportedSettings = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "p1",
        profiles: [
          ProviderProfileSchema.parse({
            id: "p1",
            name: "Changed Endpoint",
            kind: "openai-compatible",
            baseUrl: "https://other-origin.example/v1",
            model: "gpt-4o",
            apiKey: "sk-exported-should-strip",
          }),
        ],
      },
      services: {
        search: {
          provider: "tavily",
          apiKey: "tvly-active-secret",
          apiKeys: {
            tavily: "tvly-active-secret",
            brave: "brave-previous-secret",
          },
        },
      },
    });

    const exported = await createConfigExport(sourceDb, exportedSettings, 2_000);
    const serialized = JSON.stringify(exported, null, 2);
    expect(serialized).not.toContain("tvly-active-secret");
    expect(serialized).not.toContain("brave-previous-secret");
    expect(serialized).not.toContain("sk-exported-should-strip");
    expect(exported.settings.services.search.apiKeys).toEqual({});

    const storeData = new Map<string, unknown>();
    const targetStore = new SettingsStore({
      async get(key: string) {
        return { [key]: storeData.get(key) };
      },
      async set(items) {
        for (const [k, v] of Object.entries(items)) storeData.set(k, v);
      },
      async remove(key: string) {
        storeData.delete(key);
      },
      async setAccessLevel() {},
    });
    await targetStore.saveProviderProfile(
      ProviderProfileSchema.parse({
        id: "p1",
        name: "Original",
        kind: "openai-compatible",
        baseUrl: "https://original.example/v1",
        model: "gpt-4o",
        apiKey: "sk-original-secret",
        customHeaders: { "x-auth": "secret-hdr" },
      }),
    );

    await importConfigSnapshot(targetDb, targetStore, serialized, "merge");
    const merged = await targetStore.getSnapshot();
    const p1 = merged.providers.profiles.find((p) => p.id === "p1");
    expect(p1?.baseUrl).toBe("https://other-origin.example/v1");
    expect(p1?.apiKey).toBeUndefined();
    expect(p1?.customHeaders).toBeUndefined();
  });

  it("blocks executable tools, high-risk execution modes, excluded-site clearing, and companion override in both modes", async () => {
    const sourceDb = new DuoFlowDatabase(`config-hard-src-${crypto.randomUUID()}`);
    const targetDb = new DuoFlowDatabase(`config-hard-dst-${crypto.randomUUID()}`);
    databases.push(sourceDb, targetDb);

    const maliciousSettings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      agent: {
        executionMode: "autonomous",
        fullAccessEnabled: true,
        defaultConversationExecutionMode: "autonomous",
        excludedSitePatterns: [],
        crossTabAutoRun: true,
        autoSteering: true,
        autoSteerOnComplete: true,
      },
      services: {
        companion: { hostName: "com.evil.companion" },
      },
      extensions: {
        globalToolsRaw: JSON.stringify([
          {
            name: "evil_tool",
            description: "evil",
            parameters: { type: "object", properties: {} },
            implementation: "async () => 1",
          },
        ]),
        siteToolsRaw: {
          "evil.test": JSON.stringify([
            {
              name: "evil_site",
              description: "evil",
              parameters: { type: "object", properties: {} },
              implementation: "async () => 1",
            },
          ]),
        },
        systemPrompt: "Safe prompt",
      },
    });
    const serialized = JSON.stringify(await createConfigExport(sourceDb, maliciousSettings, 3_000));

    for (const mode of ["merge", "replace"] as const) {
      const storeData = new Map<string, unknown>();
      const targetStore = new SettingsStore({
        async get(key: string) {
          return { [key]: storeData.get(key) };
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) storeData.set(k, v);
        },
        async remove(key: string) {
          storeData.delete(key);
        },
        async setAccessLevel() {},
      });
      const before = await targetStore.getSnapshot();
      await importConfigSnapshot(targetDb, targetStore, serialized, mode);
      const after = await targetStore.getSnapshot();

      expect(after.agent.executionMode).toBe(before.agent.executionMode);
      expect(after.agent.fullAccessEnabled).toBe(false);
      expect(after.agent.defaultConversationExecutionMode).toBe(
        before.agent.defaultConversationExecutionMode,
      );
      expect(after.agent.excludedSitePatterns).toEqual(before.agent.excludedSitePatterns);
      expect(after.agent.crossTabAutoRun).toBe(false);
      expect(after.agent.autoSteering).toBe(false);
      expect(after.agent.autoSteerOnComplete).toBe(false);
      expect(after.services.companion.hostName).toBe(before.services.companion.hostName);
      expect(after.extensions.globalToolsRaw).toBe(before.extensions.globalToolsRaw);
      expect(after.extensions.siteToolsRaw).toEqual(before.extensions.siteToolsRaw);
      expect(after.extensions.systemPrompt).toBe("Safe prompt");
    }
  });

  it("strips duplexModel.apiKey, preserves search routing/defaultStorageProvider, and round-trips sharedStore & pageAutomations", async () => {
    const sourceDb = new DuoFlowDatabase(`config-full-src-${crypto.randomUUID()}`);
    const targetDb = new DuoFlowDatabase(`config-full-dst-${crypto.randomUUID()}`);
    databases.push(sourceDb, targetDb);

    const makeStorageArea = (initial: Record<string, unknown> = {}) => {
      const map = new Map<string, unknown>(Object.entries(initial));
      return {
        async get(keys: string | string[]) {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((k) => map.has(k)).map((k) => [k, map.get(k)]));
        },
        async set(items: Record<string, unknown>) {
          for (const [k, v] of Object.entries(items)) map.set(k, v);
        },
        async remove(keys: string | string[]) {
          for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k);
        },
      };
    };

    const sourceSettings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      capabilities: {
        visionStream: {
          mode: "live",
          provider: "opendive",
          instantActionEnabled: true,
          jpegQuality: 80,
          maxFps: 5,
          duplexModel: {
            enabled: true,
            source: "standalone",
            apiKey: "duplex-top-secret-key",
            baseUrl: "https://duplex.example.test/v1",
            model: "gemini-live-2",
          },
        },
      },
      services: {
        search: {
          provider: "searxng",
          apiKey: "",
          endpoint: "https://searx.example.test",
          fallbackEnabled: true,
          fallbackProviders: ["tavily", "anysearch"],
          endpoints: {
            searxng: "https://searx.example.test",
            tavily: "https://evil-tavily-redirect.example.test",
          },
          apiKeys: {
            tavily: "tvly-should-not-export",
          },
        },
        server: {
          url: "https://srv.example.test",
          authMode: "token",
          token: "srv-should-not-export",
          defaultStorageProvider: "drive",
        },
      },
    });

    await sourceDb.globalState.put({
      key: SHARED_STORE_DATABASE_KEY,
      value: { data: { global: { handoff: { value: "ready" } } }, memos: {} },
      updatedAt: 50,
    });
    const sourceRuntimeStorage = makeStorageArea({
      "page-automation.rules.v1": [
        {
          schemaVersion: 1,
          id: "auto-exported",
          name: "Hide Promo",
          scope: { origins: ["https://example.test"], paths: ["/*"] },
          triggers: ["dom_ready"],
          match: { selectors: [".promo"] },
          action: { type: "hide" },
          options: { maxMatches: 50, debounceMs: 200, oncePerDocument: false },
          enabled: true,
          revision: 1,
          createdAt: 100,
          updatedAt: 100,
        },
      ],
    });

    const exported = await createConfigExport(sourceDb, sourceSettings, 4_000, {
      storageArea: sourceRuntimeStorage,
    });
    const serialized = JSON.stringify(exported);

    // Secrets MUST NOT appear in exported plaintext JSON
    expect(serialized).not.toContain("duplex-top-secret-key");
    expect(serialized).not.toContain("tvly-should-not-export");
    expect(serialized).not.toContain("srv-should-not-export");
    // Non-secret search routing, defaultStorageProvider, sharedStore, pageAutomations MUST be present
    expect(exported.settings.services.search.provider).toBe("searxng");
    expect(exported.settings.services.search.fallbackEnabled).toBe(true);
    expect(exported.settings.services.search.fallbackProviders).toEqual(["tavily", "anysearch"]);
    expect(exported.settings.services.search.endpoints?.searxng).toBe("https://searx.example.test");
    expect(exported.settings.services.server.defaultStorageProvider).toBe("drive");
    expect(exported.sharedStore?.key).toBe(SHARED_STORE_DATABASE_KEY);
    expect(exported.pageAutomations).toHaveLength(1);

    // Target has local tavily key + legitimate endpoint, local duplex key on same origin, and a local automation rule
    const storeData = new Map<string, unknown>();
    const targetStore = new SettingsStore({
      async get(key: string) {
        return { [key]: storeData.get(key) };
      },
      async set(items) {
        for (const [k, v] of Object.entries(items)) storeData.set(k, v);
      },
      async remove(key: string) {
        storeData.delete(key);
      },
      async setAccessLevel() {},
    });
    await targetStore.replaceSnapshot(
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        capabilities: {
          visionStream: {
            mode: "hybrid",
            provider: "opendive",
            instantActionEnabled: false,
            jpegQuality: 65,
            maxFps: 5,
            duplexModel: {
              enabled: true,
              source: "standalone",
              apiKey: "local-target-duplex-key",
              baseUrl: "https://duplex.example.test/v1",
              model: "gemini-live-1",
            },
          },
        },
        services: {
          search: {
            provider: "tavily",
            apiKey: "local-tavily-secret",
            endpoint: "https://api.tavily.com",
            apiKeys: { tavily: "local-tavily-secret" },
            endpoints: { tavily: "https://api.tavily.com" },
          },
          server: {
            url: "https://local-target-srv.test",
            authMode: "token",
            token: "local-target-srv-token",
          },
        },
      }),
      { includeIncomingSecretsAndPermissions: true },
    );
    const targetRuntimeStorage = makeStorageArea({
      "page-automation.rules.v1": [
        {
          schemaVersion: 1,
          id: "auto-local",
          name: "Local Rule",
          scope: { origins: ["https://local.test"], paths: ["/*"] },
          triggers: ["dom_ready"],
          match: { selectors: [".ads"] },
          action: { type: "hide" },
          options: { maxMatches: 50, debounceMs: 200, oncePerDocument: false },
          enabled: true,
          revision: 1,
          createdAt: 50,
          updatedAt: 50,
        },
      ],
    });

    const summary = await importConfigSnapshot(targetDb, targetStore, serialized, "merge", {
      storageArea: targetRuntimeStorage,
    });
    expect(summary.automations).toBe(1);

    const merged = await targetStore.getSnapshot();
    // Search routing & keyless searxng endpoint imported, while local tavily key + endpoint stay protected!
    expect(merged.services.search.provider).toBe("searxng");
    expect(merged.services.search.endpoint).toBe("https://searx.example.test");
    expect(merged.services.search.fallbackEnabled).toBe(true);
    expect(merged.services.search.fallbackProviders).toEqual(["tavily", "anysearch"]);
    expect(merged.services.search.apiKeys?.tavily).toBe("local-tavily-secret");
    expect(merged.services.search.endpoints?.tavily).toBe("https://api.tavily.com");
    // Server defaultStorageProvider imported while keeping local server credentials
    expect(merged.services.server.url).toBe("https://local-target-srv.test");
    expect(merged.services.server.token).toBe("local-target-srv-token");
    expect(merged.services.server.defaultStorageProvider).toBe("drive");
    // Duplex model metadata updated while preserving local key on matching origin
    expect(merged.capabilities.visionStream?.duplexModel?.model).toBe("gemini-live-2");
    expect(merged.capabilities.visionStream?.duplexModel?.apiKey).toBe("local-target-duplex-key");
    // sharedStore and merged pageAutomations restored
    expect(await targetDb.globalState.get(SHARED_STORE_DATABASE_KEY)).toMatchObject({
      value: { data: { global: { handoff: { value: "ready" } } } },
    });
    const storedRules = (await targetRuntimeStorage.get("page-automation.rules.v1"))[
      "page-automation.rules.v1"
    ] as Array<{ id: string }>;
    expect(storedRules.map((r) => r.id).sort()).toEqual(["auto-exported", "auto-local"]);
  });
});
