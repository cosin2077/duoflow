import type { AgentSessionSnapshot } from "@web-assist/contracts";
import { shouldPreferConversationRun } from "../agent/canonical-run";

/**
 * Revisions are monotonic per conversation, and per run inside a conversation. A receipt read
 * before a newer snapshot was committed must not replace it, otherwise streaming text runs
 * backwards. When two snapshots share the same conversation revision but point to different runs
 * (for example after an interrupt/continue cycle), canonical run precedence decides.
 */
export function isOlderSnapshot(
  current: AgentSessionSnapshot | undefined,
  next: AgentSessionSnapshot,
): boolean {
  if (current?.conversation.id !== next.conversation.id) return false;
  if (current.conversation.revision > next.conversation.revision) return true;
  if (current.conversation.revision < next.conversation.revision) return false;
  if (current.run.id === next.run.id) return current.run.revision > next.run.revision;
  return !shouldPreferConversationRun(next.run, current.run);
}

function compareSnapshotsByCreatedAtDesc(
  left: AgentSessionSnapshot,
  right: AgentSessionSnapshot,
): number {
  if (right.conversation.createdAt !== left.conversation.createdAt) {
    return right.conversation.createdAt - left.conversation.createdAt;
  }
  return right.conversation.id.localeCompare(left.conversation.id);
}

/**
 * Dedupe by conversation, drop stale receipts, and keep stable createdAt newest-first ordering
 * so concurrently running conversations never jump around as agent messages stream in.
 * Returns the same array identity when nothing changed so callers do not re-render for a no-op flush.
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
  ].sort(compareSnapshotsByCreatedAtDesc);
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
  return [...merged.values()].sort(compareSnapshotsByCreatedAtDesc);
}
