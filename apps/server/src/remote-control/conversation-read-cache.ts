/**
 * Bounded Singleflight + short-TTL read cache for remote conversation slice & detail RPCs.
 *
 * - Coalesces concurrent identical reads across multiple Admin consoles watching the same
 *   ultra-long conversation so the extension Service Worker only performs one IndexedDB slice read.
 * - Keeps a short TTL (1.5s for live tail / forward-cursor reads, 5s for historical pages and
 *   single-message detail reads) with generation-guarded invalidation so stale in-flight loads
 *   can never repopulate the cache after a mutation, task transition, or `?fresh=1` bypass.
 */

const DEFAULT_MAX_ENTRIES = 256;
const DEFAULT_MUTABLE_TTL_MS = 1_500;
const DEFAULT_IMMUTABLE_TTL_MS = 5_000;
const MAX_GENERATION_KEYS = 2_048;

interface CacheEntry {
  readonly scopeKey: string;
  readonly clientScopeKey: string;
  readonly value: Record<string, unknown>;
  readonly expiresAt: number;
}

interface InflightEntry {
  readonly scopeKey: string;
  readonly clientScopeKey: string;
  readonly promise: Promise<Record<string, unknown>>;
}

export interface ConversationReadCacheOptions {
  readonly maxEntries?: number;
  readonly mutableTtlMs?: number;
  readonly immutableTtlMs?: number;
  readonly now?: () => number;
}

export interface ConversationReadCache {
  getOrLoad(
    key: {
      readonly username: string;
      readonly clientId: string;
      readonly convId: string;
      readonly queryKey: string;
      readonly immutable?: boolean;
      readonly bypassCache?: boolean;
    },
    loader: () => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>>;
  invalidateConversation(username: string, clientId: string, convId: string): void;
  invalidateClient(username: string, clientId: string): void;
  clear(): void;
  size(): number;
}

export function createConversationReadCache(
  options: ConversationReadCacheOptions = {},
): ConversationReadCache {
  const maxEntries = Math.max(16, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const mutableTtlMs = Math.max(0, options.mutableTtlMs ?? DEFAULT_MUTABLE_TTL_MS);
  const immutableTtlMs = Math.max(0, options.immutableTtlMs ?? DEFAULT_IMMUTABLE_TTL_MS);
  const now = options.now ?? (() => Date.now());

  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, InflightEntry>();
  const keyGenerations = new Map<string, number>();
  const convGenerations = new Map<string, number>();
  const clientGenerations = new Map<string, number>();
  let globalGeneration = 0;

  const makeClientScope = (username: string, clientId: string): string =>
    `${username}\0${clientId}`;
  const makeConvScope = (username: string, clientId: string, convId: string): string =>
    `${username}\0${clientId}\0${convId}`;
  const makeFullKey = (
    username: string,
    clientId: string,
    convId: string,
    queryKey: string,
  ): string => `${username}\0${clientId}\0${convId}\0${queryKey}`;

  const bumpGenerationMap = (map: Map<string, number>, key: string): void => {
    const next = (map.get(key) ?? 0) + 1;
    map.delete(key);
    map.set(key, next);
    while (map.size > MAX_GENERATION_KEYS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const generationSnapshot = (fullKey: string, scopeKey: string, clientScopeKey: string): string =>
    `${globalGeneration}:${clientGenerations.get(clientScopeKey) ?? 0}:${convGenerations.get(scopeKey) ?? 0}:${keyGenerations.get(fullKey) ?? 0}`;

  const pruneExpired = (ts: number): void => {
    for (const [k, entry] of cache) {
      if (entry.expiresAt <= ts) cache.delete(k);
    }
  };

  const setEntry = (fullKey: string, entry: CacheEntry): void => {
    cache.delete(fullKey);
    cache.set(fullKey, entry);
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  return {
    async getOrLoad(key, loader) {
      const fullKey = makeFullKey(key.username, key.clientId, key.convId, key.queryKey);
      const scopeKey = makeConvScope(key.username, key.clientId, key.convId);
      const clientScopeKey = makeClientScope(key.username, key.clientId);
      const ts = now();

      if (!key.bypassCache) {
        const hit = cache.get(fullKey);
        if (hit && hit.expiresAt > ts) {
          // Touch LRU order.
          cache.delete(fullKey);
          cache.set(fullKey, hit);
          return hit.value;
        }
        if (hit) cache.delete(fullKey);

        const existing = inflight.get(fullKey);
        if (existing) return existing.promise;
      } else {
        // Explicit bypass (?fresh=1) invalidates any older in-flight read for this exact key
        // so a slower pre-existing loader can never overwrite the fresher response.
        bumpGenerationMap(keyGenerations, fullKey);
        cache.delete(fullKey);
        inflight.delete(fullKey);
      }

      const ttl = key.immutable ? immutableTtlMs : mutableTtlMs;
      const genBefore = generationSnapshot(fullKey, scopeKey, clientScopeKey);

      const promise = (async () => {
        const value = await loader();
        const completedAt = now();
        if (ttl > 0 && generationSnapshot(fullKey, scopeKey, clientScopeKey) === genBefore) {
          pruneExpired(completedAt);
          setEntry(fullKey, {
            scopeKey,
            clientScopeKey,
            value,
            expiresAt: completedAt + ttl,
          });
        }
        return value;
      })();

      if (!key.bypassCache) {
        const entry: InflightEntry = { scopeKey, clientScopeKey, promise };
        inflight.set(fullKey, entry);
        try {
          return await promise;
        } finally {
          if (inflight.get(fullKey) === entry) {
            inflight.delete(fullKey);
          }
        }
      }

      return await promise;
    },

    invalidateConversation(username, clientId, convId) {
      const scopeKey = makeConvScope(username, clientId, convId);
      bumpGenerationMap(convGenerations, scopeKey);
      for (const [k, entry] of cache) {
        if (entry.scopeKey === scopeKey) cache.delete(k);
      }
      for (const [k, entry] of inflight) {
        if (entry.scopeKey === scopeKey) inflight.delete(k);
      }
    },

    invalidateClient(username, clientId) {
      const clientScopeKey = makeClientScope(username, clientId);
      bumpGenerationMap(clientGenerations, clientScopeKey);
      for (const [k, entry] of cache) {
        if (entry.clientScopeKey === clientScopeKey) cache.delete(k);
      }
      for (const [k, entry] of inflight) {
        if (entry.clientScopeKey === clientScopeKey) inflight.delete(k);
      }
    },

    clear() {
      globalGeneration += 1;
      cache.clear();
      inflight.clear();
      keyGenerations.clear();
      convGenerations.clear();
      clientGenerations.clear();
    },

    size() {
      return cache.size;
    },
  };
}
