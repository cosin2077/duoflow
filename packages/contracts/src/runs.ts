import { z } from "zod";

import {
  ArtifactIdSchema,
  ConversationIdSchema,
  MessageIdSchema,
  QueuedInstructionIdSchema,
  RunEventIdSchema,
  RunIdSchema,
  SessionIdSchema,
  ToolCallIdSchema,
} from "./ids";

const TimestampSchema = z.number().int().nonnegative();

export const AgentStopRequestSchema = z
  .object({
    kind: z.enum(["user", "programmatic"]),
    code: z.string().trim().min(1).max(100),
  })
  .strict();

export const ConversationAutomationStateSchema = z
  .object({
    conversationId: ConversationIdSchema,
    frozen: z.boolean(),
    stopCode: z.string().trim().min(1).max(100).optional(),
    frozenAt: TimestampSchema.optional(),
    updatedAt: TimestampSchema,
  })
  .strict()
  .superRefine((state, context) => {
    if (state.frozen && (state.stopCode === undefined || state.frozenAt === undefined)) {
      context.addIssue({
        code: "custom",
        message: "Frozen automation state requires stopCode and frozenAt",
      });
    }
    if (!state.frozen && (state.stopCode !== undefined || state.frozenAt !== undefined)) {
      context.addIssue({
        code: "custom",
        message: "Active automation state cannot retain freeze metadata",
      });
    }
  });

export const QueuedInstructionSchema = z
  .object({
    id: QueuedInstructionIdSchema,
    conversationId: ConversationIdSchema,
    content: z.string().trim().min(1).max(100_000),
    researchMode: z.boolean().optional(),
    artifactIds: z.array(ArtifactIdSchema).max(20).default([]),
    position: z.number().int().nonnegative(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export type QueuedInstruction = z.infer<typeof QueuedInstructionSchema>;

export const RunModeSchema = z.enum(["guarded", "read_only", "autonomous"]);
/** Whether the run is bound to a live web page document or running page-less (pure chat / restricted page). */
export const RunContextScopeSchema = z.enum(["page", "unbound"]);
export type RunContextScope = z.infer<typeof RunContextScopeSchema>;
/** Origin of a run, used to keep high-risk policy tied to the initiating surface. */
export const AgentRunSourceSchema = z.enum(["user", "server-remote", "runtime", "system"]);
export type AgentRunSource = z.infer<typeof AgentRunSourceSchema>;
export const RunStatusSchema = z.enum([
  "created",
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
  "paused",
  "uncertain",
  "completed",
  "failed",
  "aborted",
]);
export const ConversationActivityPhaseSchema = z.enum([
  "idle",
  "queued",
  "preparing",
  "requesting",
  "streaming",
  "approval",
  "tool",
  "waiting",
  "retrying",
  "compacting",
  "steering",
  "stopping",
  "completed",
  "failed",
]);
export const ConversationActivityStateSchema = z
  .object({
    phase: ConversationActivityPhaseSchema.exclude(["idle"]),
    detail: z.string().max(1_000),
    startedAt: TimestampSchema,
  })
  .strict();
export const ConversationActivityChangeSchema = z
  .object({
    phase: ConversationActivityPhaseSchema,
    detail: z.string().max(1_000).default(""),
  })
  .strict();
export const AgentTaskRetrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rerun"), messageId: MessageIdSchema }).strict(),
  z.object({ kind: z.literal("save") }).strict(),
  z.object({ kind: z.literal("source") }).strict(),
]);
export const AgentTaskErrorSchema = z
  .object({
    message: z.string().trim().min(1).max(240),
    at: TimestampSchema,
    retry: AgentTaskRetrySchema,
  })
  .strict();
export const AutoSteeringContinueReasonSchema = z.enum([
  "transient_failure",
  "iteration_limit",
  "task_incomplete",
]);

export const PageTargetSchema = z
  .object({
    tabId: z.number().int().nonnegative(),
    windowId: z.number().int().nonnegative().optional(),
    frameId: z.number().int().nonnegative().default(0),
    documentId: z.string().min(1).optional(),
    chromeDocumentId: z.string().min(1).optional(),
    url: z.string().url().optional(),
    navigationEpoch: z.number().int().nonnegative().optional(),
    snapshotRevision: z.number().int().nonnegative().optional(),
  })
  .strict();

export const RunUsageSchema = z
  .object({
    turns: z.number().int().nonnegative().default(0),
    inputTokens: z.number().int().nonnegative().default(0),
    outputTokens: z.number().int().nonnegative().default(0),
    totalTokens: z.number().int().nonnegative().default(0),
    lastTurnMs: z.number().int().nonnegative().default(0),
  })
  .strict();

export const AgentRunSchema = z
  .object({
    id: RunIdSchema,
    sessionId: SessionIdSchema,
    conversationId: ConversationIdSchema,
    mode: RunModeSchema,
    fullAccessEnabled: z.boolean().optional(),
    source: AgentRunSourceSchema.optional(),
    queuedInstructionId: QueuedInstructionIdSchema.optional(),
    researchMode: z.boolean().optional(),
    status: RunStatusSchema,
    contextScope: RunContextScopeSchema.optional(),
    activity: ConversationActivityStateSchema.optional(),
    taskError: AgentTaskErrorSchema.optional(),
    target: PageTargetSchema.optional(),
    activeToolCallId: ToolCallIdSchema.optional(),
    activeToolCallIds: z.array(ToolCallIdSchema).max(50).optional(),
    providerProfileId: z.string().min(1).optional(),
    providerModel: z.string().trim().min(1).max(200).optional(),
    autoSteeringCount: z.number().int().nonnegative().max(20).default(0),
    lastAutoSteeringAt: TimestampSchema.default(0),
    pendingAutoSteering: z.string().trim().min(1).max(100_000).optional(),
    pendingAutoSteeringReasonCode: AutoSteeringContinueReasonSchema.optional(),
    pendingAutoSteeringStopReason: z.string().trim().min(1).max(100).optional(),
    compactionRequestedThroughMessageId: MessageIdSchema.optional(),
    compactionRequestedMode: z.enum(["normal", "super"]).optional(),
    compactionRequestedReason: z.enum(["tool", "context-overflow"]).optional(),
    compactionRequestedHistoryBudget: z.number().int().nonnegative().max(8_000_000).optional(),
    usage: RunUsageSchema.default({
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastTurnMs: 0,
    }),
    revision: z.number().int().nonnegative(),
    eventSequence: z.number().int().nonnegative(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .superRefine((run, context) => {
    if (
      run.activeToolCallIds !== undefined &&
      new Set(run.activeToolCallIds).size !== run.activeToolCallIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["activeToolCallIds"],
        message: "Active tool call IDs must be unique",
      });
    }
    const pendingAutoSteeringFields = [
      run.pendingAutoSteering,
      run.pendingAutoSteeringReasonCode,
      run.pendingAutoSteeringStopReason,
    ];
    if (
      pendingAutoSteeringFields.some((value) => value !== undefined) &&
      pendingAutoSteeringFields.some((value) => value === undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["pendingAutoSteering"],
        message: "Pending Auto Steering requires its reason code and stop reason",
      });
    }
    if (run.contextScope === "unbound" && run.target !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["target"],
        message: "Unbound runs cannot bind a page target",
      });
    }
    const requiresDocument = ["running", "waiting_model", "waiting_tool"].includes(run.status);
    if (requiresDocument && run.contextScope !== "unbound" && !run.target?.documentId) {
      context.addIssue({
        code: "custom",
        path: ["target", "documentId"],
        message: `${run.status} runs require a target document`,
      });
    }
  });

