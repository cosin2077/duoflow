import { describe, expect, it, vi } from "vitest";

import { fetchSameOriginSourceMap } from "./source-map-fetch";

function response(body: string, headers?: HeadersInit): Response {
  return new Response(body, { status: 200, ...(headers === undefined ? {} : { headers }) });
}

describe("fetchSameOriginSourceMap", () => {
  it("fetches same-origin maps without credentials or redirects and enforces the byte limit", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      response('{"version":3}', { "content-type": "application/json" }),
    );

    await expect(
      fetchSameOriginSourceMap(
        "https://example.test/app.js.map",
        "https://example.test/app.js",
        undefined,
        fetcher,
      ),
    ).resolves.toBe('{"version":3}');
    expect(fetcher).toHaveBeenCalledWith(
      "https://example.test/app.js.map",
      expect.objectContaining({
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      }),
    );

    const oversized = vi.fn(async () => response("x".repeat(16 * 1024 * 1024 + 1)));
    await expect(
      fetchSameOriginSourceMap(
        "https://example.test/app.js.map",
        "https://example.test/app.js",
        undefined,
        oversized,
      ),
    ).rejects.toThrow("resource_too_large");
  });

  it("does not request a cross-origin or redirected map", async () => {
    const fetcher = vi.fn(async () => response("map"));
    await expect(
      fetchSameOriginSourceMap(
        "https://cdn.example.test/app.js.map",
        "https://example.test/app.js",
        undefined,
        fetcher,
      ),
    ).rejects.toThrow("source_map_not_same_origin");
    expect(fetcher).not.toHaveBeenCalled();

    const redirected = vi.fn(async () => new Response(null, { status: 302 }));
    await expect(
      fetchSameOriginSourceMap(
        "https://example.test/app.js.map",
        "https://example.test/app.js",
        undefined,
        redirected,
      ),
    ).rejects.toThrow("source_map_http_302");
  });
});
