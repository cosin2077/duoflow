import { ShortcutSettingsSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chromeExtensionSource } from "./source";

afterEach(() => vi.unstubAllGlobals());
describe("system readiness response", () => {
  it("saves content-page geometry through the document-bound public settings route", async () => {
    const sendMessage = vi.fn(async (request: { id: string }) => ({
      version: 1,
      id: request.id,
      ok: true,
      value: {},
    }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    await chromeExtensionSource.savePageLayout?.({ launcher: { x: 24, y: 32 } });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "settings.public.patch",
        params: { patch: { pageLayout: { launcher: { x: 24, y: 32 } } } },
      }),
    );
  });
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
            uiMode: "full",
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
