import { describe, expect, it, vi } from "vitest";

import {
  isHtmlDocumentContentType,
  normalizeDocumentContentType,
  probeHttpContentType,
  probeUnboundTabDocument,
  unboundTabDomainError,
} from "./tab-document-probe";

describe("tab-document-probe", () => {
  it("normalizes and classifies HTML vs non-HTML content types", () => {
    expect(normalizeDocumentContentType("Application/JSON; charset=utf-8")).toBe(
      "application/json",
    );
    expect(isHtmlDocumentContentType("text/html; charset=UTF-8")).toBe(true);
    expect(isHtmlDocumentContentType("application/xhtml+xml")).toBe(true);
    expect(isHtmlDocumentContentType("application/json")).toBe(false);
    expect(isHtmlDocumentContentType("text/plain")).toBe(false);
    expect(isHtmlDocumentContentType("")).toBe(false);
  });

  it("fast-fails as non_html when script probe reports application/json without issuing HEAD", async () => {
    const httpProbe = vi.fn(async () => "text/html");
    const outcome = await probeUnboundTabDocument({
      url: "https://orgs.sheerid.com/rest/v2/organization/search?name=UoPeople",
      probeScriptContentType: async () => ({ ok: true, contentType: "application/json" }),
      probeHttpContentType: httpProbe,
    });

    expect(outcome).toEqual({ kind: "non_html", contentType: "application/json" });
    expect(httpProbe).not.toHaveBeenCalled();

    const error = unboundTabDomainError(42, outcome as { kind: "non_html"; contentType: string });
    expect(error).toMatchObject({
      code: "UNSUPPORTED_PAGE",
      retryable: false,
    });
    expect(error.message).toContain("application/json");
    expect(error.message).toContain("fetch_url");
    expect(error.message).toContain("无需刷新重试");
  });

  it("falls back to HTTP HEAD content-type when script injection fails on a JSON/binary tab", async () => {
    const outcome = await probeUnboundTabDocument({
      url: "https://api.example.test/data.json",
      probeScriptContentType: async () => ({
        ok: false,
        errorMessage: "Frame with ID 0 cannot be scripted",
      }),
      probeHttpContentType: async () => "application/json; charset=utf-8",
    });

    expect(outcome).toEqual({ kind: "non_html", contentType: "application/json" });
  });

  it("classifies restricted browser pages as protected non-retryable targets", async () => {
    const outcome = await probeUnboundTabDocument({
      url: "https://chromewebstore.google.com/detail/example",
      probeScriptContentType: async () => ({
        ok: false,
        errorMessage: "The extensions gallery cannot be scripted.",
      }),
      probeHttpContentType: async () => "text/html",
    });

    expect(outcome).toMatchObject({ kind: "protected" });
    const error = unboundTabDomainError(7, outcome as Exclude<typeof outcome, { kind: "unknown" }>);
    expect(error).toMatchObject({
      code: "PROTECTED_TARGET",
      retryable: false,
    });
  });

  it("returns unknown for regular HTML pages so switch_tab can still wait briefly", async () => {
    const outcome = await probeUnboundTabDocument({
      url: "https://example.com/app",
      probeScriptContentType: async () => ({ ok: true, contentType: "text/html" }),
    });

    expect(outcome).toEqual({ kind: "unknown" });
  });

  it("probes HTTP HEAD content-type safely and returns empty string on failure", async () => {
    const fetchOk = vi.fn(
      async () =>
        new Response(null, {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
    ) as unknown as typeof fetch;
    await expect(
      probeHttpContentType("https://example.test/api", { fetchImpl: fetchOk }),
    ).resolves.toBe("application/json");

    const fetchFail = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(
      probeHttpContentType("https://example.test/api", { fetchImpl: fetchFail }),
    ).resolves.toBe("");
    await expect(probeHttpContentType("chrome://settings")).resolves.toBe("");
  });
});
