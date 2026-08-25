import { describe, expect, it, vi } from "vitest";

import { AnySearchProvider, DynamicAnySearchProvider } from "./anysearch";
import { HttpMcpConnector } from "./http-mcp";

function mcpText(text: string): Response {
  return Response.json({
    jsonrpc: "2.0",
    id: "request-1",
    result: { content: [{ type: "text", text }] },
  });
}

describe("AnySearchProvider", () => {
  it("accepts the news vertical declared by the latest web-assist tool contract", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => mcpText("ok"));
    const provider = new AnySearchProvider({ fetch });

    await expect(
      provider.search({ query: "Chrome releases", domain: "news" }, new AbortController().signal),
    ).resolves.toMatchObject({ provider: "anysearch", tool: "search" });
  });

  it("reloads the trusted API key for each search request", async () => {
    let apiKey = "first-secret";
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ data: { results: [] } }),
    );
    const provider = new DynamicAnySearchProvider({
      loadApiKey: async () => apiKey,
      fetch,
    });

    await provider.search({ query: "first" }, new AbortController().signal);
    apiKey = "second-secret";
    await provider.search({ query: "second" }, new AbortController().signal);

    expect(
      fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization")),
    ).toEqual(["Bearer first-secret", "Bearer second-secret"]);
  });

  it("uses the latest AnySearch REST search contract when an API key is configured", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({
        data: {
          results: [
            { title: "Chrome Extensions", url: "https://example.com", snippet: "Manifest V3" },
          ],
        },
      }),
    );
    const provider = new AnySearchProvider({ apiKey: "search-secret", fetch });

    await expect(
      provider.search(
        {
          query: "Chrome extension",
          domain: "security",
          subDomain: "cve",
          subDomainParams: { cve_id: "CVE-2026-0001" },
          contentTypes: ["news", "video"],
          freshness: "week",
          maxResults: 5,
        },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ provider: "anysearch", tool: "search" });

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.anysearch.com/v1/search");
    expect(init?.headers).toMatchObject({ authorization: "Bearer search-secret" });
    expect(JSON.parse(String(init?.body))).toEqual({
      query: "Chrome extension",
      max_results: 5,
      domain: "security",
      sub_domain: "cve",
      sub_domain_params: { cve_id: "CVE-2026-0001" },
      content_types: ["news", "video"],
      freshness: "week",
    });
  });

  it("uses the MCP search fallback when no REST API key is configured", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => mcpText("# Search results"));
    const provider = new AnySearchProvider({ fetch });

    await expect(
      provider.search({ query: "Chrome extension", maxResults: 99 }, new AbortController().signal),
    ).resolves.toEqual({ text: "# Search results", provider: "anysearch", tool: "search" });

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.anysearch.com/mcp");
    expect(init?.headers).toMatchObject({
      "content-type": "application/json",
      "x-anysearch-client": "web-assist/0.1.0",
    });
    expect(JSON.parse(String(init?.body))).toMatchObject({
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        name: "search",
        arguments: { query: "Chrome extension", max_results: 10 },
      },
    });
  });

  it("supports domain discovery, vertical query parameters, batches, and extraction", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => mcpText("ok"));
    const provider = new AnySearchProvider({ fetch });
    const signal = new AbortController().signal;

    await provider.getSubDomains({ domains: ["code", "security"] }, signal);
    await provider.search(
      {
        query: "CVE",
        domain: "security",
        subDomain: "security.cve",
        subDomainParams: { cve_id: "CVE-2026-0001" },
      },
      signal,
    );
    await provider.batchSearch({ queries: [{ query: "one" }, { query: "two" }] }, signal);
    await provider.extract({ url: "https://example.com/article" }, signal);

    const calls = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).params);
    expect(calls).toEqual([
      { name: "get_sub_domains", arguments: { domains: ["code", "security"] } },
      {
        name: "search",
        arguments: {
          query: "CVE",
          domain: "security",
          sub_domain: "security.cve",
          sub_domain_params: { cve_id: "CVE-2026-0001" },
        },
      },
      { name: "batch_search", arguments: { queries: [{ query: "one" }, { query: "two" }] } },
      { name: "extract", arguments: { url: "https://example.com/article" } },
    ]);
  });
});

describe("HttpMcpConnector", () => {
  it("normalizes HTTP, JSON-RPC, and MCP tool errors without leaking credentials", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response("search-secret upstream failed", { status: 429 }),
    );
    const connector = new HttpMcpConnector({
      endpoint: "https://search.example/mcp",
      headers: { authorization: "Bearer search-secret" },
      fetch,
    });

    const error = await connector
      .call("search", { query: "x" }, new AbortController().signal)
      .catch((cause: unknown) => cause);

    expect(error).toMatchObject({ code: "QUOTA_EXCEEDED", retryable: true });
    expect(JSON.stringify(error)).not.toContain("search-secret");
  });

  it("rejects credentials over an insecure non-local endpoint", () => {
    expect(
      () =>
        new HttpMcpConnector({
          endpoint: "http://search.example/mcp",
          headers: { authorization: "Bearer secret" },
        }),
    ).toThrow("HTTPS");
  });
});
