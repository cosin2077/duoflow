import "fake-indexeddb/auto";
import { MemoryEntrySchema, SettingsSnapshotSchema, StoredSkillSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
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
        hookCount: 0,
        automationCount: 0,
      },
      { iterations: 100_000 },
    );

    // Ciphertext must not leak plaintext API keys
    expect(envelope.ciphertext).not.toContain("sk-live-secret-key-999");
    expect(envelope.ciphertext).not.toContain("tvly-secret-search-key");

    // Trailing slash / path variation on the same origin still decrypts cleanly
    const decrypted = await decryptConfigSyncEnvelope(envelope, {
      ...settings.services.server,
      url: "https://duoflow-server.example.test/",
    });
    expect(decrypted.settings.providers.profiles[0]?.apiKey).toBe("sk-live-secret-key-999");
    expect(decrypted.settings.services.search.apiKey).toBe("tvly-secret-search-key");

    // Wrong token fails decryption cleanly
    await expect(
      decryptConfigSyncEnvelope(envelope, {
        ...settings.services.server,
        token: "wrong-token-value",
      }),
    ).rejects.toThrow("解密失败");
  });

  it("pushes encrypted config and restores it on a fresh machine while preserving current server connection", async () => {
    let storedEnvelope: ConfigSyncEnvelope | undefined;
    const fetcher = async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/api/config-sync") && init?.method === "PUT") {
        storedEnvelope = JSON.parse(String(init.body)) as ConfigSyncEnvelope;
        const sizeBytes = new TextEncoder().encode(String(init.body)).byteLength;
        return new Response(
          JSON.stringify({
            ok: true,
            updatedAt: storedEnvelope.updatedAt,
            sizeBytes,
            summary: storedEnvelope.summary,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.pathname.endsWith("/api/config-sync") && (init?.method ?? "GET") === "GET") {
        if (!storedEnvelope) {
          return new Response(JSON.stringify({ ok: true, found: false }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        const metaOnly = url.searchParams.get("metaOnly") === "1";
        const sizeBytes = new TextEncoder().encode(JSON.stringify(storedEnvelope)).byteLength;
        return new Response(
          JSON.stringify({
            ok: true,
            found: true,
            updatedAt: storedEnvelope.updatedAt,
            sizeBytes,
            summary: storedEnvelope.summary,
            ...(metaOnly ? {} : { envelope: storedEnvelope }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    // Device A: configured with API keys, memories, skills, hooks, automations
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
      services: {
        server: {
          url: "https://duoflow-server.example.test/duoflow",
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
      extensionVersion: "0.95.83",
      iterations: 100_000,
    });

    const pushResult = await serviceA.push();
    expect(pushResult.ok).toBe(true);
    expect(pushResult.summary.providerCount).toBe(1);
    expect(pushResult.summary.memoryCount).toBe(1);
    expect(pushResult.summary.skillCount).toBe(1);
    expect(pushResult.summary.hookCount).toBe(1);
    expect(pushResult.summary.automationCount).toBe(1);
    expect(storedEnvelope).toBeDefined();

    // Device B: brand new machine, ONLY server URL and token entered!
    const dbB = new DuoFlowDatabase(`config-sync-b-${Date.now()}`);
    const storageB = createMemoryStorageArea();
    let settingsB = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
    settingsB.services.server = {
      url: "https://duoflow-server.example.test/duoflow/",
      authMode: "token",
      username: "",
      password: "",
      token: "shared-user-server-token",
    };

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

    const statusB = await serviceB.status();
    expect(statusB.found).toBe(true);

    const pullResult = await serviceB.pull();
    expect(pullResult.found).toBe(true);
    if (!pullResult.found) throw new Error("expected found");

    // Restored provider API key + active profile + memories + skills + hooks + automations
    expect(settingsB.providers.activeProfileId).toBe("claude-prod");
    expect(settingsB.providers.profiles[0]?.apiKey).toBe("sk-ant-secret-key");
    // Preserved Device B's exact Server URL & token
    expect(settingsB.services.server.url).toBe("https://duoflow-server.example.test/duoflow/");
    expect(settingsB.services.server.token).toBe("shared-user-server-token");

    expect(await dbB.memories.toArray()).toHaveLength(1);
    expect(await dbB.skills.toArray()).toHaveLength(1);
    expect(storageB.dump()[LIFECYCLE_HOOK_STORAGE_KEY]).toEqual([
      { id: "hook-1", name: "Test Hook" },
    ]);
    expect(storageB.dump()[PAGE_AUTOMATION_STORAGE_KEY]).toEqual([
      { id: "auto-1", name: "Auto Rule" },
    ]);

    dbA.close();
    dbB.close();
  });
});
