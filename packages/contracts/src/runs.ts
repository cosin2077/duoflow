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
    artifactIds: z.array(ArtifactIdSchema).max(20).default([]),
    position: z.number().int().nonnegative(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export type QueuedInstruction = z.infer<typeof QueuedInstructionSchema>;

export const RunModeSchema = z.enum(["guarded", "read_only", "autonomous"]);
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

export const PageTargetSchema = z
  .object({
    tabId: z.number().int().nonnegative(),
    windowId: z.number().int().nonnegative().optional(),
    frameId: z.number().int().nonnegative().default(0),
    documentId: z.string().min(1).optional(),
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
    status: RunStatusSchema,
    target: PageTargetSchema.optional(),
    activeToolCallId: ToolCallIdSchema.optional(),
    providerProfileId: z.string().min(1).optional(),
    autoSteeringCount: z.number().int().nonnegative().max(20).default(0),
    pendingAutoSteering: z.string().trim().min(1).max(100_000).optional(),
    compactionRequestedThroughMessageId: MessageIdSchema.optional(),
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
    const requiresDocument = ["running", "waiting_model", "waiting_tool"].includes(run.status);
    if (requiresDocument && !run.target?.documentId) {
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
export type PageTarget = z.infer<typeof PageTargetSchema>;
export type RunUsage = z.infer<typeof RunUsageSchema>;
export type AgentRun = z.infer<typeof AgentRunSchema>;
export type RunEventType = z.infer<typeof RunEventTypeSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;
