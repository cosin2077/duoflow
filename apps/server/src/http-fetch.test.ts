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
      truncated: false,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("https://example.test/data"),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("returns an exact byte-bounded prefix with an explicit truncation flag", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response("abcdefgh", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );

    await expect(
      service(fetchImpl).fetch({ url: "https://example.test/large", maxBytes: 4 }),
    ).resolves.toMatchObject({
      ok: true,
      content: "abcd",
      bytes: 4,
      truncated: true,
    });
  });

  it("follows at most five public redirects and revalidates every target", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const step = Number(url.searchParams.get("step") ?? "0");
      if (step < 5) {
        return new Response(null, {
          status: 302,
          headers: { location: `https://example.test/data?step=${step + 1}` },
        });
      }
      return new Response("done", { headers: { "content-type": "text/plain" } });
    });
    const resolveHost = vi.fn(async () => [{ address: "93.184.216.34", family: 4 }] as const);
    const fetcher = new ServerHttpFetcher({ resolveHost, fetch: fetchImpl });

    await expect(fetcher.fetch({ url: "https://example.test/data?step=0" })).resolves.toMatchObject(
      {
        ok: true,
        content: "done",
        truncated: false,
      },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(resolveHost).toHaveBeenCalledTimes(6);
  });

  it("rejects a redirect to a private target before issuing the redirected request", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        }),
    );
    const fetcher = service(fetchImpl);

    await expect(fetcher.fetch({ url: "https://example.test/redirect" })).rejects.toThrow(
      "禁止访问本机、私网或保留地址",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects a sixth redirect", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const step = Number(url.searchParams.get("step") ?? "0");
      return new Response(null, {
        status: 302,
        headers: { location: `https://example.test/data?step=${step + 1}` },
      });
    });

    await expect(
      service(fetchImpl).fetch({ url: "https://example.test/data?step=0" }),
    ).rejects.toThrow("重定向超过 5 次");
    expect(fetchImpl).toHaveBeenCalledTimes(6);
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
      "http://192.88.99.1/",
      "http://224.0.0.1/",
      "http://240.0.0.1/",
      "http://[100::1]/",
      "http://[100:0:0:1::1]/",
      "http://[64:ff9b:1::1]/",
      "http://[2001:2::1]/",
      "http://[3fff::1]/",
      "http://[4000::1]/",
      "http://[5f00::1]/",
      "http://[6000::1]/",
      "http://[fec0::1]/",
      "http://[fe00::1]/",
    ];

    for (const url of urls) {
      await expect(fetcher.fetch({ url })).rejects.toThrow("私网");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("allows ordinary and IANA-designated public IPv6 exceptions", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("public"));
    const fetcher = service(fetchImpl);

    for (const url of [
      "http://[2606:4700:4700::1111]/",
      "http://[2001:3::1]/",
      "http://[2001:20::1]/",
    ]) {
      await expect(fetcher.fetch({ url })).resolves.toMatchObject({
        ok: true,
        content: "public",
      });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("pins the actual connection to the validated DNS address", async () => {
    const unpinnedFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("unpinned fetch used");
    });
    const requestPinned = vi.fn(async () => ({
      status: 200,
      headers: new Headers({ "content-type": "text/plain" }),
      bytes: new TextEncoder().encode("pinned"),
      truncated: false,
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
      expect.any(AbortSignal),
    );
    expect(unpinnedFetch).not.toHaveBeenCalled();
  });

  it("aborts a continuously active pinned request at the absolute deadline", async () => {
    const response = {
      status: 200,
      headers: new Headers({ "content-type": "text/plain" }),
      bytes: new TextEncoder().encode("late"),
      truncated: false,
    };
    const requestPinned = vi.fn(
      (_url: URL, _address: string, _family: number, _maxBytes: number, signal?: AbortSignal) =>
        new Promise<typeof response>((resolve, reject) => {
          const completion = setTimeout(() => resolve(response), 80);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(completion);
              reject(signal.reason);
            },
            { once: true },
          );
        }),
    );
    const fetcher = new ServerHttpFetcher({
      resolveHost: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }] as const),
      requestPinned,
      requestTimeoutMs: 20,
    } as ConstructorParameters<typeof ServerHttpFetcher>[0] & {
      requestPinned: typeof requestPinned;
      requestTimeoutMs: number;
    });

    await expect(fetcher.fetch({ url: "https://example.test/drip" })).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });

  it("applies the absolute deadline while resolving the target hostname", async () => {
    const fetcher = new ServerHttpFetcher({
      resolveHost: vi.fn(
        () =>
          new Promise<ReadonlyArray<{ address: string; family: number }>>((resolve) => {
            setTimeout(() => resolve([{ address: "93.184.216.34", family: 4 }] as const), 80);
          }),
      ),
      requestPinned: vi.fn(async () => ({
        status: 200,
        headers: new Headers({ "content-type": "text/plain" }),
        bytes: new TextEncoder().encode("late"),
        truncated: false,
      })),
      requestTimeoutMs: 20,
    });

    await expect(fetcher.fetch({ url: "https://example.test/dns" })).rejects.toMatchObject({
      name: "TimeoutError",
    });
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
