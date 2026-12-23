import { domainError } from "@duoflow/contracts";

import { AnySearchProvider } from "./anysearch";
import type { SearchProvider, SearchQuery, SearchResult } from "./provider";
import {
  BatchSearchInputSchema,
  ExtractRequestSchema,
  SearchQuerySchema,
  SubDomainRequestSchema,
} from "./provider";

export const WEB_SEARCH_PROVIDERS = [
  "anysearch",
  "tavily",
  "brave",
  "deepseek",
  "searxng",
] as const;
export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDERS)[number];

export interface WebSearchConfig {
  provider: WebSearchProviderId;
  apiKey: string;
  endpoint: string;
}

const DEFAULT_ENDPOINTS: Record<WebSearchProviderId, string> = {
  anysearch: "https://api.anysearch.com/v1/search",
  tavily: "https://api.tavily.com/search",
  brave: "https://api.search.brave.com/res/v1/web/search",
  deepseek: "https://api.deepseek.com/v1/tools/search",
  searxng: "",
};

export function defaultSearchEndpoint(provider: WebSearchProviderId): string {
  return DEFAULT_ENDPOINTS[provider];
}

function lines(items: Array<{ title: string; url: string; snippet: string }>): string {
  return items
    .slice(0, 10)
    .map((item, index) =>
      `${index + 1}. ${item.title}\n   ${item.url}\n   ${item.snippet}`.trimEnd(),
    )
    .join("\n");
}

