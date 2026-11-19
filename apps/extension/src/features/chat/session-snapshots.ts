import type { AgentSessionSnapshot } from "@web-assist/contracts";

/**
 * Revisions are monotonic per conversation, and per run inside a conversation. A receipt read
 * before a newer snapshot was committed must not replace it, otherwise streaming text runs
 * backwards.
 */
export function isOlderSnapshot(
  current: AgentSessionSnapshot | undefined,
  next: AgentSessionSnapshot,
): boolean {
  return (
    current?.conversation.id === next.conversation.id &&
    (current.conversation.revision > next.conversation.revision ||
      (current.conversation.revision === next.conversation.revision &&
        current.run.id === next.run.id &&
        current.run.revision > next.run.revision))
  );
}

/**
 * Dedupe by conversation, drop stale receipts, and keep newest-first ordering. Returns the same
 * array identity when nothing changed so callers do not re-render for a no-op flush.
 */
export function mergeSnapshotIntoList(
  list: AgentSessionSnapshot[],
  snapshot: AgentSessionSnapshot,
): AgentSessionSnapshot[] {
  const previous = list.find(({ conversation }) => conversation.id === snapshot.conversation.id);
  if (previous === snapshot || isOlderSnapshot(previous, snapshot)) return list;
  return [
    snapshot,
    ...list.filter(({ conversation }) => conversation.id !== snapshot.conversation.id),
  ].sort((left, right) => right.conversation.updatedAt - left.conversation.updatedAt);
}

/** Merge a freshly listed library into the cached one without rewinding live entries. */
export function mergeSnapshotLists(
  cached: readonly AgentSessionSnapshot[],
  listed: readonly AgentSessionSnapshot[],
): AgentSessionSnapshot[] {
  const latest = new Map(cached.map((entry) => [entry.conversation.id, entry]));
  const merged = new Map<AgentSessionSnapshot["conversation"]["id"], AgentSessionSnapshot>();
  for (const entry of listed) {
    const id = entry.conversation.id;
    const previous = merged.get(id) ?? latest.get(id);
    merged.set(id, previous && isOlderSnapshot(previous, entry) ? previous : entry);
  }
  return [...merged.values()].sort(
    (left, right) => right.conversation.updatedAt - left.conversation.updatedAt,
  );
}
