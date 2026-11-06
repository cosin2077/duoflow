import { afterEach, describe, expect, it, vi } from "vitest";
import { createMagnetIndexFetcher } from "./magnet-fetch";
import { ServerHttpError } from "./types";

const settings = {
  url: "http://127.0.0.1:8787/web-assist",
  authMode: "token" as const,
  token: "synthetic-token",
  username: "",
  password: "",
};
const good = { ok: true, status: 200, content: "<main>Fixture index</main>", truncated: false };
const signal = () => new AbortController().signal;
afterEach(() => vi.useRealTimers());

describe("magnet index Server adapter", () => {
  it("uses the configured Server and a bounded fetch, retaining the exact cancellation signal", async () => {
    const json = vi.fn(async () => good);
    const get = vi.fn(async () => settings);
    const inputSignal = signal();
    expect(
      await createMagnetIndexFetcher(get, { json })(
        "https://example.test/search?q=fixture",
        inputSignal,
      ),
    ).toBe(good.content);
    expect(json).toHaveBeenCalledExactlyOnceWith(
      settings,
      "/fetch",
      { url: "https://example.test/search?q=fixture", max_bytes: 2 * 1024 * 1024 },
      inputSignal,
      { timeoutMs: 16_000 },
    );
  });
  it.each([301, 404, 502])(
    "does not interpret HTTP %i error pages as successful results",
    async (status) => {
      const json = vi.fn(async () => ({ ...good, status }));
      await expect(
        createMagnetIndexFetcher(async () => settings, { json })("https://example.test/", signal()),
      ).rejects.toMatchObject({
        code: "PROVIDER_ERROR",
        message: expect.stringContaining(String(status)),
      });
      expect(json).toHaveBeenCalledOnce();
    },
  );
  it("refuses truncated HTML rather than declaring a complete result set", async () => {
    const json = vi.fn(async () => ({ ...good, truncated: true }));
    await expect(
      createMagnetIndexFetcher(async () => settings, { json })("https://example.test/", signal()),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", message: expect.stringContaining("完整") });
  });
  it.each([
    {},
    { ok: false, error: "policy denied" },
    { ...good, content: 42 },
    { ...good, truncated: undefined },
  ])("rejects malformed or failed responses without retrying the body", async (value) => {
    const json = vi.fn(async () => value);
    await expect(
      createMagnetIndexFetcher(async () => settings, { json })("https://example.test/", signal()),
    ).rejects.toThrow();
    expect(json).toHaveBeenCalledOnce();
  });
  it("rejects missing configuration before network and reads a fresh connection on a new invocation", async () => {
    const json = vi.fn(async () => good);
    let configured = false;
    const get = async () => (configured ? settings : { ...settings, url: "" });
    const fetchIndex = createMagnetIndexFetcher(get, { json });
    await expect(fetchIndex("https://example.test/", signal())).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
    expect(json).not.toHaveBeenCalled();
    configured = true;
    expect(await fetchIndex("https://example.test/", signal())).toBe(good.content);
  });
  it.each([401, 403, 400, 503])(
    "does not retry conclusive Server HTTP %i failures",
    async (status) => {
      const json = vi.fn(async () => {
        throw new ServerHttpError(status);
      });
      await expect(
        createMagnetIndexFetcher(async () => settings, { json })("https://example.test/", signal()),
      ).rejects.toBeInstanceOf(ServerHttpError);
      expect(json).toHaveBeenCalledOnce();
    },
  );
  it("retries transport errors twice with 1s/2s backoff and then recovers", async () => {
    vi.useFakeTimers();
    const json = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("connection reset"))
      .mockRejectedValueOnce(new TypeError("connection reset"))
      .mockResolvedValue(good);
    const pending = createMagnetIndexFetcher(async () => settings, { json })(
      "https://example.test/",
      signal(),
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(json).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(json).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBe(good.content);
    expect(json).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("stops a retry delay on cancellation and permits a fresh request", async () => {
    vi.useFakeTimers();
    const json = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("connection reset"))
      .mockResolvedValue(good);
    const controller = new AbortController();
    const fetchIndex = createMagnetIndexFetcher(async () => settings, { json });
    const pending = fetchIndex("https://example.test/", controller.signal);
    const failure = expect(pending).rejects.toThrow("Fixture stopped");
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error("Fixture stopped"));
    await failure;
    expect(json).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(await fetchIndex("https://example.test/", signal())).toBe(good.content);
  });
  it("bounds three transport failures and recovers on a new invocation", async () => {
    vi.useFakeTimers();
    const failure = new TypeError("Fixture connection reset");
    const json = vi.fn().mockRejectedValue(failure);
    const fetchIndex = createMagnetIndexFetcher(async () => settings, { json });
    const outcome = fetchIndex("https://example.test/", signal()).catch((error) => error);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await outcome).toBe(failure);
    expect(json).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    json.mockResolvedValue(good);
    expect(await fetchIndex("https://example.test/", signal())).toBe(good.content);
    expect(json).toHaveBeenCalledTimes(4);
  });
  it("does not send after cancellation during asynchronous configuration loading", async () => {
    const controller = new AbortController();
    const json = vi.fn(async () => good);
    const get = async () => {
      controller.abort(new Error("Configuration stopped"));
      return settings;
    };
    await expect(
      createMagnetIndexFetcher(get, { json })("https://example.test/", controller.signal),
    ).rejects.toThrow("Configuration stopped");
    expect(json).not.toHaveBeenCalled();
  });
});
