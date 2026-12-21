import { PRODUCT_NAME } from "@duoflow/brand";
import { SettingsSnapshotSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import {
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  type TrustedStorageArea,
} from "../../platform/storage/settings";
import {
  DEFAULT_LEGACY_CLIENT_NAME,
  detectClientPlatformTag,
  ensurePersistentClientName,
  generateRandomClientSuffix,
  generateUniqueClientName,
  isGenericDefaultClientName,
} from "./client-name";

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

describe("remote-control client-name", () => {
  it("recognizes empty and legacy default client names as generic", () => {
    expect(isGenericDefaultClientName(undefined)).toBe(true);
    expect(isGenericDefaultClientName("")).toBe(true);
    expect(isGenericDefaultClientName("   ")).toBe(true);
    expect(isGenericDefaultClientName(DEFAULT_LEGACY_CLIENT_NAME)).toBe(true);
    expect(isGenericDefaultClientName(`  ${PRODUCT_NAME.toLowerCase()} browser  `)).toBe(true);
    expect(isGenericDefaultClientName(`${PRODUCT_NAME} Browser · Mac-7k3m`)).toBe(false);
    expect(isGenericDefaultClientName("Office Chrome")).toBe(false);
  });

  it("detects concise platform labels from user agent strings", () => {
    expect(
      detectClientPlatformTag(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/135.0.0.0",
      ),
    ).toBe("Mac");
    expect(
      detectClientPlatformTag("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0"),
    ).toBe("Win");
    expect(detectClientPlatformTag("Mozilla/5.0 (X11; Linux x86_64) Chrome/135.0.0.0")).toBe(
      "Linux",
    );
    expect(detectClientPlatformTag("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/135.0")).toBe(
      "CrOS",
    );
    expect(detectClientPlatformTag("CustomAgent/1.0")).toBeUndefined();
  });

  it("generates unambiguous random suffixes and unique names", () => {
    const suffix = generateRandomClientSuffix(4, new Uint8Array([0, 1, 2, 3]));
    expect(suffix).toBe("2345");
    expect(suffix).not.toMatch(/[01ilo]/);

    const macName = generateUniqueClientName({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      randomBytes: new Uint8Array([10, 11, 12, 13]),
    });
    expect(macName).toBe(`${PRODUCT_NAME} Browser · Mac-cdef`);

    const genericPlatformName = generateUniqueClientName({
      userAgent: "UnknownAgent",
      randomBytes: new Uint8Array([0, 1, 2, 3]),
    });
    expect(genericPlatformName).toBe(`${PRODUCT_NAME} Browser · 2345`);

    const regenerated = generateUniqueClientName({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      previousName: macName,
    });
    expect(regenerated).not.toBe(macName);
    expect(regenerated).toMatch(new RegExp(`^${PRODUCT_NAME} Browser · Mac-[2-9a-hjkmnp-z]{4,5}$`));
  });

  it("persists a randomized name once for legacy defaults and keeps it across restarts", async () => {
    const legacy = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
    const storage = memoryStorage({ [SETTINGS_STORAGE_KEY]: legacy });
    const store = new SettingsStore(storage);

    const first = await ensurePersistentClientName(store, {
      storage,
      onlyIfSettingsExist: true,
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    });
    expect(first.updated).toBe(true);
    expect(first.clientName).toMatch(
      new RegExp(`^${PRODUCT_NAME} Browser · Linux-[2-9a-hjkmnp-z]{4}$`),
    );

    const persisted = await store.getSnapshot();
    expect(persisted.permissions.remoteControl.clientName).toBe(first.clientName);

    const second = await ensurePersistentClientName(store, {
      storage,
      onlyIfSettingsExist: true,
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    });
    expect(second).toEqual({ updated: false, clientName: first.clientName });
  });

  it("never overwrites user-customized or managed client names", async () => {
    const custom = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        remoteControl: { enabled: true, acknowledgedAt: 1000, clientName: "Lab Work Mac" },
      },
    });
    const storage = memoryStorage({ [SETTINGS_STORAGE_KEY]: custom });
    const store = new SettingsStore(storage);

    const result = await ensurePersistentClientName(store);
    expect(result).toEqual({ updated: false, clientName: "Lab Work Mac" });
    expect((await store.getSnapshot()).permissions.remoteControl.clientName).toBe("Lab Work Mac");
  });

  it("skips creating settings.v1 prematurely when onlyIfSettingsExist is true", async () => {
    const storage = memoryStorage();
    const store = new SettingsStore(storage);

    const result = await ensurePersistentClientName(store, {
      storage,
      onlyIfSettingsExist: true,
    });
    expect(result).toEqual({ updated: false, clientName: "" });
    expect(await storage.get(SETTINGS_STORAGE_KEY)).toEqual({});
  });
});
