import { deriveRunConversationActivity } from "@duoflow/agent-core";
import type { AgentRun, ConversationActivityPhase } from "@duoflow/contracts";

export type OperationPointerActivity = {
  runId?: AgentRun["id"];
  surface?: "main" | "inline";
  phase: ConversationActivityPhase | "aborted";
  active: boolean;
};
export interface OperationPointerSessionSource {
  readonly documentId?: string;
  update(
    activity: OperationPointerActivity,
    actions: { hide?: () => Promise<boolean>; cancel?: () => Promise<boolean> },
  ): void;
  clear(): void;
}
export function operationPointerPresentation(
  run: AgentRun | undefined,
  stopping = false,
): OperationPointerActivity {
  if (!run) return { phase: "idle", active: false };
  const base = { runId: run.id };
  if (run.status === "completed") return { ...base, phase: "completed", active: false };
  if (run.status === "failed" || run.status === "uncertain")
    return {
      ...base,
      phase: "failed",
      active: false,
    };
  if (run.status === "aborted") return { ...base, phase: "aborted", active: false };
  if (run.status === "created" && !run.activity) return { ...base, phase: "idle", active: false };
  const activity = deriveRunConversationActivity(run);
  const phase = stopping ? "stopping" : activity.phase;
  return { ...base, phase, active: activity.active };
}
export function selectOperationPointerActivity(input: {
  main?: AgentRun;
  inline?: AgentRun;
  currentOwnerId?: AgentRun["id"];
  stopping?: ReadonlySet<string>;
}): OperationPointerActivity {
  const candidates = [
    { run: input.inline, surface: "inline" as const },
    { run: input.main, surface: "main" as const },
  ].filter((candidate) => candidate.run !== undefined);
  const owner = candidates.find(
    (candidate) =>
      candidate.run &&
      candidate.run.id === input.currentOwnerId &&
      operationPointerPresentation(candidate.run, input.stopping?.has(candidate.run.id)).active,
  );
  const selected = owner ?? candidates[0];
  return {
    ...operationPointerPresentation(
      selected?.run,
      selected?.run ? input.stopping?.has(selected.run.id) : false,
    ),
    ...(selected ? { surface: selected.surface } : {}),
  };
}
