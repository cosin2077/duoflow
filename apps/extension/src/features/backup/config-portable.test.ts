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
});
