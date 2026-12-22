import { describe, expect, it, vi } from "vitest";

import type { SearchProvider } from "./provider";
import { ConfigurableWebSearch, DynamicWebSearch } from "./web-search";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ConfigurableWebSearch", () => {
  it("posts a Tavily query with the api key in the body", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse({ results: [{ title: "A", url: "https://a.example", content: "snippet" }] }),
    );
    const search = new ConfigurableWebSearch(
      { provider: "tavily", apiKey: "tvly-test", endpoint: "" },
      fetchImplementation,
    );
    const result = await search.search({ query: "web assist" }, new AbortController().signal);
    expect(result.provider).toBe("tavily");
    expect(result.text).toContain("https://a.example");
    const call = fetchImplementation.mock.calls[0];
    if (!call) throw new Error("Search request was not sent");
    const [url, init] = call;
    expect(url).toBe("https://api.tavily.com/search");
    expect(String(init?.body)).toContain("tvly-test");
  });

  it("posts a DeepSeek Search query with bearer auth and prefers model summary", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        results: [
          {
            rerank_score: 2.4,
            title: "DeepSeek V4",
            url: "https://api-docs.deepseek.com/guides/search/",
            snippet: "short snippet",
            summary: "rich model-oriented summary from DeepSeek Search",
            content: "",
          },
        ],
      }),
    );
    const search = new ConfigurableWebSearch(
      { provider: "deepseek", apiKey: "sk-deepseek-test", endpoint: "" },
      fetchImplementation,
    );
    const result = await search.search(
      { query: "DeepSeek V4", maxResults: 3 },
      new AbortController().signal,
    );
    expect(result.provider).toBe("deepseek");
    expect(result.text).toContain("https://api-docs.deepseek.com/guides/search/");
    expect(result.text).toContain("rich model-oriented summary from DeepSeek Search");
    const call = fetchImplementation.mock.calls[0];
    if (!call) throw new Error("DeepSeek search request was not sent");
    const [url, init] = call;
    expect(url).toBe("https://api.deepseek.com/v1/tools/search");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-deepseek-test");
    expect(JSON.parse(String(init?.body))).toEqual({
      query: "DeepSeek V4",
      count: 3,
      need_content: false,
    });
  });

  it("extracts Markdown via DeepSeek Fetch API and respects custom proxy prefix", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        title: "DeepSeek Search Guide",
        content: "# Search & Fetch\n\nLive web content as Markdown.",
      }),
    );
    const search = new ConfigurableWebSearch(
      {
        provider: "deepseek",
        apiKey: "sk-deepseek-test",
        endpoint: "https://proxy.example/v1/tools/search",
      },
      fetchImplementation,
    );
    const result = await search.extract(
      { url: "https://api-docs.deepseek.com/guides/search/" },
      new AbortController().signal,
    );
    expect(result.provider).toBe("deepseek");
    expect(result.tool).toBe("extract");
    expect(result.text).toContain("# DeepSeek Search Guide");
    expect(result.text).toContain("Live web content as Markdown.");
    const call = fetchImplementation.mock.calls[0];
    if (!call) throw new Error("DeepSeek fetch request was not sent");
    const [url, init] = call;
    expect(url).toBe("https://proxy.example/v1/tools/fetch");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-deepseek-test");
    expect(JSON.parse(String(init?.body))).toEqual({
      url: "https://api-docs.deepseek.com/guides/search/",
    });
  });

  it("sends the Brave key as a subscription header", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        web: { results: [{ title: "B", url: "https://b.example", description: "brave" }] },
      }),
    );
    const search = new ConfigurableWebSearch(
      { provider: "brave", apiKey: "BSA-test", endpoint: "" },
      fetchImplementation,
    );
    const result = await search.search({ query: "fleet" }, new AbortController().signal);
    expect(result.text).toContain("brave");
    const init = fetchImplementation.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("x-subscription-token")).toBe("BSA-test");
  });

  it("queries a SearXNG instance without requiring a key", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse({ results: [{ title: "S", url: "https://s.example", content: "local" }] }),
    );
    const search = new ConfigurableWebSearch(
      { provider: "searxng", apiKey: "", endpoint: "https://searx.example" },
      fetchImplementation,
    );
    const result = await search.search({ query: "nodes" }, new AbortController().signal);
    expect(result.text).toContain("local");
    expect(String(fetchImplementation.mock.calls[0]?.[0])).toContain(
      "https://searx.example/search?q=nodes",
    );
  });

  it("keeps a SearXNG deployment's path prefix", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse({ results: [{ title: "S", url: "https://s.example", content: "prefixed" }] }),
    );
    const search = new ConfigurableWebSearch(
      { provider: "searxng", apiKey: "", endpoint: "https://searx.example/searxng/" },
      fetchImplementation,
    );

    await search.search({ query: "nodes" }, new AbortController().signal);

    // Resolving "/search" against the endpoint rewrote the request to the site root and dropped
    // the prefix the instance is actually served under.
    expect(String(fetchImplementation.mock.calls[0]?.[0])).toContain(
      "https://searx.example/searxng/search?q=nodes",
    );
  });

  it("rejects a search test when the key is missing", async () => {
    const search = new ConfigurableWebSearch({ provider: "tavily", apiKey: "", endpoint: "" });
    await expect(search.test()).rejects.toThrow(/API Key/);
  });

  it("forwards a sub-domain query and its abort signal to the current provider", async () => {
    const provider: SearchProvider = new ConfigurableWebSearch({
      provider: "tavily",
      apiKey: "",
      endpoint: "",
    });
    const getSubDomains = vi.spyOn(provider, "getSubDomains").mockResolvedValue({
      provider: "fixture",
      tool: "get_sub_domains",
      text: "resource",
    });
    const search = new DynamicWebSearch(async () => provider);
    const input = { domain: "general" } as const;
    const signal = new AbortController().signal;

    expect(await search.getSubDomains(input, signal)).toMatchObject({ text: "resource" });
    expect(getSubDomains).toHaveBeenCalledExactlyOnceWith(input, signal);
  });
});
