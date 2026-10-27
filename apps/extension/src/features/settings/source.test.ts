import { describe, expect, it, vi } from "vitest";

import { chromeSettingsSource } from "./source";

describe("chromeSettingsSource", () => {
  it("checks the live User Scripts API instead of only testing its presence", async () => {
    const getScripts = vi.fn().mockRejectedValue(new Error("Access revoked"));
    vi.stubGlobal("chrome", { userScripts: { getScripts } });
    try {
      expect(
        (await chromeSettingsSource.loadPermissionAvailability?.())?.enhancedControl,
      ).toMatchObject({ available: false });
      getScripts.mockResolvedValue([]);
      expect(
        (await chromeSettingsSource.loadPermissionAvailability?.())?.enhancedControl,
      ).toMatchObject({ available: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("treats settings subscriptions as unavailable outside Chrome extension contexts", () => {
    expect(() => {
      const unsubscribe = chromeSettingsSource.subscribe?.(() => undefined);
      unsubscribe?.();
    }).not.toThrow();
  });
});
