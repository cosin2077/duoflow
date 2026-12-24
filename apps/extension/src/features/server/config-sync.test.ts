import "fake-indexeddb/auto";
import { MemoryEntrySchema, SettingsSnapshotSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { SettingsStore, type TrustedStorageArea } from "../../platform/storage/settings";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import { SHARED_STORE_DATABASE_KEY } from "../agent/shared-store";
import { ServerClient } from "./client";
import {
  CONFIG_SYNC_SCHEMA_VERSION,
  type ConfigSyncEnvelope,
  type ConfigSyncStorageArea,
  decryptConfigSyncEnvelope,
  encryptConfigSyncPayload,
  evolveConfigSyncPayload,
  ServerConfigSyncService,
} from "./config-sync";

function createMemoryStorageArea(
  initial: Record<string, unknown> = {},
): ConfigSyncStorageArea & { dump(): Record<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (data.has(key)) result[key] = data.get(key);
      }
      return result;
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) data.delete(key);
    },
    dump() {
      return Object.fromEntries(data.entries());
    },
  };
}

describe("ServerConfigSyncService", () => {
  it("encrypts and decrypts full settings with API keys transparently using Server Token", async () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "openai-main",
        profiles: [
          {
            id: "openai-main",
            name: "OpenAI Main",
            kind: "openai-compatible",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "sk-live-secret-key-999",
            model: "gpt-4o",
          },
        ],
      },
      services: {
        server: {
          url: "https://duoflow-server.example.test/duoflow",
          authMode: "token",
          username: "",
          password: "",
          token: "super-secret-server-token-0123456789",
        },
        search: {
          apiKey: "tvly-secret-search-key",
        },
      },
    });

    const payload = {
      schemaVersion: 1 as const,
      kind: "duoflow-cloud-config" as const,
      createdAt: 1_764_000_000_000,
      settings,
      memories: [],
      globalState: [],
      lifecycleHooks: [],
      pageAutomations: [],
    };
    const envelope = await encryptConfigSyncPayload(
      payload,
      settings.services.server,
      {
        providerCount: 1,
        memoryCount: 0,
        skillGuideCount: 0,
        hookCount: 0,
        automationCount: 0,
      },
      { iterations: 100_000 },
    );

    expect(envelope.ciphertext).not.toContain("sk-live-secret-key-999");
    expect(envelope.ciphertext).not.toContain("tvly-secret-search-key");

    // Bare domain and /duoflow path derive the exact same origin key
    const decrypted = await decryptConfigSyncEnvelope(envelope, {
      ...settings.services.server,
      url: "https://duoflow-server.example.test",
    });
    expect(decrypted.settings.providers.profiles[0]?.apiKey).toBe("sk-live-secret-key-999");
    expect(decrypted.settings.services.search.apiKey).toBe("tvly-secret-search-key");

    await expect(
      decryptConfigSyncEnvelope(envelope, {
        ...settings.services.server,
        token: "wrong-token-value",
      }),
    ).rejects.toThrow("解密失败");
  });

  it("syncs Skill Guides + Shared Store, preserves device clientName, and supports merge mode", async () => {
    let storedEnvelope: ConfigSyncEnvelope | undefined;
    const history: ConfigSyncEnvelope[] = [];
    const fetcher = async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/api/config-sync") && init?.method === "PUT") {
        if (storedEnvelope) history.unshift(storedEnvelope);
        storedEnvelope = JSON.parse(String(init.body)) as ConfigSyncEnvelope;
        const sizeBytes = new TextEncoder().encode(String(init.body)).byteLength;
        return new Response(
          JSON.stringify({
            ok: true,
            updatedAt: storedEnvelope.updatedAt,
            sizeBytes,
            summary: storedEnvelope.summary,
            historyCount: history.length,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.pathname.endsWith("/api/config-sync") && (init?.method ?? "GET") === "GET") {
        const versionParam = url.searchParams.get("version");
        const target =
          versionParam !== null
            ? history.find((item) => String(item.updatedAt) === versionParam)
            : storedEnvelope;
        const historyMeta = history.map((item) => ({
          updatedAt: item.updatedAt,
          sizeBytes: new TextEncoder().encode(JSON.stringify(item)).byteLength,
          summary: item.summary,
        }));
        if (!target) {
          return new Response(JSON.stringify({ ok: true, found: false, history: historyMeta }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        const metaOnly = url.searchParams.get("metaOnly") === "1";
        const sizeBytes = new TextEncoder().encode(JSON.stringify(target)).byteLength;
        return new Response(
          JSON.stringify({
            ok: true,
            found: true,
            updatedAt: target.updatedAt,
            sizeBytes,
            summary: target.summary,
            history: historyMeta,
            ...(metaOnly ? {} : { envelope: target }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const dbA = new DuoFlowDatabase(`config-sync-a-${Date.now()}`);
    const storageA = createMemoryStorageArea({
      [LIFECYCLE_HOOK_STORAGE_KEY]: [
        {
          schemaVersion: 1,
          id: "hook-1",
          name: "Test Hook",
          scope: "global",
          triggers: ["dom_ready"],
          source: "() => document.title",
          options: { debounceMs: 200, timeoutMs: 5000, maxRunsPerDocument: 10 },
          enabled: true,
          revision: 1,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      [PAGE_AUTOMATION_STORAGE_KEY]: [
        {
          schemaVersion: 1,
          id: "auto-1",
          name: "Auto Rule",
          scope: { origins: ["https://example.test"], paths: ["/*"] },
          triggers: ["dom_ready"],
          match: { selectors: [".banner"] },
          action: { type: "hide" },
          options: { maxMatches: 100, debounceMs: 200, oncePerDocument: false },
          enabled: true,
          revision: 1,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
    });
    let settingsA = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "claude-prod",
        profiles: [
          {
            id: "claude-prod",
            name: "Claude Prod",
            kind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            apiKey: "sk-ant-secret-key",
            model: "claude-sonnet-4-5",
          },
        ],
      },
      permissions: {
        remoteControl: { enabled: true, acknowledgedAt: 1000, clientName: "Office Mac" },
      },
      services: {
        server: {
          url: "https://duoflow-server.example.test",
          authMode: "token",
          username: "",
          password: "",
          token: "shared-user-server-token",
        },
      },
    });
    await dbA.memories.put(
      MemoryEntrySchema.parse({
        id: "memory_11111111-1111-4111-8111-111111111111",
        scope: "global",
        content: "User prefers concise Chinese responses",
        provenance: "user",
        createdAt: 1000,
        updatedAt: 1000,
      }),
    );
    await dbA.globalState.put({
      key: "skill-guide:global::submit_timesheet",
      value: { name: "submit_timesheet", description: "Timesheet guide", steps: [] },
      updatedAt: 1000,
    });
    await dbA.globalState.put({
      key: SHARED_STORE_DATABASE_KEY,
      value: { items: { theme: "warm" } },
      updatedAt: 1000,
    });

    const serviceA = new ServerConfigSyncService({
      client: new ServerClient({ fetch: fetcher }),
      settings: {
        getSnapshot: async () => settingsA,
        replaceSnapshot: async (input) => {
          settingsA = SettingsSnapshotSchema.parse(input);
          return settingsA;
        },
      },
      database: dbA,
      storageArea: storageA,
      extensionVersion: "0.95.85",
      iterations: 100_000,
    });

    const pushResult = await serviceA.push();
    expect(pushResult.ok).toBe(true);
    expect(pushResult.summary.providerCount).toBe(1);
    expect(pushResult.summary.skillGuideCount).toBe(1);

    // Device B: already has its own device name + a local-only Ollama profile
    const dbB = new DuoFlowDatabase(`config-sync-b-${Date.now()}`);
    const storageB = createMemoryStorageArea({
      [LIFECYCLE_HOOK_STORAGE_KEY]: [
        {
          schemaVersion: 1,
          id: "hook-local",
          name: "Local Hook",
          scope: "global",
          triggers: ["dom_ready"],
          source: "() => true",
          options: { debounceMs: 200, timeoutMs: 5000, maxRunsPerDocument: 10 },
          enabled: true,
          revision: 1,
          createdAt: 900,
          updatedAt: 900,
        },
      ],
    });
    let settingsB = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "local-ollama",
        profiles: [
          {
            id: "local-ollama",
            name: "Local Ollama",
            kind: "openai-compatible",
            baseUrl: "http://localhost:11434/v1",
            model: "qwen2.5",
          },
        ],
      },
      permissions: {
        remoteControl: { enabled: true, acknowledgedAt: 1000, clientName: "Home Chrome" },
      },
      services: {
        server: {
          url: "https://duoflow-server.example.test",
          authMode: "token",
          username: "",
          password: "",
          token: "shared-user-server-token",
        },
      },
    });
    await dbB.globalState.put({
      key: "unrelated-ephemeral-key",
      value: { keepMe: true },
      updatedAt: 500,
    });

    const serviceB = new ServerConfigSyncService({
      client: new ServerClient({ fetch: fetcher }),
      settings: {
        getSnapshot: async () => settingsB,
        replaceSnapshot: async (input) => {
          settingsB = SettingsSnapshotSchema.parse(input);
          return settingsB;
        },
      },
      database: dbB,
      storageArea: storageB,
      iterations: 100_000,
    });

    // Merge mode keeps local-ollama AND brings in claude-prod + skill-guide + shared-store
    const mergeRes = await serviceB.pull({ mode: "merge" });
    expect(mergeRes.found).toBe(true);
    expect(settingsB.providers.profiles.map((p) => p.id).sort()).toEqual([
      "claude-prod",
      "local-ollama",
    ]);
    expect(settingsB.permissions.remoteControl.clientName).toBe("Home Chrome");
    expect((storageB.dump()[LIFECYCLE_HOOK_STORAGE_KEY] as unknown[]).length).toBe(2);

    // Replace mode replaces profiles with cloud, still preserves Home Chrome clientName and unrelated globalState
    const replaceRes = await serviceB.pull({ mode: "replace" });
    expect(replaceRes.found).toBe(true);
    expect(settingsB.providers.profiles.map((p) => p.id)).toEqual(["claude-prod"]);
    expect(settingsB.permissions.remoteControl.clientName).toBe("Home Chrome");
    expect(settingsB.services.server.url).toBe("https://duoflow-server.example.test");
    expect(await dbB.globalState.get("skill-guide:global::submit_timesheet")).toBeDefined();
    expect(await dbB.globalState.get(SHARED_STORE_DATABASE_KEY)).toBeDefined();
    expect(await dbB.globalState.get("unrelated-ephemeral-key")).toBeDefined();

    dbA.close();
    dbB.close();
  });

  it("restores all settings domains, secrets, and permissions through a real SettingsStore", async () => {
    let latest: ConfigSyncEnvelope | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname.endsWith("/api/config-sync") && init?.method === "PUT") {
        latest = JSON.parse(String(init.body)) as ConfigSyncEnvelope;
        return new Response(
          JSON.stringify({
            ok: true,
            updatedAt: latest.updatedAt,
            sizeBytes: String(init.body).length,
            summary: latest.summary,
            historyCount: 0,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.pathname.endsWith("/api/config-sync") && (init?.method ?? "GET") === "GET") {
        if (!latest) {
          return new Response(JSON.stringify({ ok: true, found: false, history: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            found: true,
            updatedAt: latest.updatedAt,
            sizeBytes: JSON.stringify(latest).length,
            summary: latest.summary,
            history: [],
            envelope: latest,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const createTrustedStorage = (): TrustedStorageArea => {
      const mem = createMemoryStorageArea();
      return {
        get: (key) => mem.get(key),
        set: (items) => mem.set(items),
        remove: (key) => mem.remove(key),
        setAccessLevel: async () => undefined,
      };
    };

    const storeA = new SettingsStore(createTrustedStorage());
    const storeB = new SettingsStore(createTrustedStorage());
    const dbA = new DuoFlowDatabase(`config-sync-full-a-${Date.now()}`);
    const dbB = new DuoFlowDatabase(`config-sync-full-b-${Date.now()}`);

    await storeA.replaceSnapshot(
      SettingsSnapshotSchema.parse({
        providers: {
          activeProfileId: "openai-prod",
          profiles: [
            {
              id: "openai-prod",
              name: "OpenAI Prod",
              kind: "openai-compatible",
              baseUrl: "https://api.openai.com/v1",
              apiKey: "sk-live-openai-secret",
              model: "gpt-4.1",
              customHeaders: { "X-Org": "org-secret-1" },
            },
          ],
          siteOverrides: {
            "docs.example.com": {
              model: "gpt-4.1-mini",
              apiKey: "sk-site-override-secret",
              customHeaders: { "X-Site": "site-secret" },
            },
          },
        },
        permissions: {
          remoteControl: { enabled: true, acknowledgedAt: 1000, clientName: "Work Mac" },
          browserControl: { enabled: true, acknowledgedAt: 1000 },
          pageSource: { enabled: true, acknowledgedAt: 1000 },
          enhancedControl: { enabled: true, acknowledgedAt: 1000 },
          pageExtensions: { enabled: true, acknowledgedAt: 1000 },
          companion: { enabled: true, acknowledgedAt: 1000 },
        },
        capabilities: {
          domToolsEnabled: false,
          showUsageStats: true,
          agentOperationPointerEnabled: false,
          agentOperationPointerPace: "demo",
        },
        shortcuts: {
          panel: "alt+k",
          translate: "alt+r",
          screenshotMode: "screen",
          hostSelectionBySite: { "github.com": false },
          highlightEngine: "highlight",
          highlightColor: "green",
          noteColor: "pink",
        },
        extensions: {
          systemPrompt: "Always be concise",
          sitePrompts: { "github.com": "Focus on diffs" },
          siteAgentOverrides: { "github.com": { holdToExplainEnabled: false } },
        },
        services: {
          search: {
            provider: "tavily",
            apiKey: "tvly-active-key",
            apiKeys: { tavily: "tvly-active-key", brave: "bsa-backup-key" },
            endpoint: "https://search.example.com",
          },
          server: {
            url: "https://sync.example.com",
            authMode: "token",
            username: "",
            password: "",
            token: "shared-server-token",
            defaultStorageProvider: "server",
          },
          companion: { hostName: "com.custom.companion" },
          drive: { clientId: "google-client-123", autoBackup: true },
          archive: { backupProvider: "server", autoBackup: true },
        },
        pageLayout: {
          pageAgentPanelMode: "window",
          launcher: { x: 42, y: 84 },
        },
        agent: {
          uiLocale: "en",
          executionMode: "autonomous",
          settingsDensity: "compact",
          desktopNotifications: false,
        },
      }),
      { includeIncomingSecretsAndPermissions: true },
    );

    await storeB.replaceSnapshot(
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        permissions: {
          remoteControl: { enabled: false, clientName: "Home Laptop" },
        },
        services: {
          server: {
            url: "https://sync.example.com",
            authMode: "token",
            username: "",
            password: "",
            token: "shared-server-token",
          },
        },
      }),
      { includeIncomingSecretsAndPermissions: true },
    );

    const serviceA = new ServerConfigSyncService({
      client: new ServerClient({ fetch: fetcher }),
      settings: storeA,
      database: dbA,
      storageArea: createMemoryStorageArea(),
      iterations: 100_000,
    });
    const serviceB = new ServerConfigSyncService({
      client: new ServerClient({ fetch: fetcher }),
      settings: storeB,
      database: dbB,
      storageArea: createMemoryStorageArea(),
      iterations: 100_000,
    });

    await serviceA.push();

    // Verify merge mode through real SettingsStore
    await serviceB.pull({ mode: "merge" });
    const afterMerge = await storeB.getSnapshot();
    expect(afterMerge.providers.profiles[0]?.apiKey).toBe("sk-live-openai-secret");
    expect(afterMerge.providers.profiles[0]?.customHeaders).toEqual({ "X-Org": "org-secret-1" });
    expect(afterMerge.providers.siteOverrides["docs.example.com"]?.apiKey).toBe(
      "sk-site-override-secret",
    );
    expect(afterMerge.providers.siteOverrides["docs.example.com"]?.customHeaders).toEqual({
      "X-Site": "site-secret",
    });
    expect(afterMerge.services.search).toEqual({
      provider: "tavily",
      apiKey: "tvly-active-key",
      apiKeys: { tavily: "tvly-active-key", brave: "bsa-backup-key" },
      endpoint: "https://search.example.com",
      endpoints: { tavily: "https://search.example.com" },
    });
    expect(afterMerge.services.companion.hostName).toBe("com.custom.companion");
    expect(afterMerge.services.drive).toEqual({ clientId: "google-client-123", autoBackup: true });
    expect(afterMerge.services.archive).toEqual({ backupProvider: "server", autoBackup: true });
    expect(afterMerge.services.server.defaultStorageProvider).toBe("server");
    expect(afterMerge.services.server.token).toBe("shared-server-token");
    expect(afterMerge.permissions.browserControl.enabled).toBe(true);
    expect(afterMerge.permissions.pageSource.enabled).toBe(true);
    expect(afterMerge.permissions.enhancedControl.enabled).toBe(true);
    expect(afterMerge.permissions.pageExtensions.enabled).toBe(true);
    expect(afterMerge.permissions.companion.enabled).toBe(true);
    expect(afterMerge.permissions.remoteControl.enabled).toBe(true);
    expect(afterMerge.permissions.remoteControl.clientName).toBe("Home Laptop");
    expect(afterMerge.permissions.remoteControl.connectionFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(afterMerge.capabilities.showUsageStats).toBe(true);
    expect(afterMerge.capabilities.agentOperationPointerPace).toBe("demo");
    expect(afterMerge.shortcuts.panel).toBe("alt+k");
    expect(afterMerge.shortcuts.hostSelectionBySite).toEqual({ "github.com": false });
    expect(afterMerge.pageLayout.pageAgentPanelMode).toBe("window");
    expect(afterMerge.extensions.siteAgentOverrides).toEqual({
      "github.com": { holdToExplainEnabled: false },
    });
    expect(afterMerge.agent.uiLocale).toBe("en");
    expect(afterMerge.agent.executionMode).toBe("autonomous");

    // Verify replace mode through real SettingsStore as well
    await serviceB.pull({ mode: "replace" });
    const afterReplace = await storeB.getSnapshot();
    expect(afterReplace.providers.profiles[0]?.apiKey).toBe("sk-live-openai-secret");
    expect(afterReplace.services.search.apiKey).toBe("tvly-active-key");
    expect(afterReplace.permissions.browserControl.enabled).toBe(true);
    expect(afterReplace.permissions.remoteControl.clientName).toBe("Home Laptop");
    expect(afterReplace.services.server.url).toBe("https://sync.example.com");
    expect(afterReplace.services.server.defaultStorageProvider).toBe("server");

    dbA.close();
    dbB.close();
  });

  it("evolves backups containing retired fields, extra top-level keys, and future-version guards", () => {
    const baseSettings = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "p1",
        profiles: [
          {
            id: "p1",
            name: "Main Model",
            kind: "openai-compatible",
            baseUrl: "https://api.example.com/v1",
            model: "gpt-5",
            apiKey: "sk-evolved-key",
          },
        ],
      },
    });

    const evolved = evolveConfigSyncPayload({
      schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
      kind: "duoflow-cloud-config",
      createdAt: 1_700_000_000_000,
      retiredTopLevelArray: [{ id: "old-item" }],
      settings: {
        ...baseSettings,
        agent: {
          ...baseSettings.agent,
          retiredFlag: "legacy-value",
          uiTheme: "invalid-retired-theme",
        },
        extensions: {
          ...baseSettings.extensions,
          retiredMap: { foo: "bar" },
          siteAgentOverrides: {
            "example.com": {
              holdToExplainEnabled: false,
              retiredOverrideKey: "auto",
            },
          },
        },
      },
      memories: [
        {
          id: "memory_00000000-0000-4000-8000-000000000001",
          scope: "global",
          content: "Keep me",
          provenance: "user",
          createdAt: 100,
          updatedAt: 200,
          retiredMeta: true,
        },
      ],
      globalState: [
        {
          key: "skill-guide:demo",
          value: { text: "guide" },
          updatedAt: 300,
        },
      ],
      lifecycleHooks: [
        {
          schemaVersion: 1,
          id: "hook_ok",
          name: "Valid Hook",
          scope: "global",
          triggers: ["dom_ready"],
          source: "() => true",
          retiredHookField: "ignored",
        },
        {
          schemaVersion: 1,
          id: "hook_broken",
          name: "Broken Hook Without Triggers",
          scope: "global",
          triggers: [],
          source: "() => false",
        },
      ],
      pageAutomations: [],
    });

    expect(evolved.settings.providers.profiles[0]?.apiKey).toBe("sk-evolved-key");
    expect(evolved.settings.agent.uiTheme).toBe("system");
    expect(evolved.settings.extensions.siteAgentOverrides["example.com"]).toEqual({
      holdToExplainEnabled: false,
    });
    expect(evolved.memories).toHaveLength(1);
    expect(evolved.memories[0]?.content).toBe("Keep me");
    expect(evolved.lifecycleHooks).toHaveLength(1);
    expect(evolved.lifecycleHooks[0]?.id).toBe("hook_ok");

    // Rejects backups produced by a newer schemaVersion with an explicit upgrade message.
    expect(() =>
      evolveConfigSyncPayload({
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION + 1,
        kind: "duoflow-cloud-config",
        createdAt: 1_700_000_000_000,
        settings: baseSettings,
      }),
    ).toThrow(/高于当前扩展支持的版本/);
  });

  it("deep-merges capabilities.visionStream.duplexModel and deduplicates starterTemplates & excludedSitePatterns in merge mode", async () => {
    let storedEnvelope: ConfigSyncEnvelope | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname.endsWith("/api/config-sync") && init?.method === "PUT") {
        storedEnvelope = JSON.parse(String(init.body)) as ConfigSyncEnvelope;
        return new Response(
          JSON.stringify({
            ok: true,
            updatedAt: storedEnvelope.updatedAt,
            sizeBytes: String(init.body).length,
            summary: storedEnvelope.summary,
            historyCount: 0,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.pathname.endsWith("/api/config-sync") && (init?.method ?? "GET") === "GET") {
        return new Response(
          JSON.stringify({
            ok: true,
            found: true,
            updatedAt: storedEnvelope?.updatedAt ?? 1,
            sizeBytes: JSON.stringify(storedEnvelope).length,
            summary: storedEnvelope?.summary,
            history: [],
            envelope: storedEnvelope,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const sharedServer = {
      url: "https://sync-merge.example.test",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "sync-merge-secret-token",
    };

    const dbA = new DuoFlowDatabase(`config-sync-deep-a-${crypto.randomUUID()}`);
    const dbB = new DuoFlowDatabase(`config-sync-deep-b-${crypto.randomUUID()}`);
    const settingsA = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      services: { server: sharedServer },
      capabilities: {
        visionStream: {
          mode: "live",
          provider: "opendive",
          instantActionEnabled: true,
          jpegQuality: 75,
          maxFps: 6,
          duplexModel: {
            enabled: true,
            source: "standalone",
            apiKey: "",
            baseUrl: "https://duplex.example.test/v1",
            model: "gemini-live-2",
          },
        },
      },
      agent: {
        starterTemplates: [{ label: "云端模板", prompt: "执行云端分析" }],
        excludedSitePatterns: ["*.cloud-bank.example", "*.alipay.com"],
      },
    });
    let settingsB = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      services: { server: sharedServer },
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
            apiKey: "local-duplex-secret-key",
            baseUrl: "https://duplex.example.test/v1",
            model: "gemini-live-1",
          },
        },
      },
      agent: {
        starterTemplates: [{ label: "本机模板", prompt: "本机快捷操作" }],
        excludedSitePatterns: ["*.local-bank.example", "*.alipay.com"],
      },
    });

    const serviceA = new ServerConfigSyncService({
      client: new ServerClient({ fetch: fetcher }),
      settings: {
        getSnapshot: async () => settingsA,
        replaceSnapshot: async (input) => SettingsSnapshotSchema.parse(input),
      },
      database: dbA,
      storageArea: createMemoryStorageArea(),
      iterations: 100_000,
    });
    const serviceB = new ServerConfigSyncService({
      client: new ServerClient({ fetch: fetcher }),
      settings: {
        getSnapshot: async () => settingsB,
        replaceSnapshot: async (input) => {
          settingsB = SettingsSnapshotSchema.parse(input);
          return settingsB;
        },
      },
      database: dbB,
      storageArea: createMemoryStorageArea(),
      iterations: 100_000,
    });

    await serviceA.push();
    await serviceB.pull({ mode: "merge" });

    expect(settingsB.capabilities.visionStream?.mode).toBe("live");
    expect(settingsB.capabilities.visionStream?.duplexModel?.model).toBe("gemini-live-2");
    expect(settingsB.capabilities.visionStream?.duplexModel?.apiKey).toBe(
      "local-duplex-secret-key",
    );
    expect(settingsB.agent.starterTemplates.map((t) => t.label)).toEqual(["本机模板", "云端模板"]);
    expect(settingsB.agent.excludedSitePatterns).toEqual([
      "*.local-bank.example",
      "*.alipay.com",
      "*.cloud-bank.example",
    ]);

    await dbA.delete();
    await dbB.delete();
  });
});
