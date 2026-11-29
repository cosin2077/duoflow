import { describe, expect, it, vi } from "vitest";

import { assertBrowserFetchUrl, assertPublicUrl, fetchBrowserPublicUrl } from "./url-policy";

describe("public URL policy", () => {
  it.each([
    "http://localhost./",
    "http://0.0.0.0/",
    "http://127.1/",
    "http://0x7f000001/",
    "http://100.64.0.1/",
    "http://192.0.2.1/",
    "http://224.0.0.1/",
    "http://[::]/",
    "http://[fe80::1]/",
    "http://[ff02::1]/",
    "http://[::ffff:8.8.8.8]/",
    "http://[3fff::1]/",
  ])("rejects non-public or mapped IP address %s", (url) => {
    expect(() => assertPublicUrl(url)).toThrowError(
      expect.objectContaining({ code: "PERMISSION_DENIED" }),
    );
  });

  it.each(["http://8.8.8.8/resource", "https://[2606:4700:4700::1111]/resource"])(
    "allows globally routable IP address %s",
    (url) => {
      expect(assertPublicUrl(url).toString()).toBe(url);
    },
  );

  it("allows public hostnames and IP addresses for direct browser fetches", () => {
    expect(assertPublicUrl("https://example.test/resource").hostname).toBe("example.test");
    expect(assertPublicUrl("http://example.test/resource").hostname).toBe("example.test");
    expect(assertBrowserFetchUrl("https://example.test/resource").hostname).toBe("example.test");
    expect(assertBrowserFetchUrl("https://8.8.8.8/resource").hostname).toBe("8.8.8.8");
    expect(() => assertBrowserFetchUrl("http://127.0.0.1/private")).toThrowError(
      expect.objectContaining({ code: "PERMISSION_DENIED" }),
    );
  });

  it("follows public redirects and rejects redirects landing on private targets", async () => {
    const publicRedirect = Object.defineProperty(new Response("ok"), "url", {
      value: "https://cdn.example.test/final",
    });
    const okFetcher = vi.fn(async () => publicRedirect);
    await expect(
      fetchBrowserPublicUrl(okFetcher as typeof fetch, "https://example.test/start"),
    ).resolves.toMatchObject({ url: new URL("https://cdn.example.test/final") });

    const privateRedirect = Object.defineProperty(new Response("secret"), "url", {
      value: "http://127.0.0.1/admin",
    });
    const privateFetcher = vi.fn(async () => privateRedirect);
    await expect(
      fetchBrowserPublicUrl(privateFetcher as typeof fetch, "https://example.test/start"),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});
