import { domainError } from "@web-assist/contracts";

import { HttpMcpConnector } from "./http-mcp";
import {
  BatchSearchInputSchema,
  ExtractRequestSchema,
  type SearchProvider,
  type SearchQuery,
  SearchQuerySchema,
  type SearchResult,
  SubDomainRequestSchema,
} from "./provider";

const ANYSEARCH_ENDPOINT = "https://api.anysearch.com/mcp";
const ANYSEARCH_SEARCH_ENDPOINT = "https://api.anysearch.com/v1/search";

export interface AnySearchProviderOptions {
  apiKey?: string;
  fetch?: typeof fetch;
}

export interface DynamicAnySearchProviderOptions {
  loadApiKey(): Promise<string | undefined>;
  fetch?: typeof fetch;
}

function toArguments(query: SearchQuery): Record<string, unknown> {
  return {
    query: query.query,
    ...(query.domain === undefined ? {} : { domain: query.domain }),
    ...(query.subDomain === undefined ? {} : { sub_domain: query.subDomain }),
    ...(query.subDomainParams === undefined ? {} : { sub_domain_params: query.subDomainParams }),
    ...(query.contentTypes === undefined ? {} : { content_types: query.contentTypes }),
    ...(query.freshness === undefined ? {} : { freshness: query.freshness }),
    ...(query.maxResults === undefined ? {} : { max_results: Math.min(query.maxResults, 10) }),
  };
}

function restArguments(query: SearchQuery): Record<string, unknown> {
  const argumentsValue = toArguments(query);
  return {
    query: argumentsValue.query,
    max_results: Math.min(Number(argumentsValue.max_results ?? 5), 10),
    ...(argumentsValue.domain === undefined ? {} : { domain: argumentsValue.domain }),
    ...(argumentsValue.sub_domain === undefined ? {} : { sub_domain: argumentsValue.sub_domain }),
    ...(argumentsValue.sub_domain_params === undefined
      ? {}
      : { sub_domain_params: argumentsValue.sub_domain_params }),
    ...(argumentsValue.content_types === undefined
      ? {}
      : { content_types: argumentsValue.content_types }),
    ...(argumentsValue.freshness === undefined ? {} : { freshness: argumentsValue.freshness }),
  };
}

function formatRestResults(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return JSON.stringify(value) ?? "null";
  }
  const data = value as { data?: { results?: unknown }; message?: unknown };
  const results = data.data?.results;
  if (!Array.isArray(results) || results.length === 0) {
    return typeof data.message === "string" ? data.message : "无结果";
  }
  return results
    .slice(0, 10)
    .map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return `${index + 1}. ${String(item ?? "")}`;
      }
      const result = item as {
        title?: unknown;
        url?: unknown;
        snippet?: unknown;
        content?: unknown;
      };
      const title = String(result.title ?? "").trim();
      const url = String(result.url ?? "").trim();
      const snippet = String(result.snippet ?? result.content ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 500);
      return `${index + 1}. ${title}\n   ${url}\n   ${snippet}`.trimEnd();
    })
    .join("\n");
}

export class AnySearchProvider implements SearchProvider {
  private readonly connector: HttpMcpConnector;
  private readonly apiKey: string | undefined;
  private readonly fetchImplementation: typeof fetch;

  constructor(options: AnySearchProviderOptions = {}) {
    this.apiKey = options.apiKey;
    this.fetchImplementation = options.fetch ?? fetch;
    this.connector = new HttpMcpConnector({
      endpoint: ANYSEARCH_ENDPOINT,
      headers: {
        "x-anysearch-client": "web-assist/0.1.0",
        ...(options.apiKey === undefined ? {} : { authorization: `Bearer ${options.apiKey}` }),
      },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  async search(input: SearchQuery, signal: AbortSignal): Promise<SearchResult> {
    const query = SearchQuerySchema.parse(input);
    if (this.apiKey) {
      let response: Response;
      try {
        response = await this.fetchImplementation(ANYSEARCH_SEARCH_ENDPOINT, {
          method: "POST",
          signal,
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(restArguments(query)),
        });
      } catch (cause) {
        if (signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) {
          throw domainError("ABORTED", "Search request was aborted");
        }
        throw domainError("PROVIDER_ERROR", "Search provider could not be reached", true);
      }
      if (!response.ok) {
        throw domainError(
          response.status === 429 ? "QUOTA_EXCEEDED" : "PROVIDER_ERROR",
          `Search provider returned HTTP ${response.status}`,
          response.status >= 500 || response.status === 429,
        );
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw domainError("PROVIDER_ERROR", "Search provider returned invalid JSON");
      }
      return { provider: "anysearch", tool: "search", text: formatRestResults(payload) };
    }
    return {
      provider: "anysearch",
      tool: "search",
      text: await this.connector.call("search", toArguments(query), signal),
    };
  }

  async batchSearch(
    input: Parameters<SearchProvider["batchSearch"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    const batch = BatchSearchInputSchema.parse(input);
    return {
      provider: "anysearch",
      tool: "batch_search",
      text: await this.connector.call(
        "batch_search",
        { queries: batch.queries.map(toArguments) },
        signal,
      ),
    };
  }

  async getSubDomains(
    input: Parameters<SearchProvider["getSubDomains"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    const request = SubDomainRequestSchema.parse(input);
    return {
      provider: "anysearch",
      tool: "get_sub_domains",
      text: await this.connector.call("get_sub_domains", request, signal),
    };
  }

  async extract(
    input: Parameters<SearchProvider["extract"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    const request = ExtractRequestSchema.parse(input);
    return {
      provider: "anysearch",
      tool: "extract",
      text: await this.connector.call("extract", request, signal),
    };
  }
}

export class DynamicAnySearchProvider implements SearchProvider {
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: DynamicAnySearchProviderOptions) {
    this.fetchImplementation = options.fetch ?? fetch;
  }

  private async current(): Promise<AnySearchProvider> {
    const apiKey = (await this.options.loadApiKey())?.trim();
    return new AnySearchProvider({
      fetch: this.fetchImplementation,
      ...(apiKey ? { apiKey } : {}),
    });
  }

  async search(input: SearchQuery, signal: AbortSignal): Promise<SearchResult> {
    return (await this.current()).search(input, signal);
  }

  async batchSearch(
    input: Parameters<SearchProvider["batchSearch"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    return (await this.current()).batchSearch(input, signal);
  }

  async getSubDomains(
    input: Parameters<SearchProvider["getSubDomains"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    return (await this.current()).getSubDomains(input, signal);
  }

  async extract(
    input: Parameters<SearchProvider["extract"]>[0],
    signal: AbortSignal,
  ): Promise<SearchResult> {
    return (await this.current()).extract(input, signal);
  }
}
