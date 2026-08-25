import { describe, expect, it, vi } from "vitest";

import { ServerHttpFetcher } from "./http-fetch";

function service(fetchImpl = vi.fn<typeof fetch>()) {
  return new ServerHttpFetcher({
    resolveHost: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }] as const),
    fetch: fetchImpl,
  });
}

describe("Server HTTP fetch", () => {
  it("fetches bounded public text without following redirects", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response("hello", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );

    await expect(service(fetchImpl).fetch({ url: "https://example.test/data" })).resolves.toEqual({
      ok: true,
      status: 200,
      url: "https://example.test/data",
      contentType: "text/plain",
      content: "hello",
      bytes: 5,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("https://example.test/data"),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("rejects private targets and redirects", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("", { status: 302 }));
    const fetcher = service(fetchImpl);

    await expect(fetcher.fetch({ url: "http://127.0.0.1/private" })).rejects.toThrow("私网");
    await expect(fetcher.fetch({ url: "https://example.test/redirect" })).rejects.toThrow("重定向");
  });

  it("rejects mapped, shared, benchmark, documentation, multicast, and reserved addresses", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const fetcher = service(fetchImpl);
    const urls = [
      "http://[::ffff:7f00:1]/",
      "http://100.64.0.1/",
      "http://198.18.0.1/",
      "http://192.0.2.1/",
      "http://224.0.0.1/",
      "http://240.0.0.1/",
    ];

    for (const url of urls) {
      await expect(fetcher.fetch({ url })).rejects.toThrow("私网");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("pins the actual connection to the validated DNS address", async () => {
    const unpinnedFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("unpinned fetch used");
    });
    const requestPinned = vi.fn(async () => ({
      status: 200,
      headers: new Headers({ "content-type": "text/plain" }),
      bytes: new TextEncoder().encode("pinned"),
    }));
    const fetcher = new ServerHttpFetcher({
      resolveHost: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }] as const),
      fetch: unpinnedFetch,
      requestPinned,
    } as ConstructorParameters<typeof ServerHttpFetcher>[0] & {
      requestPinned: typeof requestPinned;
    });

    await expect(fetcher.fetch({ url: "https://example.test/data" })).resolves.toMatchObject({
      ok: true,
      content: "pinned",
    });
    expect(requestPinned).toHaveBeenCalledWith(
      new URL("https://example.test/data"),
      "93.184.216.34",
      4,
      200 * 1024,
    );
    expect(unpinnedFetch).not.toHaveBeenCalled();
  });

  it("returns one result per URL in a bounded batch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes("bad")) return new Response("", { status: 302 });
      return new Response("ok");
    });

    await expect(
      service(fetchImpl).fetchBatch({
        urls: ["https://example.test/good", "https://example.test/bad"],
      }),
    ).resolves.toMatchObject({
      ok: true,
      count: 2,
      results: [
        { ok: true, content: "ok" },
        { ok: false, error: expect.stringContaining("重定向") },
      ],
    });
  });

  it("limits a fetch batch to five concurrent requests", async () => {
    let active = 0;
    let maximum = 0;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return new Response("ok");
    });

    await service(fetchImpl).fetchBatch({
      urls: Array.from({ length: 8 }, (_, index) => `https://example.test/${index}`),
    });

    expect(maximum).toBe(5);
  });
});
