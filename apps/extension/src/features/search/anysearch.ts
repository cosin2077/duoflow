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

export interface AnySearchProviderOptions {
  apiKey?: string;
  fetch?: typeof fetch;
}

function toArguments(query: SearchQuery): Record<string, unknown> {
  return {
    query: query.query,
    ...(query.domain === undefined ? {} : { domain: query.domain }),
    ...(query.subDomain === undefined ? {} : { sub_domain: query.subDomain }),
    ...(query.subDomainParams === undefined ? {} : { sub_domain_params: query.subDomainParams }),
    ...(query.maxResults === undefined ? {} : { max_results: Math.min(query.maxResults, 10) }),
  };
}

export class AnySearchProvider implements SearchProvider {
  private readonly connector: HttpMcpConnector;

  constructor(options: AnySearchProviderOptions = {}) {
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
