import type { AgentRun } from "@web-assist/contracts";

const TERMINAL_RUN_STATUSES = new Set<AgentRun["status"]>(["completed", "failed", "aborted"]);

export function isTerminalRunStatus(status: AgentRun["status"]): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

/**
 * Total-order preference between two runs belonging to the same conversation.
 *
 * After an "interrupt + continue" cycle, a single conversation owns multiple `AgentRun` records
 * (e.g. an older `aborted` run and a newer `paused`/`running`/`completed` run). Every layer
 * (workflow, port replay, side panel stream & history sync) MUST agree on which run is canonical:
 *
 * 1. For the same `run.id`, higher `revision` -> higher `eventSequence` -> higher/equal `updatedAt`.
 * 2. Across different `run.id`s in the same conversation, any non-terminal run (`running`, `paused`,
 *    `waiting_*`, `uncertain`, `created`) strictly beats a terminal run (`completed`, `failed`,
 *    `aborted`) so late cleanup writes or timestamp ties on an old run can never shadow a live run.
 * 3. Otherwise, higher `updatedAt` -> higher `createdAt` -> higher `revision` -> higher
 *    `eventSequence`.
 */
export function shouldPreferConversationRun(candidate: AgentRun, existing: AgentRun): boolean {
  if (candidate.id === existing.id) {
    if (candidate.revision !== existing.revision) return candidate.revision > existing.revision;
    if (candidate.eventSequence !== existing.eventSequence)
      return candidate.eventSequence > existing.eventSequence;
    return candidate.updatedAt >= existing.updatedAt;
  }
  const existingNonTerminal = !isTerminalRunStatus(existing.status);
  const candidateNonTerminal = !isTerminalRunStatus(candidate.status);
  if (existingNonTerminal && !candidateNonTerminal) return false;
  if (!existingNonTerminal && candidateNonTerminal) return true;
  if (candidate.updatedAt !== existing.updatedAt) return candidate.updatedAt > existing.updatedAt;
  if (candidate.createdAt !== existing.createdAt) return candidate.createdAt > existing.createdAt;
  if (candidate.revision !== existing.revision) return candidate.revision > existing.revision;
  return candidate.eventSequence > existing.eventSequence;
}

/**
 * Picks the single canonical run for each conversation, ordered newest-first by `updatedAt`.
 */
export function selectCanonicalRunsByConversation(
  runs: readonly AgentRun[],
): Map<string, AgentRun> {
  const best = new Map<string, AgentRun>();
  for (const run of runs) {
    const current = best.get(run.conversationId);
    if (!current || shouldPreferConversationRun(run, current)) {
      best.set(run.conversationId, run);
    }
  }
  const ordered = [...best.values()].sort((left, right) => {
    if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;
    return right.createdAt - left.createdAt;
  });
  return new Map(ordered.map((run) => [run.conversationId, run]));
}

export function pickCanonicalConversationRun(
  runs: readonly AgentRun[],
  conversationId: string,
): AgentRun | undefined {
  let chosen: AgentRun | undefined;
  for (const run of runs) {
    if (run.conversationId !== conversationId) continue;
    if (!chosen || shouldPreferConversationRun(run, chosen)) {
      chosen = run;
    }
  }
  return chosen;
}
