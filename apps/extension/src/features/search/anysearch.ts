import { domainError } from "@duoflow/contracts";
import { DUOFLOW_VERSION } from "../../version";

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

export interface ParsedAnySearchKeys {
  keys: string[];
  emptyCount: number;
  duplicateCount: number;
}

export function parseAnySearchKeys(value: string | undefined): ParsedAnySearchKeys {
  if (!value?.trim()) return { keys: [], emptyCount: 0, duplicateCount: 0 };
  const keys: string[] = [];
  const seen = new Set<string>();
  let emptyCount = 0;
  let duplicateCount = 0;
  for (const part of value.split(/[,，;；]|\r\n?|\n/u)) {
    const key = part.trim();
    if (!key) {
      emptyCount += 1;
    } else if (seen.has(key)) {
      duplicateCount += 1;
    } else {
      seen.add(key);
      keys.push(key);
    }
  }
  return { keys, emptyCount, duplicateCount };
}

function rotatesKey(status: number | undefined): boolean {
  return status === 401 || status === 403 || status === 429;
}

type AnySearchFailureKind =
  | "invalid-key"
  | "rate-limit"
  | "network"
  | "provider-error"
  | "all-keys-failed";

function failureKind(status: number | undefined): "invalid-key" | "rate-limit" | undefined {
  if (status === 401 || status === 403) return "invalid-key";
  if (status === 429) return "rate-limit";
  return undefined;
}

function keyFailure(
  status: number | undefined,
  keyIndex: number,
  keyCount: number,
  kind: AnySearchFailureKind = status === undefined
    ? "network"
    : (failureKind(status) ?? "provider-error"),
  allKeysAttempted = false,
) {
  const lastFailure = kind;
  const code = status === 429 ? "QUOTA_EXCEEDED" : "PROVIDER_ERROR";
  const message = allKeysAttempted
    ? `All ${keyCount} AnySearch API keys failed`
    : lastFailure === "invalid-key"
      ? "AnySearch API key is invalid"
      : lastFailure === "rate-limit"
        ? "AnySearch API key is rate limited"
        : lastFailure === "network"
          ? "AnySearch provider could not be reached"
          : `AnySearch provider returned HTTP ${status ?? "error"}`;
  return domainError(code, message, code === "QUOTA_EXCEEDED", {
    ...(status === undefined ? {} : { httpStatus: status }),
    failureKind: allKeysAttempted ? "all-keys-failed" : lastFailure,
    lastFailure,
    keyIndex,
    keyCount,
  });
}

export function describeAnySearchFailure(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("details" in error)) return undefined;
  const details = error.details;
  if (!details || typeof details !== "object") return undefined;
  const record = details as Record<string, unknown>;
  const keyIndex = typeof record.keyIndex === "number" ? record.keyIndex : undefined;
  const keyCount = typeof record.keyCount === "number" ? record.keyCount : undefined;
  if (keyIndex === undefined || keyCount === undefined) return undefined;
  const lastFailure = record.lastFailure;
  const reason =
    lastFailure === "invalid-key"
      ? "Key 无效"
      : lastFailure === "rate-limit"
        ? "已限流"
        : lastFailure === "network"
          ? "网络请求失败"
          : `服务错误（HTTP ${String(record.httpStatus ?? "未知")}）`;
  return record.failureKind === "all-keys-failed"
    ? `全部 ${keyCount} 个 Key 均失败；第 ${keyIndex} 个 Key：${reason}`
    : `第 ${keyIndex} 个 Key：${reason}`;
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
    const message = typeof data.message === "string" ? data.message.trim() : "";
    if (!message || /^(?:ok|success|succeeded)$/iu.test(message)) {
      return "无搜索结果（0 条匹配）";
    }
    return message;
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
    this.apiKeys = parseAnySearchKeys(options.apiKey).keys;
    this.fetchImplementation = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async test(signal: AbortSignal = new AbortController().signal): Promise<{ latencyMs: number }> {
    const started = performance.now();
    await this.search({ query: "web assist", maxResults: 1 }, signal);
    return { latencyMs: Math.round(performance.now() - started) };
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
        if (isAnySearchKeyFailure(cause)) throw cause;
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
        "x-anysearch-client": `duoflow/${DUOFLOW_VERSION}`,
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
        const status = errorHttpStatus(error);
        const network = isAnySearchNetworkError(error);
        if (
          /account[_ ]disabled/i.test(String((error as Error)?.message)) &&
          index + 1 < this.apiKeys.length
        )
          continue;
        if ((!rotatesKey(status) && !network) || index === this.apiKeys.length - 1) {
          if (network) {
            throw keyFailure(
              undefined,
              index + 1,
              this.apiKeys.length,
              "network",
              index === this.apiKeys.length - 1 && this.apiKeys.length > 1,
            );
          }
          if (status !== undefined) {
            throw keyFailure(
              status,
              index + 1,
              this.apiKeys.length,
              undefined,
              index === this.apiKeys.length - 1 && this.apiKeys.length > 1 && rotatesKey(status),
            );
          }
          throw error;
        }
      }
    }
    throw lastError;
  }

  private async fetchWithApiKeys(endpoint: string, init: RequestInit): Promise<Response> {
    for (const [index, apiKey] of this.apiKeys.entries()) {
      let response: Response;
      try {
        response = await this.fetchImplementation(endpoint, {
          ...init,
          headers: {
            ...Object.fromEntries(new Headers(init.headers).entries()),
            authorization: `Bearer ${apiKey}`,
          },
        });
      } catch (error) {
        if (
          init.signal?.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          throw domainError("ABORTED", "Search request was aborted");
        }
        if (index < this.apiKeys.length - 1) continue;
        throw keyFailure(
          undefined,
          index + 1,
          this.apiKeys.length,
          "network",
          this.apiKeys.length > 1,
        );
      }
      if (response.ok) {
        const body = await response
          .clone()
          .json()
          .catch(() => null);
        if (
          /account[_ ]disabled/i.test(
            String(body?.error?.code ?? "") +
              " " +
              String(body?.code ?? "") +
              " " +
              String(body?.message ?? "") +
              " " +
              String(body?.error?.message ?? ""),
          )
        ) {
          if (index + 1 < this.apiKeys.length) continue;
          throw domainError("PROVIDER_ERROR", "account_disabled", false, {
            keyIndex: index + 1,
            keyCount: this.apiKeys.length,
          });
        }
        return response;
      }
      if (!rotatesKey(response.status)) {
        throw keyFailure(response.status, index + 1, this.apiKeys.length);
      }
      if (index === this.apiKeys.length - 1) {
        throw keyFailure(
          response.status,
          index + 1,
          this.apiKeys.length,
          undefined,
          this.apiKeys.length > 1,
        );
      }
    }
    throw domainError("INVALID_CONFIGURATION", "AnySearch API key is not configured");
  }
}

function isAnySearchNetworkError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("details" in error)) return false;
  const details = error.details;
  return Boolean(details && typeof details === "object" && "networkError" in details);
}

function isAnySearchKeyFailure(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("details" in error)) return false;
  const details = error.details;
  return Boolean(details && typeof details === "object" && "keyIndex" in details);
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
