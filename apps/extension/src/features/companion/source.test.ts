import { describe, expect, it, vi } from "vitest";

import { createChromeCompanionSource } from "./source";

describe("Chrome Companion source", () => {
  it("requests optional nativeMessaging access before negotiating health", async () => {
    const contains = vi.fn(async () => false);
    const request = vi.fn(async () => true);
    const health = vi.fn(async () => ({
      protocolVersion: 1 as const,
      hostVersion: "0.1.0",
      capabilities: { filesystem: 1 as const },
    }));
    const setHostName = vi.fn();
    const source = createChromeCompanionSource(
      { setHostName, health },
      { call: vi.fn() },
      { contains, request },
    );

    await expect(source.connect("com.example.companion")).resolves.toMatchObject({
      capabilities: { filesystem: 1 },
    });

    expect(setHostName).toHaveBeenCalledWith("com.example.companion");
    expect(contains).toHaveBeenCalledWith({ permissions: ["nativeMessaging"] });
    expect(request).toHaveBeenCalledWith({ permissions: ["nativeMessaging"] });
    expect(health).toHaveBeenCalledOnce();
  });

  it("does not contact a native host after the user rejects permission", async () => {
    const health = vi.fn();
    const source = createChromeCompanionSource(
      { setHostName: vi.fn(), health },
      { call: vi.fn() },
      { contains: vi.fn(async () => false), request: vi.fn(async () => false) },
    );

    await expect(source.connect()).rejects.toThrow("Native Messaging permission denied");
    expect(health).not.toHaveBeenCalled();
  });
});
