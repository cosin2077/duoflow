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
      tools: { list: vi.fn(), call: vi.fn() },
      http: { fetch: vi.fn(), fetchBatch: vi.fn() },
    });

    await expect(
      router.dispatch({ version: 1, id: "request_1", method: "health", params: {} }),
    ).resolves.toMatchObject({
      version: 1,
      id: "request_1",
      ok: true,
      value: {
        protocolVersion: 1,
        capabilities: { filesystem: 1, tts: 1, tools: 1, http: 1 },
      },
    });
  });

  it("routes HTTP fetch requests through the capability", async () => {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, text: "ok" }));
    const router = new CompanionRouter({ http: { fetch, fetchBatch: vi.fn() } });

    await expect(
      router.dispatch({
        version: 1,
        id: "request_1",
        method: "http.fetch",
        params: { url: "https://example.test/data", maxBytes: 1024 },
      }),
    ).resolves.toMatchObject({ ok: true, value: { text: "ok" } });
    expect(fetch).toHaveBeenCalledWith(
      { url: "https://example.test/data", maxBytes: 1024 },
      expect.any(AbortSignal),
    );
  });

  it("routes dynamically declared tools through the tools capability", async () => {
    const list = vi.fn(async () => [{ name: "workspace_summary" }]);
    const call = vi.fn(async () => ({ observation: "done" }));
    const router = new CompanionRouter({ tools: { list, call } });

    await expect(
      router.dispatch({ version: 1, id: "request_1", method: "tools.list", params: {} }),
    ).resolves.toMatchObject({ ok: true, value: [{ name: "workspace_summary" }] });
    await expect(
      router.dispatch({
        version: 1,
        id: "request_2",
        method: "tools.call",
        params: { name: "workspace_summary", arguments: { depth: 2 } },
      }),
    ).resolves.toMatchObject({ ok: true, value: { observation: "done" } });
    expect(list).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith(
      { name: "workspace_summary", arguments: { depth: 2 } },
      expect.any(AbortSignal),
    );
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
    expect(read).toHaveBeenCalledWith(
      {
        rootId: "workspace",
        path: "../outside",
        encoding: "utf8",
      },
      expect.any(AbortSignal),
    );
  });

  it("aborts a specific in-flight native request", async () => {
    let markStarted: (signal: AbortSignal) => void = () => undefined;
    const started = new Promise<AbortSignal>((resolve) => {
      markStarted = resolve;
    });
    const router = new CompanionRouter({
      tools: {
        list: vi.fn(),
        call: vi.fn(async (_input, signal) => {
          if (!signal) throw new Error("signal missing");
          markStarted(signal);
          await new Promise<void>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          );
        }),
      },
    });
    const active = router.dispatch({
      version: 1,
      id: "request_slow",
      method: "tools.call",
      params: { name: "workspace_summary", arguments: {} },
    });
    await started;

    await expect(
      router.dispatch({
        version: 1,
        id: "request_cancel",
        method: "cancel",
        params: { requestId: "request_slow" },
      }),
    ).resolves.toMatchObject({ ok: true, value: { cancelled: true } });
    await expect(active).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
  });

  it("validates backup params in the router like every other method", async () => {
    const save = vi.fn(async () => ({ bytes: 1 }));
    const load = vi.fn(async () => ({ data: "YQ==", bytes: 1 }));
    const router = new CompanionRouter({ backup: { save, load } });

    await expect(
      router.dispatch({
        version: 1,
        id: "request_1",
        method: "backup.save",
        params: { name: "../escape", data: "YQ==" },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(save).not.toHaveBeenCalled();

    await expect(
      router.dispatch({
        version: 1,
        id: "request_2",
        method: "backup.load",
        params: { name: "state.webassist" },
      }),
    ).resolves.toMatchObject({ ok: true, value: { data: "YQ==" } });
    expect(load).toHaveBeenCalledWith({ name: "state.webassist" }, expect.any(AbortSignal));
  });
});
