import { afterEach, describe, expect, it, vi } from "vitest";

import { ChromeDebuggerAdapter } from "./client";

describe("ChromeDebuggerAdapter", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("attaches with Chrome's supported stable protocol version", async () => {
    const attach = vi.fn(async () => undefined);
    vi.stubGlobal("chrome", {
      debugger: {
        attach,
        onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
        onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });

    await new ChromeDebuggerAdapter().attach({ tabId: 7 });

    expect(attach).toHaveBeenCalledWith({ tabId: 7 }, "1.3");
  });
});
