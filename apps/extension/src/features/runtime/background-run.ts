import type { AgentRun } from "@duoflow/contracts";
import { z } from "zod";

export const BackgroundStateSchema = z.enum(["working", "approval", "paused", "uncertain"]);
export type BackgroundState = z.infer<typeof BackgroundStateSchema>;

/** Execution state is independent of task delivery, transport, and tab focus. */
export function backgroundState(
  run: Pick<AgentRun, "status" | "activity">,
): BackgroundState | undefined {
  switch (run.status) {
    case "completed":
    case "failed":
    case "aborted":
    case "created":
      return undefined;
    case "uncertain":
      return "uncertain";
    default:
      if (run.activity?.phase === "approval") return "approval";
      return run.status === "paused" ? "paused" : "working";
  }
}
