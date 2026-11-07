import type { AgentRun, RemoteTask } from "@web-assist/contracts";

import type { StoredRemoteTask } from "../../platform/storage/database";

type RemoteTerminalStatus = "completed" | "failed" | "cancelled";

interface RecoveryDependencies {
  listRecoverable(): Promise<StoredRemoteTask[]>;
  prepareTarget(record: StoredRemoteTask): Promise<StoredRemoteTask>;
  recoverAcceptance(task: RemoteTask): Promise<RemoteTask>;
  refreshAcceptance(task: RemoteTask): Promise<void>;
  getRunForTask(record: StoredRemoteTask): Promise<Pick<AgentRun, "id" | "status"> | undefined>;
  resumeTask(record: StoredRemoteTask, task: RemoteTask): Promise<void>;
  recoverActiveRun(runId: AgentRun["id"]): Promise<void>;
  reportTerminal(
    taskId: string,
    status: RemoteTerminalStatus,
    payload: Record<string, unknown>,
  ): Promise<void>;
}

interface RunTerminalDependencies {
  listRecoverable(): Promise<StoredRemoteTask[]>;
  reportTerminal(
    taskId: string,
    status: RemoteTerminalStatus,
    payload: Record<string, unknown>,
  ): Promise<void>;
}

function remoteStatus(status: AgentRun["status"]): RemoteTerminalStatus | undefined {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "aborted":
      return "cancelled";
    default:
      return undefined;
  }
}

export async function recoverRemoteControlState(
  dependencies: RecoveryDependencies,
): Promise<string[]> {
  const records = await dependencies.listRecoverable();
  const results = await Promise.allSettled(
    records.map(async (stored) => {
      const record = stored.runId === undefined ? await dependencies.prepareTarget(stored) : stored;
      const recovered = await dependencies.recoverAcceptance(record.task);
      await dependencies.refreshAcceptance(recovered);

      if (record.executionStatus === "reported") return;

      switch (recovered.action) {
        case "agent.run":
        case "tab.open_run": {
          const run = await dependencies.getRunForTask(record);
          if (run === undefined) {
            await dependencies.reportTerminal(recovered.taskId, "failed", {
              error: "The persisted Remote Run is unavailable after Worker recovery",
            });
            return;
          }
          const status = remoteStatus(run.status);
          if (status !== undefined) {
            await dependencies.reportTerminal(recovered.taskId, status, {});
          } else if (run.status === "created") {
            await dependencies.resumeTask(record, recovered);
          } else if (
            run.status === "running" ||
            run.status === "waiting_model" ||
            run.status === "waiting_tool"
          ) {
            // Remote tasks have an explicit Server-side owner and must recover even when
            // the user's ordinary interrupted-run auto-resume preference is disabled.
            // The workflow applies its normal replay/uncertain policy to any active tool.
            await dependencies.recoverActiveRun(run.id);
          }
          return;
        }
        case "agent.steer":
          await dependencies.reportTerminal(recovered.taskId, "failed", {
            error: "Worker restarted before the Remote steer commit could be confirmed",
          });
          return;
      }
    }),
  );
  return results.flatMap((result, index) => {
    const record = records[index];
    return result.status === "rejected" && record !== undefined ? [record.task.taskId] : [];
  });
}

export async function reportRecoveredRunTerminal(
  run: Pick<AgentRun, "id" | "conversationId" | "status">,
  dependencies: RunTerminalDependencies,
): Promise<void> {
  const status = remoteStatus(run.status);
  if (status === undefined) return;
  const records = await dependencies.listRecoverable();
  await Promise.all(
    records
      .filter(
        ({ task, runId }) =>
          (task.action === "agent.run" || task.action === "tab.open_run") && runId === run.id,
      )
      .map(({ task }) => dependencies.reportTerminal(task.taskId, status, {})),
  );
}
