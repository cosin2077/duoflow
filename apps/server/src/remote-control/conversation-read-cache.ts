/**
 * Bounded Singleflight + short-TTL read cache for remote conversation slice & detail RPCs.
 *
 * - Coalesces concurrent identical reads across multiple Admin consoles watching the same
 *   ultra-long conversation so the extension Service Worker only performs one IndexedDB slice read.
 * - Keeps a short TTL (1.5s for live tail / forward-cursor reads, 5s for historical pages and
 *   single-message detail reads) with explicit invalidation on conversation mutations, task
 *   transitions, or `?fresh=1`.
 */

const DEFAULT_MAX_ENTRIES = 256;
const DEFAULT_MUTABLE_TTL_MS = 1_500;
const DEFAULT_IMMUTABLE_TTL_MS = 5_000;

interface CacheEntry {
  readonly scopeKey: string;
  readonly clientScopeKey: string;
  readonly value: Record<string, unknown>;
  readonly expiresAt: number;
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
  const inflight = new Map<string, Promise<Record<string, unknown>>>();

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
      }

      const existing = inflight.get(fullKey);
      if (existing) return existing;

      const scopeKey = makeConvScope(key.username, key.clientId, key.convId);
      const clientScopeKey = makeClientScope(key.username, key.clientId);
      const ttl = key.immutable ? immutableTtlMs : mutableTtlMs;

      const promise = (async () => {
        const value = await loader();
        const completedAt = now();
        if (ttl > 0) {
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

      inflight.set(fullKey, promise);
      try {
        return await promise;
      } finally {
        if (inflight.get(fullKey) === promise) {
          inflight.delete(fullKey);
        }
      }
    },

    invalidateConversation(username, clientId, convId) {
      const scopeKey = makeConvScope(username, clientId, convId);
      for (const [k, entry] of cache) {
        if (entry.scopeKey === scopeKey) cache.delete(k);
      }
    },

    invalidateClient(username, clientId) {
      const clientScopeKey = makeClientScope(username, clientId);
      for (const [k, entry] of cache) {
        if (entry.clientScopeKey === clientScopeKey) cache.delete(k);
      }
    },

    clear() {
      cache.clear();
      inflight.clear();
    },

    size() {
      return cache.size;
    },
  };
}
