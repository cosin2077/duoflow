import type { AgentRun } from "@duoflow/contracts";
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
  previewLatestRequest?(runId: AgentRun["id"]): Promise<{ record: unknown; messageCount: number }>;
  exportLatestRequest?(runId: AgentRun["id"]): Promise<{
    downloadId: number;
    messageCount: number;
    requestId: string;
    hasRecordedExchange?: boolean | undefined;
  }>;
}

export const chromeTrajectorySource: TrajectorySource = {
  async startRecording(runId) {
    return z
      .boolean()
      .parse(await createChromeRpcClient().call("agent.trajectory.start", { runId }));
  },
  async previewLatestRequest(runId) {
    return z
      .object({ record: z.unknown(), messageCount: z.number().int().nonnegative() })
      .strict()
      .parse(await createChromeRpcClient().call("trajectory.preview-latest-request", { runId }));
  },
  async exportLatestRequest(runId) {
    return z
      .object({
        downloadId: z.number().int().nonnegative(),
        messageCount: z.number().int().nonnegative(),
        requestId: z.string().min(1),
        hasRecordedExchange: z.boolean().optional(),
      })
      .strict()
      .parse(await createChromeRpcClient().call("trajectory.export-latest-request", { runId }));
  },
  async exportConversation(runId) {
    return ExportResultSchema.parse(
      await createChromeRpcClient().call("trajectory.export-conversation", { runId }),
    );
  },
};
