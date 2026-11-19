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

/** Same conversation and run revision — i.e. a re-delivery rather than a new commit. */
function isSameSnapshotVersion(
  current: AgentSessionSnapshot,
  next: AgentSessionSnapshot,
): boolean {
  return (
    current.conversation.id === next.conversation.id &&
    current.conversation.revision === next.conversation.revision &&
    current.run.id === next.run.id &&
    current.run.revision === next.run.revision
  );
}

/**
 * Dedupe by conversation, drop stale receipts, and keep newest-first ordering. Returns the same
 * array identity when nothing changed so callers do not re-render for a no-op flush.
 */
export function mergeSnapshotIntoList(
  list: readonly AgentSessionSnapshot[],
  snapshot: AgentSessionSnapshot,
): AgentSessionSnapshot[] {
  const index = list.findIndex(({ conversation }) => conversation.id === snapshot.conversation.id);
  if (index < 0) {
    return [...list, snapshot].sort(
      (left, right) => right.conversation.updatedAt - left.conversation.updatedAt,
    );
  }
  const previous = list[index];
  // A stale receipt and a re-delivery of the same revision both leave the list untouched.
  if (previous && (isOlderSnapshot(previous, snapshot) || isSameSnapshotVersion(previous, snapshot)))
    return list as AgentSessionSnapshot[];
  return list
    .map((entry, position) => (position === index ? snapshot : entry))
    .sort((left, right) => right.conversation.updatedAt - left.conversation.updatedAt);
}

/** Merge a freshly listed library into the cached one without rewinding live entries. */
export function mergeSnapshotLists(
  cached: readonly AgentSessionSnapshot[],
  listed: readonly AgentSessionSnapshot[],
): AgentSessionSnapshot[] {
  const latest = new Map(cached.map((entry) => [entry.conversation.id, entry]));
  return listed
    .map((entry) => {
      const current = latest.get(entry.conversation.id);
      return current && isOlderSnapshot(current, entry) ? current : entry;
    })
    .sort((left, right) => right.conversation.updatedAt - left.conversation.updatedAt);
}
