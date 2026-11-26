import { describe, expect, it } from "vitest";
import {
  applyManagedBootstrap,
  MANAGED_BOOTSTRAP_REVISION_KEY,
  type ManagedStorageReader,
} from "./managed-bootstrap";
import { SettingsStore, type TrustedStorageArea } from "./settings";

function createMemoryStorage(): TrustedStorageArea {
  const store = new Map<string, unknown>();
  return {
    async get(key: string) {
      return store.has(key) ? { [key]: store.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, structuredClone(value));
      }
    },
    async remove(key: string) {
      store.delete(key);
    },
    async setAccessLevel() {},
  };
}

function createManagedReader(data: Record<string, unknown>): ManagedStorageReader {
  return {
    async get() {
      return structuredClone(data);
    },
  };
}

describe("applyManagedBootstrap", () => {
  it("returns false when managed storage is empty or absent", async () => {
    const local = createMemoryStorage();
    const settings = new SettingsStore(local);

    expect(await applyManagedBootstrap(settings, local, undefined)).toBe(false);
    expect(await applyManagedBootstrap(settings, local, createManagedReader({}))).toBe(false);
  });

  it("bootstraps provider, server, search, agent autonomy, and permissions once per revision", async () => {
    const local = createMemoryStorage();
    const settings = new SettingsStore(local);
    const managed = createManagedReader({
      bootstrapRevision: "rev-1",
      provider: {
        name: "Node LLM",
        kind: "openai-compatible",
        baseUrl: "https://api.example.com/v1",
        model: "gpt-4.1",
        apiKey: "sk-test-123",
      },
      server: {
        url: "http://duoflow-server:8787/duoflow",
        authMode: "token",
        token: "tok-secret",
      },
      search: {
        provider: "anysearch",
        apiKey: "anysearch-key-xyz",
      },
      agent: {
        executionMode: "autonomous",
        fullAccessEnabled: true,
      },
      remoteControl: {
        enabled: true,
        clientName: "Docker Chrome Node",
      },
      browserControlEnabled: true,
      pageSourceEnabled: true,
      enhancedControlEnabled: true,
    });

    const applied = await applyManagedBootstrap(settings, local, managed, () => 1700000000000);
    expect(applied).toBe(true);

    const snapshot = await settings.getSnapshot();
    expect(snapshot.providers.activeProfileId).toBe("managed-default");
    expect(snapshot.providers.profiles).toHaveLength(1);
    expect(snapshot.providers.profiles[0]?.model).toBe("gpt-4.1");
    expect(snapshot.services.server.url).toBe("http://duoflow-server:8787/duoflow");
    expect(snapshot.services.server.token).toBe("tok-secret");
    expect(snapshot.services.search.provider).toBe("anysearch");
    expect(snapshot.services.search.apiKey).toBe("anysearch-key-xyz");
    expect(snapshot.services.search.apiKeys?.anysearch).toBe("anysearch-key-xyz");
    expect(snapshot.agent.executionMode).toBe("autonomous");
    expect(snapshot.agent.fullAccessEnabled).toBe(true);
    expect(snapshot.permissions.remoteControl.enabled).toBe(true);
    expect(snapshot.permissions.remoteControl.clientName).toBe("Docker Chrome Node");
    expect(snapshot.permissions.remoteControl.connectionFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshot.permissions.browserControl.enabled).toBe(true);
    expect(snapshot.permissions.pageSource.enabled).toBe(true);
    expect(snapshot.permissions.enhancedControl.enabled).toBe(true);
    expect(snapshot.capabilities.agentOperationPointerEnabled).toBe(false);

    const marker = await local.get(MANAGED_BOOTSTRAP_REVISION_KEY);
    expect(marker[MANAGED_BOOTSTRAP_REVISION_KEY]).toBe("rev-1");

    // Subsequent startup with same revision does not overwrite manual edits
    await settings.saveProviderProfile({
      ...snapshot.providers.profiles[0],
      model: "user-custom-model",
    });
    expect(await applyManagedBootstrap(settings, local, managed)).toBe(false);
    expect((await settings.getSnapshot()).providers.profiles[0]?.model).toBe("user-custom-model");

    // Changing revision re-applies managed policy
    const updatedManaged = createManagedReader({
      bootstrapRevision: "rev-2",
      provider: {
        name: "Node LLM",
        kind: "openai-compatible",
        baseUrl: "https://api.example.com/v1",
        model: "gpt-4.2",
        apiKey: "sk-test-456",
      },
    });
    expect(await applyManagedBootstrap(settings, local, updatedManaged)).toBe(true);
    expect((await settings.getSnapshot()).providers.profiles[0]?.model).toBe("gpt-4.2");
  });

  it("still applies core permissions when userScripts verification fails for enhancedControl", async () => {
    const local = createMemoryStorage();
    const settings = new SettingsStore(local, async () => {
      throw new Error("userScripts disabled");
    });
    const managed = createManagedReader({
      bootstrapRevision: "rev-no-us",
      server: {
        url: "http://duoflow-server:8787/duoflow",
        authMode: "token",
        token: "tok",
      },
      remoteControl: { enabled: true },
      browserControlEnabled: true,
      pageSourceEnabled: true,
      enhancedControlEnabled: true,
    });

    expect(await applyManagedBootstrap(settings, local, managed, () => 1700000000000)).toBe(true);
    const snapshot = await settings.getSnapshot();
    expect(snapshot.permissions.remoteControl.enabled).toBe(true);
    expect(snapshot.permissions.browserControl.enabled).toBe(true);
    expect(snapshot.permissions.pageSource.enabled).toBe(true);
    expect(snapshot.permissions.enhancedControl.enabled).toBe(false);
  });
});
