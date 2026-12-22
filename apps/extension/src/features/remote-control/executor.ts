import type { RemoteTask } from "@duoflow/contracts";

import { RemoteRunCancelled } from "./run-execution";

export interface RemoteTaskExecutorDependencies {
  run(task: RemoteTask, signal: AbortSignal): Promise<void>;
  steer(task: RemoteTask, signal: AbortSignal): Promise<void>;
  openRun(
    taskId: string,
    input: { url: string; instruction: string; closeOnDone: boolean },
    signal: AbortSignal,
  ): Promise<{ status: "completed" | "failed" | "closed" | "cancelled" }>;
  claimExecution(taskId: string): Promise<boolean>;
  completeExecution(taskId: string): Promise<void>;
  failExecution(taskId: string, error: string): Promise<void>;
  cancelExecution(taskId: string): Promise<void>;
}

export class RemoteTaskExecutor {
  constructor(private readonly dependencies: RemoteTaskExecutorDependencies) {}

  async execute(
    task: RemoteTask,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<void> {
    if (!task.executionToken) throw new Error("Remote task has no execution token");
    if (!(await this.dependencies.claimExecution(task.taskId))) return;
    await this.executeClaimed(task, signal);
  }

  async resume(
    task: RemoteTask,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<void> {
    if (!task.executionToken) throw new Error("Remote task has no execution token");
    await this.executeClaimed(task, signal);
  }

  private async executeClaimed(task: RemoteTask, signal: AbortSignal): Promise<void> {
    try {
      if (signal.aborted) throw new Error("Remote task cancelled");
      switch (task.action) {
        case "agent.run":
          await this.dependencies.run(task, signal);
          break;
        case "agent.steer":
          await this.dependencies.steer(task, signal);
          break;
        case "tab.open_run": {
          if (task.openTabPrepared === true) {
            await this.dependencies.run(task, signal);
            break;
          }
          const outcome = await this.dependencies.openRun(
            task.taskId,
            {
              url: task.input.url,
              instruction: task.input.text,
              closeOnDone: true,
            },
            signal,
          );
          if (outcome.status === "cancelled") {
            await this.dependencies.cancelExecution(task.taskId);
            return;
          }
          if (outcome.status !== "completed") {
            throw new Error(`Remote background tab ${outcome.status}`);
          }
          break;
        }
      }
    } catch (error) {
      if (signal.aborted || error instanceof RemoteRunCancelled) {
        await this.dependencies.cancelExecution(task.taskId);
        return;
      }
      await this.dependencies.failExecution(
        task.taskId,
        error instanceof Error ? error.message : "Remote task execution failed",
      );
      return;
    }
    await this.dependencies.completeExecution(task.taskId);
  }
}
