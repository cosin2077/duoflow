import { ShortcutSettingsSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chromeExtensionSource } from "./source";

afterEach(() => vi.unstubAllGlobals());
describe("system readiness response", () => {
  it("accepts the real pointer pace field without discarding the persisted usage setting", async () => {
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (request: { id: string }) => ({
          version: 1,
          id: request.id,
          ok: true,
          value: {
            providerConfigured: true,
            historyDisplayMode: "context",
            showUsageStats: true,
            agentOperationPointerPace: "demo",
            maxTurns: 2000,
            contextWindow: 1000000,
            shortcuts: ShortcutSettingsSchema.parse({}),
          },
        }),
      },
    });
    await expect(chromeExtensionSource.readiness()).resolves.toMatchObject({
      showUsageStats: true,
      agentOperationPointerPace: "demo",
    });
  });
});
