import type {
  AgentRun,
  ConversationId,
  RunId,
  RuntimeTask,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationAutomationRepository } from "../../platform/storage/repositories";
import { isAgentRuntimeAction } from "./scheduler";

interface AgentTaskWorkflow {
  enqueueRuntimeInstruction(
    runId: RunId,
    content: string,
    runtimeTaskId: string,
    scheduledAt: number,
  ): Promise<boolean>;
  continueDraft(
    runId: RunId,
    prompt: string,
    target: NonNullable<AgentRun["target"]>,
  ): Promise<{ run: Pick<AgentRun, "id"> }>;
  continueDraftFromRuntime?(
    runId: RunId,
    prompt: string,
    target: NonNullable<AgentRun["target"]>,
  ): Promise<{ run: Pick<AgentRun, "id"> }>;
  steer(runId: RunId, message: string): void;
  waitForIdle(runId: RunId): Promise<void>;
  stop(runId: RunId, request: { kind: "programmatic"; code: string }): Promise<void>;
}

const terminalStatuses = new Set<AgentRun["status"]>(["completed", "failed", "aborted"]);

export class AgentTaskExecutor {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly workflow: AgentTaskWorkflow,
  ) {}

  async execute(
    task: RuntimeTask,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<
    | { status: "handled" }
    | { status: "failed"; error: Error }
    | { status: "deferred"; mode: "busy" | "queued" | "claim-lost"; retryAfterMs?: number }
  > {
    if (!isAgentRuntimeAction(task.action)) throw new Error("Runtime task is not an Agent action");
    if (task.conversationId === undefined)
      throw new Error("Agent runtime task requires a conversation");
    const scheduledAt = task.claim?.scheduledAt ?? task.nextRunAt;
    if (
      task.action.trigger === "queue" &&
      scheduledAt !== null &&
      task.lastQueuedOccurrenceAt !== undefined &&
      scheduledAt <= task.lastQueuedOccurrenceAt
    ) {
      return { status: "deferred", mode: "queued" };
    }
    const [conversation, latestRun] = await Promise.all([
      this.database.conversations.get(task.conversationId),
      this.latestRun(task.conversationId),
    ]);
    if (conversation === undefined || latestRun === undefined) {
      throw new Error("Runtime task conversation is unavailable");
    }
    if (await new ConversationAutomationRepository(this.database).isFrozen(task.conversationId)) {
      return { status: "deferred", mode: "busy", retryAfterMs: 5_000 };
    }
    const isDraft = latestRun.status === "created" && conversation.messageIds.length === 0;
    const active = !terminalStatuses.has(latestRun.status) && !isDraft;
    const queued =
      (await this.database.queuedInstructions
        .where("conversationId")
        .equals(task.conversationId)
        .count()) > 0 || (await this.database.queueClaims.get(task.conversationId)) !== undefined;

    if (task.action.trigger === "run-if-idle" && (active || queued)) {
      return { status: "deferred", mode: "busy", retryAfterMs: 5_000 };
    }
    if (signal.aborted) return { status: "deferred", mode: "claim-lost" };
    if (task.action.trigger === "steer" && active) {
      this.workflow.steer(latestRun.id, task.action.instruction);
      return { status: "handled" };
    }
    if (active) {
      if (scheduledAt === null) throw new Error("Runtime task scheduled occurrence is unavailable");
      await this.workflow.enqueueRuntimeInstruction(
        latestRun.id,
        task.action.instruction,
        task.id,
        scheduledAt,
      );
      if (signal.aborted) {
        // Keep the durable admission. A later claim reuses its occurrence; removing
        // here could delete the same instruction already observed by that worker.
        return { status: "deferred", mode: "claim-lost" };
      }
      return { status: "deferred", mode: "queued" };
    }
    if (latestRun.target === undefined) throw new Error("Runtime task page target is unavailable");
    const started = this.workflow.continueDraftFromRuntime
      ? await this.workflow.continueDraftFromRuntime(
          latestRun.id,
          task.action.instruction,
          latestRun.target,
        )
      : await this.workflow.continueDraft(latestRun.id, task.action.instruction, latestRun.target);
    const stopRun = () =>
      this.workflow
        .stop(started.run.id, { kind: "programmatic", code: "CLAIM_LOST" })
        .catch(() => undefined);
    if (signal.aborted) {
      await stopRun();
      return { status: "deferred", mode: "claim-lost" };
    }
    const stop = () => void stopRun();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await this.workflow.waitForIdle(started.run.id);
    } finally {
      signal.removeEventListener("abort", stop);
    }
    if (signal.aborted) return { status: "deferred", mode: "claim-lost" };
    const terminal = await this.database.runs.get(started.run.id);
    if (terminal?.status === "completed") return { status: "handled" };
    if (terminal?.status === "failed" || terminal?.status === "aborted") {
      return { status: "failed", error: new Error(`Runtime Agent ${terminal.status}`) };
    }
    return { status: "failed", error: new Error("Runtime Agent did not reach a terminal state") };
  }

  private async latestRun(conversationId: ConversationId): Promise<AgentRun | undefined> {
    const runs = await this.database.runs
      .filter((run) => run.conversationId === conversationId)
      .sortBy("updatedAt");
    return runs.at(-1);
  }
}
