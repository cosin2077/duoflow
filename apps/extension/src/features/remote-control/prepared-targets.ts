import type { RunId } from "@duoflow/contracts";

import type { ResolvedRemoteTarget } from "./client";

export interface PreparedRemoteTarget {
  runId: RunId;
  tabId: number | undefined;
  createdTab: boolean;
}

export type PreparedRunOwnership = "none" | "draft" | "conversation";

export interface PreparedRemoteTargetDependencies {
  deleteConversation(runId: RunId): Promise<void>;
  discardDraft(runId: RunId): Promise<void>;
  closeTab(tabId: number): Promise<void>;
}

export class PreparedRemoteTargetStore {
  private readonly targets = new Map<string, PreparedRemoteTarget>();

  constructor(private readonly dependencies: PreparedRemoteTargetDependencies) {}

  get(taskId: string): PreparedRemoteTarget | undefined {
    return this.targets.get(taskId);
  }

  delete(taskId: string): void {
    this.targets.delete(taskId);
  }

  set(
    taskId: string,
    prepared: PreparedRemoteTarget,
    target: Pick<ResolvedRemoteTarget, "tabId" | "convId">,
    runOwnership: PreparedRunOwnership,
  ): ResolvedRemoteTarget {
    this.targets.set(taskId, prepared);
    return {
      ...target,
      rollback: async () => {
        if (this.targets.get(taskId) !== prepared) return;
        this.targets.delete(taskId);
        const operations: Promise<void>[] = [];
        if (runOwnership === "conversation") {
          operations.push(this.dependencies.deleteConversation(prepared.runId));
        } else if (runOwnership === "draft") {
          operations.push(this.dependencies.discardDraft(prepared.runId));
        }
        if (prepared.createdTab && prepared.tabId !== undefined) {
          operations.push(this.dependencies.closeTab(prepared.tabId));
        }
        const results = await Promise.allSettled(operations);
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length > 0) {
          throw new AggregateError(failures, "Prepared Remote Control target rollback failed");
        }
      },
    };
  }
}
