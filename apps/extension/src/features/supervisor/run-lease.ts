export interface KeyedRunLeaseOptions<Key> {
  /**
   * Called when one key's chain already holds more operations than this. The chain is
   * intentionally unbounded (a legitimate long write must not be dropped), so this is a
   * signal for the caller to record a trajectory event / warn, not a cap.
   */
  onQueueDepth?: (key: Key, depth: number) => void;
  /** Depth at which onQueueDepth fires. Defaults to 32. */
  queueDepthWarnAt?: number;
}

/**
 * Serializes async work per key by chaining promises.
 *
 * The chain is never bounded: dropping an operation would silently lose a persistence write,
 * which is worse than queueing it. What was missing is observability — a single operation that
 * never settles (stuck IndexedDB transaction, an awaited promise nobody aborts) stalls every
 * later call for that key with no signal at all, so the depth is reported instead.
 */
export class KeyedRunLease<Key> {
  private readonly queues = new Map<Key, Promise<void>>();
  private readonly depths = new Map<Key, number>();
  private readonly options: KeyedRunLeaseOptions<Key>;

  constructor(options: KeyedRunLeaseOptions<Key> = {}) {
    this.options = options;
  }

  /** Operations currently queued (including the running one) for a key. */
  depth(key: Key): number {
    return this.depths.get(key) ?? 0;
  }

  run<T>(key: Key, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const depth = (this.depths.get(key) ?? 0) + 1;
    this.depths.set(key, depth);
    const warnAt = this.options.queueDepthWarnAt ?? 32;
    if (depth > warnAt) this.options.onQueueDepth?.(key, depth);
    const result = previous.catch(() => undefined).then(operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, settled);
    void settled.finally(() => {
      if (this.queues.get(key) === settled) this.queues.delete(key);
      const remaining = (this.depths.get(key) ?? 1) - 1;
      if (remaining <= 0) this.depths.delete(key);
      else this.depths.set(key, remaining);
    });
    return result;
  }
}
