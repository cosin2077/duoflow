import { domainError } from "@duoflow/contracts";
import { AnySearchProvider, parseAnySearchKeys } from "./anysearch";
import { type ProviderId, type SearchSettings, searchEndpoint, searchKey } from "./config";
import {
  type BatchSearchInput,
  BatchSearchInputSchema,
  type ExtractRequest,
  ExtractRequestSchema,
  type SearchProvider,
  type SearchQuery,
  SearchQuerySchema,
  type SearchResult,
  type SubDomainRequest,
} from "./provider";
import { ConfigurableWebSearch } from "./web-search";

type Failure =
  | "disabled"
  | "credentials"
  | "limited"
  | "timeout"
  | "network"
  | "unavailable"
  | "configuration"
  | "unsupported";
export interface SearchHealth {
  lastSuccess?: number;
  failure?: Failure;
  until?: number;
  latencyMs: number;
  checkedAt: number;
}

function classify(cause: unknown): Failure {
  const error = cause as {
    message?: string;
    code?: string;
    details?: { httpStatus?: number; lastFailure?: string };
  };
  if (/account[_ ]disabled/i.test(error?.message ?? "")) return "disabled";
  const status = error?.details?.httpStatus;
  if (status === 401 || status === 403) return "credentials";
  if (status === 429 || error?.code === "QUOTA_EXCEEDED") return "limited";
  if (error?.code === "INVALID_CONFIGURATION") return "configuration";
  if (error?.details?.lastFailure === "network" || error?.message?.includes("could not be reached"))
    return "network";
  return "unavailable";
}

