import { PRODUCT_NAME } from "@duoflow/brand";
import { SettingsSnapshotSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LEGACY_CLIENT_NAME } from "../../features/remote-control/client-name";
import { applyRecommendedInstallPermissions } from "./install-defaults";
import { SETTINGS_STORAGE_KEY, SettingsStore, type TrustedStorageArea } from "./settings";

function memoryStorage(initial: Record<string, unknown> = {}): TrustedStorageArea {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    get: async (key) => (data.has(key) ? { [key]: data.get(key) } : {}),
    set: async (items) => {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    remove: async (key) => {
      data.delete(key);
    },
    setAccessLevel: async () => undefined,
  };
}

describe("applyRecommendedInstallPermissions", () => {
  it("enables browserControl and pageSource on fresh install when Chrome userScripts is unavailable", async () => {
    const storage = memoryStorage();
    const store = new SettingsStore(storage, async () => {
      throw new Error("userScripts disabled");
    });

    const result = await applyRecommendedInstallPermissions({
      storage,
      settingsStore: store,
      checkUserScripts: async () => false,
      now: () => 1_700_000_000_000,
    });

    expect(result).toEqual({ applied: true, userScriptsAvailable: false });
    const snapshot = await store.getSnapshot();
    expect(snapshot.permissions.browserControl).toEqual({
      enabled: true,
      acknowledgedAt: 1_700_000_000_000,
    });
    expect(snapshot.permissions.pageSource).toEqual({
      enabled: true,
      acknowledgedAt: 1_700_000_000_000,
    });
    expect(snapshot.permissions.enhancedControl.enabled).toBe(false);
    expect(snapshot.permissions.pageExtensions.enabled).toBe(false);
    expect(snapshot.permissions.remoteControl.enabled).toBe(false);
    expect(snapshot.permissions.remoteControl.clientName).not.toBe(DEFAULT_LEGACY_CLIENT_NAME);
    expect(snapshot.permissions.remoteControl.clientName).toMatch(
      new RegExp(`^${PRODUCT_NAME} Browser · `),
    );
    expect(snapshot.permissions.companion.enabled).toBe(false);
    expect(snapshot.agent.executionMode).toBe("guarded");
  });

  it("also enables enhancedControl and pageExtensions when Chrome userScripts is already enabled", async () => {
    const storage = memoryStorage();
    const store = new SettingsStore(storage, async () => undefined);

    const result = await applyRecommendedInstallPermissions({
      storage,
      settingsStore: store,
      checkUserScripts: async () => true,
      now: () => 1_700_000_000_123,
    });

    expect(result).toEqual({ applied: true, userScriptsAvailable: true });
    const snapshot = await store.getSnapshot();
    expect(snapshot.permissions.browserControl.enabled).toBe(true);
    expect(snapshot.permissions.pageSource.enabled).toBe(true);
    expect(snapshot.permissions.enhancedControl).toEqual({
      enabled: true,
      acknowledgedAt: 1_700_000_000_123,
    });
    expect(snapshot.permissions.pageExtensions).toEqual({
      enabled: true,
      acknowledgedAt: 1_700_000_000_123,
    });
  });

  it("never overwrites an existing settings record on reinstall or upgrade", async () => {
    const existing = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
    });
    const storage = memoryStorage({ [SETTINGS_STORAGE_KEY]: existing });
    const store = new SettingsStore(storage, async () => undefined);
    const checkUserScripts = vi.fn(async () => true);

    const result = await applyRecommendedInstallPermissions({
      storage,
      settingsStore: store,
      checkUserScripts,
    });

    expect(result).toEqual({ applied: false, userScriptsAvailable: false });
    expect(checkUserScripts).not.toHaveBeenCalled();
    const snapshot = await store.getSnapshot();
    expect(snapshot.permissions.browserControl.enabled).toBe(false);
    expect(snapshot.permissions.pageSource.enabled).toBe(false);
  });
});
