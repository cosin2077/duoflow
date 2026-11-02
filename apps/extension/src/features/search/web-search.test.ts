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
