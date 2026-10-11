import {
  type AgentEnvironmentContext,
  type AgentRun,
  type AgentSessionSnapshot,
  AgentSessionSnapshotSchema,
  type CanonicalMessage,
  type QueuedInstruction,
  type QueuedInstructionId,
  QueuedInstructionSchema,
  type RunEventType,
  type ToolCall,
  ToolCallSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { subscribeChromeRunSnapshots } from "../../platform/messaging/streams";
import type { ApprovalSelection, ApprovalViewReport } from "../tools/approval-scope";
import { type TaskCriterion, type TaskOutcome, TaskOutcomeSchema } from "./task-outcome";

export interface AgentSource {
  current(): Promise<AgentSessionSnapshot | undefined>;
  list(): Promise<AgentSessionSnapshot[]>;
  create(
    conversationId?: import("@web-assist/contracts").ConversationId,
  ): Promise<AgentSessionSnapshot>;
  start(
    prompt: string,
    draftRunId?: AgentRun["id"],
    artifactIds?: CanonicalMessage["artifactIds"],
    environment?: AgentEnvironmentContext,
    conversationId?: import("@web-assist/contracts").ConversationId,
  ): Promise<AgentSessionSnapshot>;
  rename(runId: AgentRun["id"], title: string): Promise<AgentSessionSnapshot>;
  setMessageCollapsed(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
    collapsed: boolean,
  ): Promise<AgentSessionSnapshot>;
  getAutoSteeringPrompt(
    runId: AgentRun["id"],
  ): Promise<{ text: string; source: "session" | "global" | "builtin" }>;
  setAutoSteeringPrompt(
    runId: AgentRun["id"],
    prompt: string | undefined,
  ): Promise<AgentSessionSnapshot>;
  getConversationModel?(
    runId: AgentRun["id"],
  ): Promise<{ model: string; defaultModel: string; source: "session" | "default" }>;
  setConversationPermission?(
    runId: AgentRun["id"],
    mode: import("@web-assist/contracts").RunMode | undefined,
  ): Promise<AgentSessionSnapshot>;
  setConversationModel?(
    runId: AgentRun["id"],
    model: string | undefined,
  ): Promise<AgentSessionSnapshot>;
  delete(runId: AgentRun["id"]): Promise<void>;
  compact(runId: AgentRun["id"], mode?: "normal" | "super"): Promise<AgentSessionSnapshot>;
  retryConversationSave(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  dismissTaskError(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  fork(runId: AgentRun["id"], messageId: CanonicalMessage["id"]): Promise<AgentSessionSnapshot>;
  restart(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
    input: { action: "edit"; prompt: string } | { action: "regenerate" },
  ): Promise<AgentSessionSnapshot>;
  get(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined>;
  recoveryPending(runId: AgentRun["id"]): Promise<boolean>;
  resolveRecovery(
    runId: AgentRun["id"],
    decision: "resume" | "discard",
  ): Promise<AgentSessionSnapshot>;
  steer(runId: AgentRun["id"], message: string): Promise<void>;
  listQueue(runId: AgentRun["id"]): Promise<QueuedInstruction[]>;
  enqueue(
    runId: AgentRun["id"],
    content: string,
    researchMode?: boolean,
  ): Promise<QueuedInstruction>;
  updateQueued(
    runId: AgentRun["id"],
    instructionId: QueuedInstructionId,
    content: string,
    researchMode?: boolean,
  ): Promise<QueuedInstruction>;
  removeQueued(runId: AgentRun["id"], instructionId: QueuedInstructionId): Promise<void>;
  reorderQueue(
    runId: AgentRun["id"],
    instructionIds: QueuedInstructionId[],
  ): Promise<QueuedInstruction[]>;
  steerQueued(runId: AgentRun["id"], instructionId: QueuedInstructionId): Promise<void>;
  runQueued(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  stop(runId: AgentRun["id"]): Promise<void>;
  getPendingApproval?(runId: AgentRun["id"]): Promise<ToolCall | undefined>;
  reportApprovalView?(report: ApprovalViewReport): Promise<void>;
  getTaskOutcome?(runId: AgentRun["id"]): Promise<TaskOutcome | undefined>;
  configureTaskOutcome?(runId: AgentRun["id"], criteria: TaskCriterion[]): Promise<TaskOutcome>;
  evaluateTaskOutcome?(runId: AgentRun["id"]): Promise<TaskOutcome>;
  resolveApproval?(
    runId: AgentRun["id"],
    decision: "approve" | "reject",
    selection?: ApprovalSelection,
  ): Promise<void>;
  subscribe(listener: (run: AgentRun, eventType?: RunEventType) => void): () => void;
}

function parseOptionalSnapshot(value: unknown): AgentSessionSnapshot | undefined {
  return value === undefined || value === null
    ? undefined
    : AgentSessionSnapshotSchema.parse(value);
}

export const chromeAgentSource: AgentSource = {
  async setConversationPermission(runId, mode) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.permission.set", {
        runId,
        ...(mode === undefined ? {} : { mode }),
      }),
    );
  },
  async getConversationModel(runId) {
    return z
      .object({
        model: z.string(),
        defaultModel: z.string(),
        source: z.enum(["session", "default"]),
      })
      .parse(await createChromeRpcClient().call("agent.model.get", { runId }));
  },
  async setConversationModel(runId, model) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.model.set", {
        runId,
        ...(model === undefined ? {} : { model }),
      }),
    );
  },
  async getTaskOutcome(runId) {
    const result = await createChromeRpcClient().call("agent.task-outcome.get", { runId });
    return result === undefined || result === null ? undefined : TaskOutcomeSchema.parse(result);
  },
  async configureTaskOutcome(runId, criteria) {
    return TaskOutcomeSchema.parse(
      await createChromeRpcClient().call("agent.task-outcome.configure", { runId, criteria }),
    );
  },
  async evaluateTaskOutcome(runId) {
    return TaskOutcomeSchema.parse(
      await createChromeRpcClient().call("agent.task-outcome.evaluate", { runId }),
    );
  },
  async current() {
    return parseOptionalSnapshot(await createChromeRpcClient().call("agent.current", {}));
  },
  async list() {
    return AgentSessionSnapshotSchema.array().parse(
      await createChromeRpcClient().call("agent.list", {}),
    );
  },
  async create(conversationId) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call(
        "agent.new",
        conversationId === undefined ? {} : { conversationId },
      ),
    );
  },
  async start(prompt, draftRunId, artifactIds = [], environment, conversationId) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.start", {
        prompt,
        ...(draftRunId === undefined ? {} : { runId: draftRunId }),
        artifactIds,
        ...(environment === undefined ? {} : { environment }),
        ...(conversationId === undefined ? {} : { conversationId }),
      }),
    );
  },
  async rename(runId, title) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.rename", { runId, title }),
    );
  },
  async setMessageCollapsed(runId, messageId, collapsed) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.message.collapse", {
        runId,
        messageId,
        collapsed,
      }),
    );
  },
  async getAutoSteeringPrompt(runId) {
    return z
      .object({ text: z.string(), source: z.enum(["session", "global", "builtin"]) })
      .parse(await createChromeRpcClient().call("agent.auto-steering-prompt.get", { runId }));
  },
  async setAutoSteeringPrompt(runId, prompt) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.auto-steering-prompt.set", {
        runId,
        ...(prompt === undefined ? {} : { prompt }),
      }),
    );
  },
  async delete(runId) {
    await createChromeRpcClient().call("agent.delete", { runId });
  },
  async compact(runId, mode = "normal") {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.compact", { runId, mode }),
    );
  },
  async retryConversationSave(runId) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.save.retry", { runId }),
    );
  },
  async dismissTaskError(runId) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.error.dismiss", { runId }),
    );
  },
  async fork(runId, messageId) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.fork", { runId, messageId }),
    );
  },
  async restart(runId, messageId, input) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.restart", { runId, messageId, ...input }),
    );
  },
  async get(runId) {
    return parseOptionalSnapshot(await createChromeRpcClient().call("agent.get", { runId }));
  },
  async recoveryPending(runId) {
    return z.boolean().parse(await createChromeRpcClient().call("agent.recovery.get", { runId }));
  },
  async resolveRecovery(runId, decision) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.recovery.resolve", { runId, decision }),
    );
  },
  async steer(runId, message) {
    await createChromeRpcClient().call("agent.steer", { runId, message });
  },
  async listQueue(runId) {
    return QueuedInstructionSchema.array().parse(
      await createChromeRpcClient().call("agent.queue.list", { runId }),
    );
  },
  async enqueue(runId, content, researchMode) {
    return QueuedInstructionSchema.parse(
      await createChromeRpcClient().call("agent.queue.add", {
        runId,
        content,
        ...(researchMode === undefined ? {} : { researchMode }),
      }),
    );
  },
  async updateQueued(runId, instructionId, content, researchMode) {
    return QueuedInstructionSchema.parse(
      await createChromeRpcClient().call("agent.queue.update", {
        runId,
        instructionId,
        content,
        ...(researchMode === undefined ? {} : { researchMode }),
      }),
    );
  },
  async removeQueued(runId, instructionId) {
    await createChromeRpcClient().call("agent.queue.remove", { runId, instructionId });
  },
  async reorderQueue(runId, instructionIds) {
    return QueuedInstructionSchema.array().parse(
      await createChromeRpcClient().call("agent.queue.reorder", { runId, instructionIds }),
    );
  },
  async steerQueued(runId, instructionId) {
    await createChromeRpcClient().call("agent.queue.steer", { runId, instructionId });
  },
  async runQueued(runId) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.queue.run", { runId }),
    );
  },
  async stop(runId) {
    await createChromeRpcClient().call("agent.stop", { runId });
  },
  async getPendingApproval(runId) {
    const value = await createChromeRpcClient().call("agent.approval.get", { runId });
    return value === undefined ? undefined : ToolCallSchema.parse(value);
  },
  async reportApprovalView(report) {
    await createChromeRpcClient().call("agent.approval.view", report);
  },
  async resolveApproval(runId, decision, selection) {
    await createChromeRpcClient().call("agent.approval.resolve", {
      runId,
      decision,
      ...(selection === undefined ? {} : { selection }),
    });
  },
  subscribe: subscribeChromeRunSnapshots,
};
