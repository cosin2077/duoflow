import { RpcRequestSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { chromeExtensionSource } from "./source";

describe("chromeExtensionSource", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens a URL through a contract-valid extension RPC request", async () => {
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (input: unknown) => {
          const request = RpcRequestSchema.parse(input);
          return {
            version: 1,
            id: request.id,
            ok: true,
            value: { opened: true, tabId: 7 },
          };
        },
      },
    });

    await expect(chromeExtensionSource.openUrl?.("https://example.com/source")).resolves.toBe(
      undefined,
    );
  });
});
