import { describe, expect, it } from "vitest";
import { pageIdentity } from "./target-identity";

describe("pageIdentity", () => {
  it("ignores the hash and keeps the same origin and path identical", () => {
    expect(pageIdentity("https://example.test/a/b#intro")).toBe(
      pageIdentity("https://example.test/a/b#other"),
    );
    expect(pageIdentity("https://example.test/a/b")).toBe("https://example.test/a/b");
  });

  it("separates a new path, host, or scheme", () => {
    expect(pageIdentity("https://example.test/a")).not.toBe(pageIdentity("https://example.test/b"));
    expect(pageIdentity("https://example.test/a")).not.toBe(pageIdentity("https://news.test/a"));
    expect(pageIdentity("https://example.test/a")).not.toBe(pageIdentity("http://example.test/a"));
  });

  it("treats a query-only change as the same page", () => {
    // WP1b spec: the confirmed target is origin + path, so results-paging URLs do not re-confirm.
    expect(pageIdentity("https://example.test/search?q=a")).toBe(
      pageIdentity("https://example.test/search?q=b"),
    );
  });

  it("keeps distinct browser-internal pages apart", () => {
    expect(pageIdentity("chrome://extensions/")).toBe("chrome://extensions/");
    expect(pageIdentity("chrome://extensions/")).not.toBe(pageIdentity("chrome://settings/"));
  });

  it("returns undefined for missing or unparsable addresses", () => {
    expect(pageIdentity(undefined)).toBeUndefined();
    expect(pageIdentity("")).toBeUndefined();
    expect(pageIdentity("not a url")).toBeUndefined();
  });
});
