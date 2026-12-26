import {
  type AgentEnvironmentContext,
  type AgentHistorySearchHit,
  AgentHistorySearchHitSchema,
  type AgentRun,
  type AgentSessionSnapshot,
  AgentSessionSnapshotSchema,
  type AgentStatusSummary,
  AgentStatusSummarySchema,
  AgentTaskTitleEntrySchema,
  type CanonicalMessage,
  type QueuedInstruction,
  type QueuedInstructionId,
  QueuedInstructionSchema,
  type RunEventType,
  RunIdSchema,
  type ToolCall,
  ToolCallSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import { createChromeRpcClient } from "../../platform/messaging/client";
import {
  type RunSnapshotPreFilter,
  subscribeChromeRunSnapshots,
} from "../../platform/messaging/streams";
import { type BackgroundState, BackgroundStateSchema } from "../runtime/background-run";
import type { ApprovalSelection, ApprovalViewReport } from "../tools/approval-scope";
import type {
  ManualLiveStateSnapshot,
  ManualLiveStopReason,
} from "../vision-stream/manual-live-session";
import { type TaskCriterion, type TaskOutcome, TaskOutcomeSchema } from "./task-outcome";

export const MANUAL_LIVE_STATE_BROADCAST_TYPE = "duoflow.live.state" as const;
export const MANUAL_LIVE_PORT = "duoflow.live.port" as const;

export type { AgentStatusSummary };
export type HistorySearchHit = AgentHistorySearchHit;

export interface ActiveBackgroundTabTask {
  state?: BackgroundState;
  channel?: "remote" | "a2a" | "window" | "tab";
  id: string;
  sourceRunId: AgentRun["id"];
  childRunId?: AgentRun["id"];
  tabId?: number;
  url: string;
  host: string;
  status: "preparing" | "active";
  phase: string;
  createdAt: number;
}

export interface AgentSource {
  getStatusSummary?(tabId?: number): Promise<AgentStatusSummary>;
  detachTask?(run: AgentRun, environment: "tab" | "window"): Promise<void>;
  listBackgroundTabTasks?(): Promise<ActiveBackgroundTabTask[]>;
  stopBackgroundTabTask?(id: string): Promise<boolean>;
  getTabId?(): Promise<number | undefined>;
  listContextTabs?(): Promise<Array<{ id: number; title: string; url: string }>>;
  readContextTab?(tabId: number): Promise<{ title: string; url: string; text: string }>;
  current(): Promise<AgentSessionSnapshot | undefined>;
  list(): Promise<AgentSessionSnapshot[]>;
  listHistory?(): Promise<AgentSessionSnapshot[]>;
  searchHistory?(query: string): Promise<HistorySearchHit[]>;
  getHistory?(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined>;
  renameHistory?(runId: AgentRun["id"], title: string): Promise<AgentSessionSnapshot>;
  pinHistory?(runId: AgentRun["id"], pinned: boolean): Promise<AgentSessionSnapshot>;
  deleteHistory?(runId: AgentRun["id"]): Promise<void>;
  listTaskTitles?(): Promise<Array<{ runId: AgentRun["id"]; title?: string }>>;
  create(
    conversationId?: import("@duoflow/contracts").ConversationId,
    options?: { reuseEmpty?: boolean },
  ): Promise<AgentSessionSnapshot>;
  start(
    prompt: string,
    draftRunId?: AgentRun["id"],
    artifactIds?: readonly CanonicalMessage["artifactIds"][number][],
    environment?: AgentEnvironmentContext,
    conversationId?: import("@duoflow/contracts").ConversationId,
    pageBinding?: { url: string; previousTabId?: number },
  ): Promise<AgentSessionSnapshot>;
  rename(runId: AgentRun["id"], title: string): Promise<AgentSessionSnapshot>;
  pin?(runId: AgentRun["id"], pinned: boolean): Promise<AgentSessionSnapshot>;
  setMessageCollapsed(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
    collapsed: boolean,
  ): Promise<AgentSessionSnapshot>;
  dismissNoticeMessage?(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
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
    mode: import("@duoflow/contracts").RunMode | undefined,
  ): Promise<AgentSessionSnapshot>;
  setConversationModel?(
    runId: AgentRun["id"],
    model: string | undefined,
  ): Promise<AgentSessionSnapshot>;
  setConversationReasoningEffort?(
    runId: AgentRun["id"],
    reasoningEffort: import("@duoflow/contracts").ReasoningEffort | undefined,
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
  steer(
    runId: AgentRun["id"],
    message: string,
    artifactIds?: readonly CanonicalMessage["artifactIds"][number][],
  ): Promise<boolean | void>;
  interruptSteer?(runId: AgentRun["id"]): Promise<boolean>;
  listQueue(runId: AgentRun["id"]): Promise<QueuedInstruction[]>;
  enqueue(
    runId: AgentRun["id"],
    content: string,
    researchMode?: boolean,
    artifactIds?: readonly CanonicalMessage["artifactIds"][number][],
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
  runQueued(
    runId: AgentRun["id"],
    pageBinding?: { url: string; previousTabId?: number },
  ): Promise<AgentSessionSnapshot>;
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
  getLiveState?(): Promise<ManualLiveStateSnapshot>;
  startLive?(input?: {
    conversationId?: import("@duoflow/contracts").ConversationId | undefined;
    runId?: AgentRun["id"] | undefined;
    mode?: import("@duoflow/contracts").RunMode | undefined;
    recommendedMode?: "live" | "duplex" | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }>;
  sendLive?(input: {
    text: string;
    conversationId?: import("@duoflow/contracts").ConversationId | undefined;
    runId?: AgentRun["id"] | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }>;
  stopLive?(reason?: ManualLiveStopReason): Promise<ManualLiveStateSnapshot>;
  declineLiveHandoff?(
    conversationId: import("@duoflow/contracts").ConversationId,
  ): Promise<{ declinedInSession: true }>;
  subscribe(
    listener: (run: AgentRun, eventType?: RunEventType) => void,
    preFilter?: RunSnapshotPreFilter,
  ): () => void;
}

function parseOptionalSnapshot(value: unknown): AgentSessionSnapshot | undefined {
  return value === undefined || value === null
    ? undefined
    : AgentSessionSnapshotSchema.parse(value);
}

/** Bind a side-panel task to its selected tab independently of browsing focus. Pass `null` for explicitly unbound Side Panel RPCs. */
export function createChromeAgentSource(
  targetTabId?: number | null,
  contextOnly = false,
): AgentSource {
  const projection = contextOnly ? { contextOnly: true } : {};
  const client = () => createChromeRpcClient(targetTabId);
  const listSnapshots = async (method: "agent.list" | "agent.history.list") => {
    const entries = z.array(z.unknown()).parse(await client().call(method, {}));
    return entries.flatMap((entry, index) => {
      const parsed = AgentSessionSnapshotSchema.safeParse(entry);
      if (parsed.success) return [parsed.data];
      // The snapshot can contain user content: log the position, never the payload.
      console.warn("[duoflow] 跳过无效的任务快照", { index });
      return [];
    });
  };
  return {
    async getStatusSummary(tabId) {
      return AgentStatusSummarySchema.parse(
        await client().call("agent.status.summary", tabId === undefined ? {} : { tabId }),
      );
    },
    async detachTask(run, environment) {
      await client().call("system.background-tabs.detach", {
        runId: run.id,
        environment,
        ...(run.target ? { tabId: run.target.tabId, documentId: run.target.documentId } : {}),
      });
    },
    async listBackgroundTabTasks() {
      const schema = z.array(
        z
          .object({
            id: z.string(),
            sourceRunId: RunIdSchema,
            childRunId: RunIdSchema.optional(),
            tabId: z.number().int().optional(),
            url: z.string(),
            host: z.string(),
            status: z.enum(["preparing", "active"]),
            state: BackgroundStateSchema.optional(),
            channel: z.enum(["remote", "a2a", "window", "tab"]).optional(),
            phase: z.string(),
            createdAt: z.number(),
          })
          .strict(),
      );
      const entries = schema.parse(await client().call("system.background-tabs.list", {}));
      return entries.map((entry) => ({
        id: entry.id,
        sourceRunId: entry.sourceRunId,
        ...(entry.state ? { state: entry.state } : {}),
        ...(entry.channel ? { channel: entry.channel } : {}),
        ...(entry.childRunId === undefined ? {} : { childRunId: entry.childRunId }),
        ...(entry.tabId === undefined ? {} : { tabId: entry.tabId }),
        url: entry.url,
        host: entry.host,
        status: entry.status,
        phase: entry.phase,
        createdAt: entry.createdAt,
      }));
    },
    async stopBackgroundTabTask(id) {
      const result = z
        .object({ stopped: z.boolean() })
        .parse(await client().call("system.background-tabs.stop", { id }));
      return result.stopped;
    },
    async listContextTabs() {
      return z
        .array(z.object({ id: z.number(), title: z.string(), url: z.string() }))
        .parse(await client().call("agent.context.tabs", {}));
    },
    async readContextTab(tabId) {
      return z
        .object({ title: z.string(), url: z.string(), text: z.string() })
        .parse(await client().call("agent.context.read", { tabId }));
    },
    async getTabId() {
      if (targetTabId === null) return undefined;
      return targetTabId ?? (await chrome.runtime.sendMessage({ type: "wa.active-run.tab" }));
    },
    async setConversationPermission(runId, mode) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.permission.set", {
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
        .parse(await client().call("agent.model.get", { runId }));
    },
    async setConversationModel(runId, model) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.model.set", {
          runId,
          ...(model === undefined ? {} : { model }),
        }),
      );
    },
    async setConversationReasoningEffort(runId, reasoningEffort) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.reasoning.set", {
          runId,
          ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        }),
      );
    },
    async getTaskOutcome(runId) {
      const result = await client().call("agent.task-outcome.get", { runId });
      return result === undefined || result === null ? undefined : TaskOutcomeSchema.parse(result);
    },
    async configureTaskOutcome(runId, criteria) {
      return TaskOutcomeSchema.parse(
        await client().call("agent.task-outcome.configure", { runId, criteria }),
      );
    },
    async evaluateTaskOutcome(runId) {
      return TaskOutcomeSchema.parse(await client().call("agent.task-outcome.evaluate", { runId }));
    },
    async current() {
      return parseOptionalSnapshot(await client().call("agent.current", {}));
    },
    async listTaskTitles() {
      const entries = z
        .array(AgentTaskTitleEntrySchema)
        .parse(await client().call("agent.task-titles", {}));
      return entries.map((entry) => ({
        runId: entry.runId,
        ...(entry.title === undefined ? {} : { title: entry.title }),
      }));
    },
    list: () => listSnapshots("agent.list"),
    listHistory: () => listSnapshots("agent.history.list"),
    async searchHistory(query) {
      return z
        .array(AgentHistorySearchHitSchema)
        .parse(await client().call("agent.history.search", { query }));
    },
    async getHistory(runId) {
      return parseOptionalSnapshot(
        await client().call("agent.history.get", { runId, ...projection }),
      );
    },
    async renameHistory(runId, title) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.history.rename", { runId, title }),
      );
    },
    async pinHistory(runId, pinned) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.history.pin", { runId, pinned }),
      );
    },
    async deleteHistory(runId) {
      await client().call("agent.history.delete", { runId });
    },
    async create(conversationId, options) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.new", {
          ...(conversationId === undefined ? {} : { conversationId }),
          ...(options?.reuseEmpty === true ? { reuseEmpty: true } : {}),
        }),
      );
    },
    async start(prompt, draftRunId, artifactIds = [], environment, conversationId, pageBinding) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.start", {
          ...projection,
          prompt,
          ...(draftRunId === undefined ? {} : { runId: draftRunId }),
          artifactIds,
          ...(environment === undefined ? {} : { environment }),
          ...(conversationId === undefined ? {} : { conversationId }),
          ...(pageBinding === undefined ? {} : { pageBinding }),
        }),
      );
    },
    async rename(runId, title) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.rename", { runId, title }),
      );
    },
    async pin(runId, pinned) {
      return AgentSessionSnapshotSchema.parse(await client().call("agent.pin", { runId, pinned }));
    },
    async setMessageCollapsed(runId, messageId, collapsed) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.message.collapse", {
          runId,
          messageId,
          collapsed,
        }),
      );
    },
    async dismissNoticeMessage(runId, messageId) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.message.dismiss-notice", {
          runId,
          messageId,
        }),
      );
    },
    async getAutoSteeringPrompt(runId) {
      return z
        .object({ text: z.string(), source: z.enum(["session", "global", "builtin"]) })
        .parse(await client().call("agent.auto-steering-prompt.get", { runId }));
    },
    async setAutoSteeringPrompt(runId, prompt) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.auto-steering-prompt.set", {
          runId,
          ...(prompt === undefined ? {} : { prompt }),
        }),
      );
    },
    async delete(runId) {
      await client().call("agent.delete", { runId });
    },
    async compact(runId, mode = "normal") {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.compact", { runId, mode }),
      );
    },
    async retryConversationSave(runId) {
      return AgentSessionSnapshotSchema.parse(await client().call("agent.save.retry", { runId }));
    },
    async dismissTaskError(runId) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.error.dismiss", { runId }),
      );
    },
    async fork(runId, messageId) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.fork", { runId, messageId }),
      );
    },
    async restart(runId, messageId, input) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.restart", { runId, messageId, ...input }),
      );
    },
    async get(runId) {
      return parseOptionalSnapshot(await client().call("agent.get", { runId, ...projection }));
    },
    async recoveryPending(runId) {
      return z.boolean().parse(await client().call("agent.recovery.get", { runId }));
    },
    async resolveRecovery(runId, decision) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.recovery.resolve", { runId, decision }),
      );
    },
    async steer(runId, message, artifactIds) {
      const response = await client().call("agent.steer", {
        runId,
        message,
        ...(artifactIds === undefined || artifactIds.length === 0 ? {} : { artifactIds }),
      });
      return z.object({ accepted: z.boolean() }).parse(response).accepted;
    },
    async interruptSteer(runId) {
      const response = await client().call("agent.steer.interrupt", { runId });
      return z.object({ interrupted: z.boolean() }).parse(response).interrupted;
    },
    async listQueue(runId) {
      return QueuedInstructionSchema.array().parse(
        await client().call("agent.queue.list", { runId }),
      );
    },
    async enqueue(runId, content, researchMode, artifactIds) {
      return QueuedInstructionSchema.parse(
        await client().call("agent.queue.add", {
          runId,
          content,
          ...(researchMode === undefined ? {} : { researchMode }),
          ...(artifactIds === undefined || artifactIds.length === 0 ? {} : { artifactIds }),
        }),
      );
    },
    async updateQueued(runId, instructionId, content, researchMode) {
      return QueuedInstructionSchema.parse(
        await client().call("agent.queue.update", {
          runId,
          instructionId,
          content,
          ...(researchMode === undefined ? {} : { researchMode }),
        }),
      );
    },
    async removeQueued(runId, instructionId) {
      await client().call("agent.queue.remove", { runId, instructionId });
    },
    async reorderQueue(runId, instructionIds) {
      return QueuedInstructionSchema.array().parse(
        await client().call("agent.queue.reorder", { runId, instructionIds }),
      );
    },
    async steerQueued(runId, instructionId) {
      await client().call("agent.queue.steer", { runId, instructionId });
    },
    async runQueued(runId, pageBinding) {
      return AgentSessionSnapshotSchema.parse(
        await client().call("agent.queue.run", {
          runId,
          ...(pageBinding === undefined ? {} : { pageBinding }),
        }),
      );
    },
    async stop(runId) {
      await client().call("agent.stop", { runId });
    },
    async getPendingApproval(runId) {
      const value = await client().call("agent.approval.get", { runId });
      return value === undefined ? undefined : ToolCallSchema.parse(value);
    },
    async reportApprovalView(report) {
      await client().call("agent.approval.view", report);
    },
    async resolveApproval(runId, decision, selection) {
      await client().call("agent.approval.resolve", {
        runId,
        decision,
        ...(selection === undefined ? {} : { selection }),
      });
    },
    async getLiveState() {
      return (await client().call("agent.live.state", {})) as ManualLiveStateSnapshot;
    },
    async startLive(input) {
      const result = (await client().call("agent.live.start", {
        ...(input?.conversationId ? { conversationId: input.conversationId } : {}),
        ...(input?.runId ? { runId: input.runId } : {}),
        ...(input?.mode ? { mode: input.mode } : {}),
        ...(input?.recommendedMode ? { recommendedMode: input.recommendedMode } : {}),
      })) as { live: ManualLiveStateSnapshot; snapshot: unknown };
      return {
        live: result.live,
        snapshot: AgentSessionSnapshotSchema.parse(result.snapshot),
      };
    },
    async sendLive(input) {
      const result = (await client().call("agent.live.send", {
        text: input.text,
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        ...(input.runId ? { runId: input.runId } : {}),
      })) as { live: ManualLiveStateSnapshot; snapshot: unknown };
      return {
        live: result.live,
        snapshot: AgentSessionSnapshotSchema.parse(result.snapshot),
      };
    },
    async stopLive(reason) {
      return (await client().call(
        "agent.live.stop",
        reason === undefined ? {} : { reason },
      )) as ManualLiveStateSnapshot;
    },
    async declineLiveHandoff(conversationId) {
      return (await client().call("agent.live.handoff.decline", {
        conversationId,
      })) as { declinedInSession: true };
    },
    subscribe: subscribeChromeRunSnapshots,
  };
}

export const chromeAgentSource = createChromeAgentSource();
