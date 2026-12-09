import { classifyRecovery } from "@duoflow/agent-core";
import type {
  AgentRun,
  ConversationActivityPhase,
  ConversationId,
  RunEvent,
  RunEventType,
  RunId,
  ToolCall,
} from "@duoflow/contracts";

import type { ConversationLeaseAuthority, DuoFlowDatabase } from "../../platform/storage/database";
import { RunService, type RunServiceOptions } from "./run-service";

const terminalStatuses = new Set(["completed", "failed", "aborted"]);

/**
 * Tools whose static definition capability is `"safe"` while action-level
 * classifiers may return `"reconcile"` or `"never"`. Legacy records written
 * before `effectiveCapability` was persisted must never blindly replay as `"safe"`.
 */
export const LEGACY_DYNAMIC_REPLAY_TOOL_NAMES = new Set([
  "file_system",
  "cross_page",
  "console_logs",
  "storage",
  "global_store",
  "memo",
  "manage_skills",
  "manage_tools",
  "manage_memory",
  "manage_agent_config",
  "manage_agent_library",
  "manage_lifecycle_hooks",
  "manage_page_automations",
]);

export class AgentSupervisor {
  private constructor(
    private readonly database: DuoFlowDatabase,
    private readonly runs: RunService,
  ) {}

  static async open(
    database: DuoFlowDatabase,
    options: RunServiceOptions = {},
  ): Promise<AgentSupervisor> {
    const supervisor = new AgentSupervisor(database, new RunService(database, options));
    await supervisor.recoverInterruptedTools();
    return supervisor;
  }

  getRun(id: RunId): Promise<AgentRun | undefined> {
    return this.runs.getRun(id);
  }

  createRun(input: unknown): Promise<AgentRun> {
    return this.runs.create(input);
  }

  listRuns(): Promise<AgentRun[]> {
    return this.runs.listRuns();
  }

  listRunsByConversation(conversationId: ConversationId): Promise<AgentRun[]> {
    return this.runs.listRunsByConversation(conversationId);
  }

  deleteDraft(id: RunId): Promise<void> {
    return this.runs.deleteDraft(id);
  }

  transition(
    id: RunId,
    type: RunEventType,
    payload: Record<string, unknown> = {},
  ): Promise<AgentRun> {
    return this.runs.transition(id, type, payload);
  }

  notifyTranscriptUpdated(id: RunId, payload: Record<string, unknown> = {}): Promise<void> {
    return this.runs.notifyTranscriptUpdated(id, payload);
  }

  setActivity(id: RunId, phase: ConversationActivityPhase, detail = ""): Promise<AgentRun> {
    return this.runs.transition(id, "activity_changed", { phase, detail });
  }

  transitionWith(
    id: RunId,
    type: RunEventType,
    payload: Record<string, unknown>,
    mutate: (run: AgentRun) => AgentRun,
  ): Promise<AgentRun> {
    return this.runs.transitionWith(id, type, payload, mutate);
  }

  transitionWithConversationLease(
    id: RunId,
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    type: RunEventType,
    payload: Record<string, unknown> = {},
    mutate: (run: AgentRun) => AgentRun = (run) => run,
    now = Date.now(),
  ): Promise<AgentRun | undefined> {
    return this.runs.transitionWithConversationLease(
      id,
      conversationId,
      authority,
      type,
      payload,
      mutate,
      now,
    );
  }

  subscribe(id: RunId, cursor: number, listener: (event: RunEvent) => void): Promise<() => void> {
    return this.runs.subscribe(id, cursor, listener);
  }

  subscribeSnapshots(listener: (run: AgentRun, event: RunEvent) => void): () => void {
    return this.runs.subscribeSnapshots(listener);
  }

  private async recoverInterruptedTools(): Promise<void> {
    const pending = await this.database.toolCalls
      .where("status")
      .anyOf(["dispatched", "acknowledged"])
      .toArray();
    const uncertainByRun = new Map<RunId, ToolCall>();
    for (const tool of pending) {
      const effectiveReplay =
        tool.effectiveCapability?.replay ??
        (LEGACY_DYNAMIC_REPLAY_TOOL_NAMES.has(tool.name) && tool.capability.replay === "safe"
          ? "reconcile"
          : tool.capability.replay);
      if (classifyRecovery({ status: tool.status, replay: effectiveReplay }) === "uncertain") {
        uncertainByRun.set(tool.runId, tool);
      }
    }

    for (const [runId, tool] of uncertainByRun) {
      const run = await this.runs.getRun(runId);
      if (!run || terminalStatuses.has(run.status) || run.status === "uncertain") continue;
      await this.runs.transition(runId, "uncertain", { toolCallId: tool.id });
    }
  }
}