function isAbortCause(signal: AbortSignal, cause: unknown): boolean {
  return signal.aborted || (cause instanceof DOMException && cause.name === "AbortError");
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  try {
    return await response.json();
  } catch (cause) {
    if (isAbortCause(signal, cause)) {
      throw domainError("ABORTED", "Search request was aborted");
    }
    throw domainError("PROVIDER_ERROR", "Search provider returned invalid JSON");
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requireResults(value: unknown) {
  if (!Array.isArray(value)) throw domainError("PROVIDER_ERROR", "Missing search results");
  return value as unknown[];
}

function checkedPayload(value: unknown) {
  const payload = asRecord(value);
  if (payload.error || payload.success === false) {
    const err = asRecord(payload.error);
    const disabled = /account[_ ]disabled/i.test(
      [err.message, err.code, payload.message, payload.code].join(" "),
    );
    throw domainError(
      "PROVIDER_ERROR",
      disabled ? "account_disabled" : "Search provider rejected the request",
    );
  }
  return payload;
}
export class ConfigurableWebSearch implements SearchProvider {
  private readonly fetchImplementation: typeof fetch;

  constructor(
    private readonly config: WebSearchConfig,
    fetchImplementation?: typeof fetch,
  ) {
    this.fetchImplementation = fetchImplementation ?? ((input, init) => fetch(input, init));
  }

  async search(input: SearchQuery, signal: AbortSignal): Promise<SearchResult> {
    const query = SearchQuerySchema.parse(input);
    const text = await this.query(query.query, Math.min(query.maxResults ?? 5, 10), signal);
    return { provider: this.config.provider, tool: "search", text };
  }

  async batchSearch(
    input: Parameters<SearchProvider["batchSearch"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    const batch = BatchSearchInputSchema.parse(input);
    const parts = await Promise.all(
      batch.queries.map(
        async (query) =>
          `# ${query.query}\n${await this.query(query.query, Math.min(query.maxResults ?? 5, 10), signal)}`,
      ),
    );
    return { provider: this.config.provider, tool: "batch_search", text: parts.join("\n\n") };
  }

  async getSubDomains(): Promise<SearchResult> {
    return {
      provider: this.config.provider,
      tool: "get_sub_domains",
      text: "当前搜索源不提供垂直领域目录。",
    };
  }

  async extract(
    input: Parameters<SearchProvider["extract"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    const request = ExtractRequestSchema.parse(input);
    if (this.config.provider !== "tavily" && this.config.provider !== "deepseek") {
      return {
        provider: this.config.provider,
        tool: "extract",
        text: "当前搜索源不提供网页提取，请改用 fetch_url。",
      };
    }
    const key = this.config.apiKey.trim();
    if (!key) {
      throw domainError("INVALID_CONFIGURATION", "搜索 API Key 未配置");
    }
    if (this.config.provider === "deepseek") {
      const searchEndpoint = this.endpoint();
      const fetchEndpoint = searchEndpoint.endsWith("/search")
        ? `${searchEndpoint.slice(0, -"/search".length)}/fetch`
        : new URL("fetch", searchEndpoint).toString();
      const response = await this.post(fetchEndpoint, { url: request.url }, signal, {
        authorization: `Bearer ${key}`,
      });
      const payload = checkedPayload(await readJson(response, signal));
      const title = String(payload.title ?? "").trim();
      const content = String(payload.content ?? "").trim();
      const markdown = title && content ? `# ${title}\n\n${content}` : content || title;
      return {
        provider: "deepseek",
        tool: "extract",
        text: markdown.slice(0, 12_000),
      };
    }
    const response = await this.post(
      new URL("extract", this.endpoint()).toString(),
      { urls: [request.url], api_key: key },
      signal,
    );
    return {
      provider: "tavily",
      tool: "extract",
      text: JSON.stringify(await readJson(response, signal)).slice(0, 8_000),
    };
  }

  async test(signal: AbortSignal = new AbortController().signal): Promise<{ latencyMs: number }> {
    const started = performance.now();
    await this.query("web assist", 1, signal);
    return { latencyMs: Math.round(performance.now() - started) };
  }

  private async query(query: string, count: number, signal: AbortSignal): Promise<string> {
    const key = this.config.apiKey.trim();
    if (this.config.provider !== "searxng" && !key) {
      throw domainError("INVALID_CONFIGURATION", "搜索 API Key 未配置");
    }
    if (this.config.provider === "anysearch") {
      const response = await this.post(this.endpoint(), { query, max_results: count }, signal, {
        authorization: `Bearer ${key}`,
      });
      const payload = checkedPayload(await readJson(response, signal));
      const data = asRecord(payload.data);
      const results = Array.isArray(data.results) ? data.results : [];
      return lines(results.map((item) => resultOf(item)));
    }
    if (this.config.provider === "tavily") {
      const response = await this.post(
        this.endpoint(),
        { query, max_results: count, api_key: key },
        signal,
      );
      const payload = checkedPayload(await readJson(response, signal));
      const results = requireResults(payload.results);
      return lines(results.map((item) => resultOf(item)));
    }
    if (this.config.provider === "deepseek") {
      const response = await this.post(
        this.endpoint(),
        {
          query,
          count: Math.min(Math.max(count, 1), 50),
          need_content: false,
        },
        signal,
        {
          authorization: `Bearer ${key}`,
        },
      );
      const payload = checkedPayload(await readJson(response, signal));
      const results = requireResults(payload.results);
      return lines(
        results.map((item) => {
          const record = asRecord(item);
          return {
            title: String(record.title ?? ""),
            url: String(record.url ?? ""),
            snippet: String(record.summary || record.snippet || record.content || ""),
          };
        }),
      );
    }
    if (this.config.provider === "brave") {
      const url = new URL(this.endpoint());
      url.searchParams.set("q", query);
      url.searchParams.set("count", String(count));
      const response = await this.get(url, signal, {
        accept: "application/json",
        "x-subscription-token": key,
      });
      const payload = checkedPayload(await readJson(response, signal));
      const web = asRecord(payload.web);
      const results = Array.isArray(web.results) ? web.results : [];
      return lines(
        results.map((item) => {
          const record = asRecord(item);
          return {
            title: String(record.title ?? ""),
            url: String(record.url ?? ""),
            snippet: String(record.description ?? ""),
          };
        }),
      );
    }
    const endpoint = this.endpoint();
    // Resolve relative to the configured endpoint so a deployment mounted under a path prefix
    // (https://host/searxng/) keeps that prefix instead of being rewritten to the site root.
    const url = new URL("search", endpoint.endsWith("/") ? endpoint : `${endpoint}/`);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    const headers = new Headers({ accept: "application/json" });
    if (key) headers.set("authorization", `Bearer ${key}`);
    const response = await this.get(url, signal, headers);
    const payload = checkedPayload(await readJson(response, signal));
    const results = requireResults(payload.results);
    return lines(results.map((item) => resultOf(item)));
  }

  private endpoint(): string {
    const endpoint = this.config.endpoint.trim() || defaultSearchEndpoint(this.config.provider);
    if (!URL.canParse(endpoint))
      throw domainError("INVALID_CONFIGURATION", "Invalid search endpoint");
    const url = new URL(endpoint);
    if (
      url.username ||
      url.password ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ((!this.config.apiKey.trim() && this.config.provider === "searxng") ||
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
      )
    )
      throw domainError("INVALID_CONFIGURATION", "Use HTTPS or a loopback search endpoint");
    return endpoint;
  }

  private async get(
    endpoint: URL | string,
    signal: AbortSignal,
    headers: HeadersInit = {},
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImplementation(endpoint, { signal, headers, redirect: "error" });
    } catch (cause) {
      if (isAbortCause(signal, cause)) {
        throw domainError("ABORTED", "Search request was aborted");
      }
      throw domainError("PROVIDER_ERROR", "Search provider could not be reached", true);
    }
    if (!response.ok) throw httpError(response.status);
    return response;
  }

  private async post(
    endpoint: string,
    body: unknown,
    signal: AbortSignal,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImplementation(endpoint, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    } catch (cause) {
      if (signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) {
        throw domainError("ABORTED", "Search request was aborted");
      }
      throw domainError("PROVIDER_ERROR", "Search provider could not be reached", true);
    }
    if (!response.ok) throw httpError(response.status);
    return response;
  }
}

function resultOf(item: unknown): { title: string; url: string; snippet: string } {
  const record = asRecord(item);
  return {
    title: String(record.title ?? ""),
    url: String(record.url ?? ""),
    snippet: String(record.snippet ?? record.content ?? record.description ?? ""),
  };
}

function httpError(status: number): ReturnType<typeof domainError> {
  return domainError(
    status === 429 ? "QUOTA_EXCEEDED" : "PROVIDER_ERROR",
    `Search provider returned HTTP ${status}`,
    status >= 500 || status === 429,
    { httpStatus: status },
  );
}

export class DynamicWebSearch implements SearchProvider {
  constructor(private readonly load: () => Promise<WebSearchConfig | SearchProvider>) {}

  private async current(): Promise<SearchProvider> {
    const loaded = await this.load();
    if ("search" in loaded) return loaded;
    if (loaded.provider === "anysearch") {
      return new AnySearchProvider(loaded.apiKey ? { apiKey: loaded.apiKey } : {});
    }
    return new ConfigurableWebSearch(loaded);
  }

  async search(input: SearchQuery, signal: AbortSignal): Promise<SearchResult> {
    return (await this.current()).search(input, signal);
  }

  async batchSearch(input: Parameters<SearchProvider["batchSearch"]>[0], signal: AbortSignal) {
    return (await this.current()).batchSearch(input, signal);
  }

  async getSubDomains(input: Parameters<SearchProvider["getSubDomains"]>[0], signal: AbortSignal) {
    const parsed = SubDomainRequestSchema.parse(input);
    return (await this.current()).getSubDomains(parsed, signal);
  }

  async extract(input: Parameters<SearchProvider["extract"]>[0], signal: AbortSignal) {
    return (await this.current()).extract(input, signal);
  }
}
