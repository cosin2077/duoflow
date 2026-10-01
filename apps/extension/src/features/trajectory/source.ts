import type { AgentRun } from "@web-assist/contracts";
import { z } from "zod";
import { createChromeRpcClient } from "../../platform/messaging/client";

const ExportResultSchema = z
  .object({
    downloadId: z.number().int().nonnegative(),
    traceCount: z.number().int().nonnegative(),
  })
  .strict();

export interface TrajectorySource {
  startRecording(runId: AgentRun["id"]): Promise<boolean>;
  exportConversation(runId: AgentRun["id"]): Promise<{ downloadId: number; traceCount: number }>;
}

export const chromeTrajectorySource: TrajectorySource = {
  async startRecording(runId) {
    return z
      .boolean()
      .parse(await createChromeRpcClient().call("agent.trajectory.start", { runId }));
  },
  async exportConversation(runId) {
    return ExportResultSchema.parse(
      await createChromeRpcClient().call("trajectory.export-conversation", { runId }),
    );
  },
};
