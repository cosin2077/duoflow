import { afterEach, describe, expect, it, vi } from "vitest";
import { ChromeDebuggerAdapter } from "./client";

describe("Chrome debugger attachment ownership after Worker restart", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses a new attachment without probing an existing session", async () => {
    const debuggerApi = {
      attach: vi.fn(async () => undefined),
      sendCommand: vi.fn(),
      detach: vi.fn(),
    };
    vi.stubGlobal("chrome", { debugger: debuggerApi });
    await new ChromeDebuggerAdapter().attach({ tabId: 7 });
    expect(debuggerApi.attach).toHaveBeenCalledWith({ tabId: 7 }, "1.3");
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
    expect(debuggerApi.detach).not.toHaveBeenCalled();
  });
  it("reuses only a surviving session owned by this extension", async () => {
    const debuggerApi = {
      attach: vi.fn(async () => {
        throw new Error("Already attached");
      }),
      sendCommand: vi.fn(async () => ({ cssLayoutViewport: {} })),
      detach: vi.fn(),
    };
    vi.stubGlobal("chrome", { debugger: debuggerApi });
    await expect(new ChromeDebuggerAdapter().attach({ tabId: 7 })).resolves.toBeUndefined();
    expect(debuggerApi.attach).toHaveBeenCalledOnce();
    expect(debuggerApi.sendCommand).toHaveBeenCalledExactlyOnceWith(
      { tabId: 7 },
      "Page.getLayoutMetrics",
    );
    expect(debuggerApi.detach).not.toHaveBeenCalled();
  });
  it("preserves the attachment failure when another debugger owns the tab", async () => {
    const failure = new Error("Another debugger owns the tab");
    const debuggerApi = {
      attach: vi.fn(async () => {
        throw failure;
      }),
      sendCommand: vi.fn(async () => {
        throw new Error("Not attached by this extension");
      }),
      detach: vi.fn(),
    };
    vi.stubGlobal("chrome", { debugger: debuggerApi });
    await expect(new ChromeDebuggerAdapter().attach({ tabId: 7 })).rejects.toBe(failure);
    expect(debuggerApi.sendCommand).toHaveBeenCalledOnce();
    expect(debuggerApi.detach).not.toHaveBeenCalled();
  });
});
