import { describe, expect, it } from "vitest";

import { assertBrowserFetchUrl, assertPublicUrl } from "./url-policy";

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

  it("allows a hostname for policies that do not issue a direct browser request", () => {
    expect(assertPublicUrl("https://example.test/resource").hostname).toBe("example.test");
    expect(assertPublicUrl("http://example.test/resource").hostname).toBe("example.test");
  });

  it("rejects hostnames for direct browser fetches because DNS cannot be pinned", () => {
    expect(() => assertBrowserFetchUrl("https://example.test/resource")).toThrowError(
      expect.objectContaining({ code: "PERMISSION_DENIED" }),
    );
    expect(assertBrowserFetchUrl("https://8.8.8.8/resource").hostname).toBe("8.8.8.8");
  });
});
