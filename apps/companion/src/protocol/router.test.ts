import { describe, expect, it, vi } from "vitest";

import { CompanionRouter } from "./router.js";

describe("CompanionRouter", () => {
  it("advertises exact capability versions", async () => {
    const router = new CompanionRouter({
      filesystem: {
        read: vi.fn(),
        write: vi.fn(),
        list: vi.fn(),
      },
      tts: { speak: vi.fn() },
    });

    await expect(
      router.dispatch({ version: 1, id: "request_1", method: "health", params: {} }),
    ).resolves.toMatchObject({
      version: 1,
      id: "request_1",
      ok: true,
      value: {
        protocolVersion: 1,
        capabilities: { filesystem: 1, tts: 1 },
      },
    });
  });

  it("rejects an invalid message without invoking a capability", async () => {
    const read = vi.fn();
    const router = new CompanionRouter({ filesystem: { read, write: vi.fn(), list: vi.fn() } });

    await expect(
      router.dispatch({ version: 2, id: "request_1", method: "filesystem.read", params: {} }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(read).not.toHaveBeenCalled();
  });

  it("validates filesystem parameters before dispatch", async () => {
    const read = vi.fn();
    const router = new CompanionRouter({ filesystem: { read, write: vi.fn(), list: vi.fn() } });

    await expect(
      router.dispatch({
        version: 1,
        id: "request_1",
        method: "filesystem.read",
        params: { rootId: "workspace", path: "../outside", encoding: "utf8" },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(read).toHaveBeenCalledWith({
      rootId: "workspace",
      path: "../outside",
      encoding: "utf8",
    });
  });
});