export const RunEventTypeSchema = z.enum([
  "created",
  "started",
  "activity_changed",
  "transcript_updated",
  "model_requested",
  "model_completed",
  "auto_steered",
  "compaction_requested",
  "steering_applied",
  "tool_planned",
  "tool_dispatched",
  "tool_committed",
  "document_waiting",
  "document_bound",
  "document_rebound",
  "tab_opened",
  "paused",
  "resumed",
  "runtime_recovered",
  "task_error_recorded",
  "task_error_cleared",
  "completed",
  "failed",
  "aborted",
  "uncertain",
]);

export const RunEventSchema = z
  .object({
    id: RunEventIdSchema,
    runId: RunIdSchema,
    sequence: z.number().int().positive(),
    type: RunEventTypeSchema,
    payload: z.record(z.string(), z.unknown()).default({}),
    createdAt: TimestampSchema,
  })
  .strict();

export type RunMode = z.infer<typeof RunModeSchema>;
export type AgentStopRequest = z.infer<typeof AgentStopRequestSchema>;
export type ConversationAutomationState = z.infer<typeof ConversationAutomationStateSchema>;
export type RunStatus = z.infer<typeof RunStatusSchema>;
export type ConversationActivityPhase = z.infer<typeof ConversationActivityPhaseSchema>;
export type ConversationActivityState = z.infer<typeof ConversationActivityStateSchema>;
export type ConversationActivityChange = z.infer<typeof ConversationActivityChangeSchema>;
export type AgentTaskRetry = z.infer<typeof AgentTaskRetrySchema>;
export type AgentTaskError = z.infer<typeof AgentTaskErrorSchema>;
export type AutoSteeringContinueReason = z.infer<typeof AutoSteeringContinueReasonSchema>;
export type PageTarget = z.infer<typeof PageTargetSchema>;
export type RunUsage = z.infer<typeof RunUsageSchema>;
export type AgentRun = z.infer<typeof AgentRunSchema>;
export type RunEventType = z.infer<typeof RunEventTypeSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;
