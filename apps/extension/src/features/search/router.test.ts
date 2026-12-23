// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeSearchSettings, type SearchSettings, switchSearchProvider } from "./config";
import { probeSearch, readHealth, SearchRouter } from "./router";

describe("SearchRouter", () => {
  const signal = new AbortController().signal;
  const query = { query: "sample" };
  let settings: SearchSettings;
  const fetch = vi.fn<typeof globalThis.fetch>();
  const router = new SearchRouter(async () => settings);
  const success = () =>
    Response.json({
      results: [{ title: "result", url: "https://example.test", summary: "summary" }],
    });
  beforeEach(() => {
    settings = {
      provider: "anysearch",
      apiKey: "fake-first",
      endpoint: "",
      apiKeys: { deepseek: "fake-second" },
      fallbackProviders: ["deepseek"],
    };
    const data: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async () => data,
          set: async (values: object) => Object.assign(data, values),
        },
      },
    });
    vi.stubGlobal("fetch", fetch.mockReset());
  });
  afterEach(() => vi.unstubAllGlobals());
  it("requires opt-in and does not expose upstream messages", async () => {
    fetch.mockResolvedValueOnce(Response.json({ code: "account_disabled", message: "fake-first" }));
    await expect(router.search(query, signal)).rejects.toMatchObject({
      message: "Search failed · anysearch:disabled",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("skips a disabled provider until explicit healthy probe, preserving key ownership", async () => {
    settings.fallbackEnabled = true;
    fetch
      .mockResolvedValueOnce(Response.json({ error: { code: "account_disabled" } }))
      .mockImplementation(async () => success());
    const result = await router.search(query, signal);
    expect(result.text).toContain("anysearch:disabled");
    expect(result.provider).toBe("deepseek");
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("authorization")).toBe(
      "Bearer fake-second",
    );
    expect((await router.search(query, signal)).text).toContain("cooldown");
    expect(fetch).toHaveBeenCalledTimes(3);
    fetch.mockResolvedValueOnce(Response.json({ data: { results: [] } }));
    expect((await probeSearch(settings, "anysearch", signal)).failure).toBeUndefined();
    expect((await readHealth(settings, "anysearch"))?.lastSuccess).toBeTruthy();
  });
  it("reads a saved provider credential even when the active mirror is empty", async () => {
    settings.provider = "deepseek";
    settings.apiKey = "";
    fetch.mockResolvedValueOnce(success());
    expect((await router.search(query, signal)).provider).toBe("deepseek");
    expect(fetch.mock.calls[0]?.[0]).toBe("https://api.deepseek.com/v1/tools/search");
  });
  it("dispatches concurrently, honors counts and retains successful results in input order", async () => {
    settings = switchSearchProvider(settings, "deepseek");
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    fetch
      .mockImplementationOnce(async () => {
        await wait;
        return success();
      })
      .mockImplementationOnce(async () => {
        release();
        return new Response("", { status: 429 });
      });
    const result = await router.batchSearch(
      { queries: [{ query: "one", maxResults: 2 }, { query: "two" }] },
      signal,
    );
    expect(result.text).toMatch(/one[\s\S]+result[\s\S]+two[\s\S]+limited/);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).count).toBe(2);
  });
  it("never tries a backup after cancellation", async () => {
    const controller = new AbortController();
    settings.fallbackEnabled = true;
    fetch.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error();
    });
    await expect(router.search(query, controller.signal)).rejects.toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("keeps endpoints separate across switch and merge", () => {
    const first: SearchSettings = {
      provider: "searxng",
      apiKey: "first",
      endpoint: "https://private.example",
      apiKeys: { deepseek: "second" },
    };
    const next = switchSearchProvider(first, "deepseek");
    expect(next.endpoint).toBe("");
    expect(switchSearchProvider(next, "searxng").endpoint).toBe(first.endpoint);
    expect(
      mergeSearchSettings(first, { provider: "deepseek", apiKey: "", endpoint: "" }),
    ).toMatchObject({ apiKey: "second", endpoint: "" });
  });
  it("uses only the opted-in capable fallback for extraction", async () => {
    settings = { ...settings, provider: "brave", fallbackEnabled: true };
    fetch.mockResolvedValueOnce(Response.json({ content: "article" }));
    await router.extract({ url: "https://example.test" }, signal);
    expect(fetch.mock.calls[0]?.[0]).toBe("https://api.deepseek.com/v1/tools/fetch");
  });

  it("does not copy local keys to an incoming address without matching credentials", () => {
    const local: SearchSettings = {
      provider: "deepseek",
      apiKey: "local",
      endpoint: "https://first.example/search",
    };
    const merged = mergeSearchSettings(local, {
      provider: "deepseek",
      apiKey: "",
      endpoint: "https://other.example/search",
    });
    expect(merged.endpoint).toBe(local.endpoint);
  });
  it("isolates 429 cooldown and uses the next provider without retrying quota errors", async () => {
    settings = {
      ...settings,
      provider: "deepseek",
      apiKey: "first",
      apiKeys: { tavily: "backup" },
      fallbackEnabled: true,
      fallbackProviders: ["tavily"],
    };
    fetch
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockImplementation(async () => success());
    expect((await router.search(query, signal)).text).toContain("deepseek:limited");
    expect((await router.search(query, signal)).provider).toBe("tavily");
    expect(fetch).toHaveBeenCalledTimes(3);
    settings.apiKey = "replacement";
    expect((await router.search(query, signal)).provider).toBe("deepseek");
  });
  it("rotates a disabled AnySearch key even on HTTP 200", async () => {
    settings.apiKey = "first,second";
    fetch
      .mockResolvedValueOnce(Response.json({ code: "account_disabled" }))
      .mockResolvedValueOnce(Response.json({ data: { results: [] } }));
    expect((await router.search(query, signal)).text).toContain("key #2");
    fetch.mockResolvedValueOnce(Response.json({ data: { results: [] } }));
    expect((await router.search(query, signal)).text).toContain("key #2");
    expect(new Headers(fetch.mock.calls[2]?.[1]?.headers).get("authorization")).toBe(
      "Bearer second",
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("rejects malformed success bodies and never passes through credentialed URL errors", async () => {
    settings = switchSearchProvider(settings, "deepseek");
    fetch.mockResolvedValueOnce(Response.json({ message: "bad" }));
    await expect(router.search(query, signal)).rejects.toMatchObject({
      message: "Search failed · deepseek:unavailable",
    });
    settings.endpoint = "https://user:pass@invalid.test";
    await expect(router.search(query, signal)).rejects.toMatchObject({
      message: "Search failed · deepseek:configuration",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
