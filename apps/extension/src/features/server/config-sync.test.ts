import "fake-indexeddb/auto";
import { MemoryEntrySchema, SettingsSnapshotSchema, StoredSkillSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import { SHARED_STORE_DATABASE_KEY } from "../agent/shared-store";
import { ServerClient } from "./client";
import {
  type ConfigSyncEnvelope,
  type ConfigSyncStorageArea,
  decryptConfigSyncEnvelope,
  encryptConfigSyncPayload,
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
      skills: [],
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
        skillCount: 0,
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
      [LIFECYCLE_HOOK_STORAGE_KEY]: [{ id: "hook-1", name: "Test Hook" }],
      [PAGE_AUTOMATION_STORAGE_KEY]: [{ id: "auto-1", name: "Auto Rule" }],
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
    await dbA.skills.put(
      StoredSkillSchema.parse({
        id: "skill_11111111-1111-4111-8111-111111111111",
        name: "weekly_report",
        description: "Weekly report helper",
        scope: "global",
        implementation: "return { ok: true };",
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
      [LIFECYCLE_HOOK_STORAGE_KEY]: [{ id: "hook-local", name: "Local Hook" }],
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
});
