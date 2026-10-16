import { domainError } from "@web-assist/contracts";
import { WEB_ASSIST_VERSION } from "../../version";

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

function parseApiKeys(value: string | undefined): string[] {
  return String(value ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
}

function rotatesKey(status: number | undefined): boolean {
  return status === 401 || status === 403 || status === 429;
}

function errorHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("details" in error)) return undefined;
  const details = error.details;
  if (!details || typeof details !== "object" || !("httpStatus" in details)) return undefined;
  return typeof details.httpStatus === "number" ? details.httpStatus : undefined;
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
  private readonly apiKeys: string[];
  private readonly fetchImplementation: typeof fetch;

  constructor(options: AnySearchProviderOptions = {}) {
    this.apiKeys = parseApiKeys(options.apiKey);
    this.fetchImplementation = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async search(input: SearchQuery, signal: AbortSignal): Promise<SearchResult> {
    const query = SearchQuerySchema.parse(input);
    if (this.apiKeys.length > 0) {
      let response: Response;
      try {
        response = await this.fetchWithApiKeys(ANYSEARCH_SEARCH_ENDPOINT, {
          method: "POST",
          signal,
          headers: { "content-type": "application/json" },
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
      text: await this.callMcp("search", toArguments(query), signal),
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
      text: await this.callMcp("batch_search", { queries: batch.queries.map(toArguments) }, signal),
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
      text: await this.callMcp("get_sub_domains", request, signal),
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
      text: await this.callMcp("extract", request, signal),
    };
  }

  private connector(apiKey?: string): HttpMcpConnector {
    return new HttpMcpConnector({
      endpoint: ANYSEARCH_ENDPOINT,
      headers: {
        "x-anysearch-client": `web-assist/${WEB_ASSIST_VERSION}`,
        ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
      },
      fetch: this.fetchImplementation,
    });
  }

  private async callMcp(
    tool: string,
    argumentsValue: unknown,
    signal: AbortSignal,
  ): Promise<string> {
    if (this.apiKeys.length === 0) return this.connector().call(tool, argumentsValue, signal);
    let lastError: unknown;
    for (const [index, apiKey] of this.apiKeys.entries()) {
      try {
        return await this.connector(apiKey).call(tool, argumentsValue, signal);
      } catch (error) {
        lastError = error;
        if (!rotatesKey(errorHttpStatus(error)) || index === this.apiKeys.length - 1) throw error;
      }
    }
    throw lastError;
  }

  private async fetchWithApiKeys(endpoint: string, init: RequestInit): Promise<Response> {
    let lastResponse: Response | undefined;
    for (const apiKey of this.apiKeys) {
      const response = await this.fetchImplementation(endpoint, {
        ...init,
        headers: {
          ...Object.fromEntries(new Headers(init.headers).entries()),
          authorization: `Bearer ${apiKey}`,
        },
      });
      lastResponse = response;
      if (!rotatesKey(response.status)) return response;
    }
    if (lastResponse) return lastResponse;
    throw domainError("INVALID_CONFIGURATION", "AnySearch API key is not configured");
  }
}

export class DynamicAnySearchProvider implements SearchProvider {
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: DynamicAnySearchProviderOptions) {
    this.fetchImplementation = options.fetch ?? ((input, init) => fetch(input, init));
  }

  private async current(): Promise<AnySearchProvider> {
    const apiKey = await this.options.loadApiKey();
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