async function healthKey(s: SearchSettings, id: ProviderId) {
  // Never persist credentials, request bodies, or endpoints in health records.
  const bytes = new TextEncoder().encode(
    JSON.stringify([id, searchEndpoint(s, id), searchKey(s, id)]),
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return (
    "duoflow.search." +
    Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("")
  );
}

export async function readHealth(
  s: SearchSettings,
  id: ProviderId,
): Promise<SearchHealth | undefined> {
  if (typeof chrome === "undefined" || !chrome.storage?.session) return;
  const key = await healthKey(s, id);
  return (await chrome.storage.session.get(key).catch(() => ({}) as Record<string, unknown>))[
    key
  ] as SearchHealth | undefined;
}

export async function recordHealth(
  s: SearchSettings,
  id: ProviderId,
  start: number,
  failure?: Failure,
) {
  const checkedAt = Date.now();
  const previous = await readHealth(s, id);
  const permanent = failure === "disabled" || failure === "credentials";
  const health: SearchHealth = {
    checkedAt,
    latencyMs: checkedAt - start,
    ...(failure
      ? {
          failure,
          until: permanent
            ? Number.MAX_SAFE_INTEGER
            : checkedAt + (failure === "limited" ? 60000 : 15000),
          ...(previous?.lastSuccess ? { lastSuccess: previous.lastSuccess } : {}),
        }
      : { lastSuccess: checkedAt }),
  };
  if (typeof chrome !== "undefined" && chrome.storage?.session) {
    const key = await healthKey(s, id);
    await chrome.storage.session.set({ [key]: health }).catch(() => undefined);
  }
  return health;
}

export function configured(s: SearchSettings, id: ProviderId) {
  return id === "searxng"
    ? Boolean(searchEndpoint(s, id))
    : id === "anysearch"
      ? parseAnySearchKeys(searchKey(s, id)).keys.length > 0
      : Boolean(searchKey(s, id).trim());
}
export function createSearchProvider(s: SearchSettings, id: ProviderId): SearchProvider {
  const apiKey = searchKey(s, id);
  return id === "anysearch"
    ? new AnySearchProvider({ apiKey })
    : new ConfigurableWebSearch({ provider: id, apiKey, endpoint: searchEndpoint(s, id) });
}

type RunSearch = (provider: SearchProvider, signal: AbortSignal) => Promise<SearchResult>;

// Rotate credentials within AnySearch first. An account-level failure must
// not poison other keys or consume the entire budget on subsequent queries.
async function runProvider(
  settings: SearchSettings,
  id: ProviderId,
  signal: AbortSignal,
  run: RunSearch,
  probe = false,
) {
  const keys = id === "anysearch" ? parseAnySearchKeys(searchKey(settings, id)).keys : [];
  if (keys.length < 2) return run(createSearchProvider(settings, id), signal);
  let last: unknown;
  for (const [index, apiKey] of keys.entries()) {
    signal.throwIfAborted();
    const single: SearchSettings = { provider: "anysearch", apiKey, endpoint: "" };
    const health = probe ? undefined : await readHealth(single, id);
    if ((health?.until ?? 0) > Date.now()) continue;
    signal.throwIfAborted();
    const start = Date.now();
    try {
      const result = await run(new AnySearchProvider({ apiKey }), signal);
      signal.throwIfAborted();
      await recordHealth(single, id, start);
      return { ...result, text: `[AnySearch key #${index + 1}]\n${result.text}` };
    } catch (error) {
      signal.throwIfAborted();
      const failure = classify(error);
      if (!["disabled", "credentials", "limited", "network"].includes(failure)) throw error;
      await recordHealth(single, id, start, failure);
      last = error;
    }
  }
  throw last ?? domainError("PROVIDER_ERROR", "AnySearch keys are cooling down");
}

export async function probeSearch(s: SearchSettings, id: ProviderId, signal: AbortSignal) {
  const start = Date.now();
  try {
    await runProvider(
      s,
      id,
      signal,
      (p, attempt) => p.search({ query: "web assist", maxResults: 1 }, attempt),
      true,
    );
    return await recordHealth(s, id, start);
  } catch (e) {
    return await recordHealth(s, id, start, signal.aborted ? "timeout" : classify(e));
  }
}

export class SearchRouter implements SearchProvider {
  constructor(private readonly load: () => Promise<SearchSettings>) {}
  async search(input: SearchQuery, signal: AbortSignal) {
    const query = SearchQuerySchema.parse(input);
    return this.route(await this.load(), "search", signal, (p, s) => p.search(query, s));
  }
  async extract(input: ExtractRequest, signal: AbortSignal) {
    const request = ExtractRequestSchema.parse(input);
    return this.route(await this.load(), "extract", signal, (p, s) => p.extract(request, s));
  }
  async getSubDomains(input: SubDomainRequest, signal: AbortSignal) {
    return this.route(await this.load(), "get_sub_domains", signal, (p, s) =>
      p.getSubDomains(input, s),
    );
  }
  async batchSearch(input: BatchSearchInput, signal: AbortSignal): Promise<SearchResult> {
    const { queries } = BatchSearchInputSchema.parse(input);
    const settings = await this.load();
    const results = await Promise.allSettled(
      queries.map((query) => this.route(settings, "search", signal, (p, s) => p.search(query, s))),
    );
    signal.throwIfAborted();
    const providers = new Set<string>();
    const parts = results.map((r, i) => {
      if (r.status === "fulfilled") providers.add(r.value.provider);
      return (
        "# " +
        queries[i]?.query +
        "\n" +
        (r.status === "fulfilled" ? r.value.text : (r.reason?.message ?? "Search failed"))
      );
    });
    if (!providers.size)
      throw domainError("PROVIDER_ERROR", parts.map((part) => part.split("\n").at(-1)).join("; "));
    return { tool: "batch_search", provider: [...providers].join(","), text: parts.join("\n\n") };
  }
  private async route(
    settings: SearchSettings,
    tool: SearchResult["tool"],
    signal: AbortSignal,
    run: RunSearch,
  ): Promise<SearchResult> {
    const chain = [
      ...new Set([
        settings.provider,
        ...(settings.fallbackEnabled ? (settings.fallbackProviders ?? []) : []),
      ]),
    ];
    const attempts: string[] = [];
    const start = Date.now();
    for (const [index, id] of chain.entries()) {
      signal.throwIfAborted();
      if (
        (tool === "extract" && !["anysearch", "deepseek", "tavily"].includes(id)) ||
        (tool === "get_sub_domains" && id !== "anysearch")
      ) {
        attempts.push(id + ":unsupported");
        continue;
      }
      // Only an explicitly selected primary may use legacy anonymous AnySearch.
      if (!configured(settings, id) && !(id === "anysearch" && index === 0 && chain.length === 1)) {
        attempts.push(id + ":configuration");
        continue;
      }
      const health = await readHealth(settings, id);
      if (health?.failure && (health.until ?? 0) > Date.now()) {
        attempts.push(id + ":" + health.failure + " (cooldown)");
        continue;
      }
      signal.throwIfAborted();
      const started = Date.now();
      const remaining = 18000 - (started - start);
      if (remaining <= 0) {
        attempts.push(id + ":timeout");
        break;
      }
      const timeout = AbortSignal.timeout(
        Math.max(1, Math.floor(remaining / Math.min(3, chain.length - index))),
      );
      const combined = AbortSignal.any([signal, timeout]);
      try {
        let result: SearchResult;
        try {
          result = await runProvider(settings, id, combined, run);
        } catch (first) {
          // Only retry a transient transport failure, never an auth or quota rejection.
          if (combined.aborted || classify(first) !== "network") throw first;
          result = await runProvider(settings, id, combined, run);
        }
        combined.throwIfAborted();
        await recordHealth(settings, id, started);
        signal.throwIfAborted();
        const count =
          tool === "search"
            ? (result.text.match(/^\d+\. /gm)?.length ??
              (!result.text || result.text.startsWith("无搜索结果") ? 0 : undefined))
            : undefined;
        const summary = [
          id,
          Date.now() - started + "ms",
          ...(count !== undefined ? [count + " results"] : []),
          ...(attempts.length ? ["fallback: " + attempts.join(" → ")] : []),
        ].join(" · ");
        return { ...result, text: "[Search · " + summary + "]\n" + result.text };
      } catch (e) {
        signal.throwIfAborted();
        const failure = timeout.aborted ? "timeout" : classify(e);
        attempts.push(id + ":" + failure);
        if (failure !== "configuration") {
          // An exhausted pool can contain both temporarily and permanently unavailable keys.
          const pooled =
            id === "anysearch" && parseAnySearchKeys(searchKey(settings, id)).keys.length > 1;
          await recordHealth(
            settings,
            id,
            started,
            pooled && ["credentials", "disabled"].includes(failure) ? "unavailable" : failure,
          );
        }
      }
    }
    signal.throwIfAborted();
    throw domainError("PROVIDER_ERROR", "Search failed · " + attempts.join(" → "));
  }
}
