import { z } from "zod";
import {
  ArtifactIdSchema,
  ConversationIdSchema,
  MessageIdSchema,
  QueuedInstructionIdSchema,
  RunIdSchema,
  ToolCallIdSchema,
} from "./ids";
import { AgentEnvironmentContextSchema } from "./messages";
import { RunStatusSchema } from "./runs";

export const AgentStatusSummarySchema = z
  .object({
    activeCount: z.number().int().nonnegative(),
    approvalCount: z.number().int().nonnegative(),
    uncertainCount: z.number().int().nonnegative(),
    attentionRunId: RunIdSchema.optional(),
    tabActiveCount: z.number().int().nonnegative(),
    tabStatus: RunStatusSchema.optional(),
  })
  .strict();

export type AgentStatusSummary = z.infer<typeof AgentStatusSummarySchema>;

export const AgentHistorySearchHitSchema = z
  .object({
    runId: RunIdSchema,
    messageId: MessageIdSchema.optional(),
    snippet: z.string(),
  })
  .strict();

export type AgentHistorySearchHit = z.infer<typeof AgentHistorySearchHitSchema>;

export const AgentTaskTitleEntrySchema = z
  .object({
    runId: RunIdSchema,
    title: z.string().min(1).max(200).optional(),
  })
  .strict();

export type AgentTaskTitleEntry = z.infer<typeof AgentTaskTitleEntrySchema>;

export const AgentRpcEmptyParamsSchema = z.object({}).strict();
export const AgentRpcRunParamsSchema = z.object({ runId: RunIdSchema }).strict();

export const AgentRpcReadParamsSchema = AgentRpcRunParamsSchema.extend({
  contextOnly: z.boolean().optional(),
});

export const AgentRpcStartParamsSchema = z
  .object({
    contextOnly: z.boolean().optional(),
    prompt: z.string().trim().min(1).max(100_000),
    runId: RunIdSchema.optional(),
    conversationId: ConversationIdSchema.optional(),
    artifactIds: z.array(ArtifactIdSchema).max(20).default([]),
    environment: AgentEnvironmentContextSchema.optional(),
    researchMode: z.boolean().optional(),
    timeBudgetMs: z.number().int().min(10_000).max(86_400_000).optional(),
    pageBinding: z
      .object({ url: z.string().url(), previousTabId: z.number().int().nonnegative().optional() })
      .strict()
      .optional(),
  })
  .strict();

export const AgentRpcCompactParamsSchema = z
  .object({ runId: RunIdSchema, mode: z.enum(["normal", "super"]).default("normal") })
  .strict();

export const AgentRpcRenameParamsSchema = z
  .object({ runId: RunIdSchema, title: z.string().trim().min(1).max(200) })
  .strict();

export const AgentRpcAutoSteeringPromptParamsSchema = z
  .object({ runId: RunIdSchema, prompt: z.string().trim().max(4_000).optional() })
  .strict();

export const AgentRpcMessageActionParamsSchema = z
  .object({ runId: RunIdSchema, messageId: MessageIdSchema })
  .strict();

export const AgentRpcMessageCollapsedParamsSchema = AgentRpcMessageActionParamsSchema.extend({
  collapsed: z.boolean(),
});

export const AgentRpcRestartParamsSchema = z.discriminatedUnion("action", [
  z
    .object({
      runId: RunIdSchema,
      messageId: MessageIdSchema,
      action: z.literal("edit"),
      prompt: z.string().trim().min(1).max(100_000),
    })
    .strict(),
  z
    .object({
      runId: RunIdSchema,
      messageId: MessageIdSchema,
      action: z.literal("regenerate"),
    })
    .strict(),
]);

export const AgentRpcSteerParamsSchema = z
  .object({
    runId: RunIdSchema,
    message: z.string().trim().min(1).max(100_000),
    artifactIds: z.array(ArtifactIdSchema).max(20).default([]),
  })
  .strict();

export const AgentRpcQueueAddParamsSchema = z
  .object({
    runId: RunIdSchema,
    content: z.string().trim().min(1).max(100_000),
    researchMode: z.boolean().optional(),
    artifactIds: z.array(ArtifactIdSchema).max(20).default([]),
  })
  .strict();

export const AgentRpcQueueItemParamsSchema = z
  .object({ runId: RunIdSchema, instructionId: QueuedInstructionIdSchema })
  .strict();

export const AgentRpcQueueUpdateParamsSchema = AgentRpcQueueItemParamsSchema.extend({
  content: z.string().trim().min(1).max(100_000),
  researchMode: z.boolean().optional(),
});

export const AgentRpcQueueReorderParamsSchema = z
  .object({
    runId: RunIdSchema,
    instructionIds: z.array(QueuedInstructionIdSchema).max(100),
  })
  .strict();

export const AgentRpcResolveApprovalParamsSchema = z
  .object({
    runId: RunIdSchema,
    decision: z.enum(["approve", "reject"]),
    selection: z
      .object({
        callId: ToolCallIdSchema,
        conversationViewId: z.string().uuid().optional(),
        feedback: z.string().trim().min(1).max(2_000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const AgentRpcApprovalViewParamsSchema = z
  .object({
    viewId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    conversationId: ConversationIdSchema.optional(),
  })
  .strict();

export const AgentRpcResolveRecoveryParamsSchema = z
  .object({ runId: RunIdSchema, decision: z.enum(["resume", "discard"]) })
  .strict();

export const AGENT_RPC_PARAM_SCHEMAS = {
  "agent.start": AgentRpcStartParamsSchema,
  "agent.get": AgentRpcReadParamsSchema,
  "agent.current": AgentRpcEmptyParamsSchema,
  "agent.list": AgentRpcEmptyParamsSchema,
  "agent.stop": AgentRpcRunParamsSchema,
  "agent.steer": AgentRpcSteerParamsSchema,
  "agent.steer.interrupt": AgentRpcRunParamsSchema,
  "agent.compact": AgentRpcCompactParamsSchema,
  "agent.rename": AgentRpcRenameParamsSchema,
  "agent.delete": AgentRpcRunParamsSchema,
  "agent.fork": AgentRpcMessageActionParamsSchema,
  "agent.restart": AgentRpcRestartParamsSchema,
  "agent.message.collapse": AgentRpcMessageCollapsedParamsSchema,
  "agent.message.dismiss-notice": AgentRpcMessageActionParamsSchema,
  "agent.auto-steering-prompt.get": AgentRpcRunParamsSchema,
  "agent.auto-steering-prompt.set": AgentRpcAutoSteeringPromptParamsSchema,
  "agent.approval.get": AgentRpcRunParamsSchema,
  "agent.approval.resolve": AgentRpcResolveApprovalParamsSchema,
  "agent.approval.view": AgentRpcApprovalViewParamsSchema,
  "agent.recovery.get": AgentRpcRunParamsSchema,
  "agent.recovery.resolve": AgentRpcResolveRecoveryParamsSchema,
  "agent.queue.list": AgentRpcRunParamsSchema,
  "agent.queue.add": AgentRpcQueueAddParamsSchema,
  "agent.queue.update": AgentRpcQueueUpdateParamsSchema,
  "agent.queue.remove": AgentRpcQueueItemParamsSchema,
  "agent.queue.reorder": AgentRpcQueueReorderParamsSchema,
  "agent.queue.steer": AgentRpcQueueItemParamsSchema,
  "agent.queue.run": AgentRpcRunParamsSchema,
  "agent.history.list": AgentRpcEmptyParamsSchema,
  "agent.history.get": AgentRpcReadParamsSchema,
  "agent.history.rename": AgentRpcRenameParamsSchema,
  "agent.history.delete": AgentRpcRunParamsSchema,
  "agent.task-titles": AgentRpcEmptyParamsSchema,
} as const;

export type AgentRpcMethod = keyof typeof AGENT_RPC_PARAM_SCHEMAS;
export type AgentRpcParams<M extends AgentRpcMethod> = z.input<(typeof AGENT_RPC_PARAM_SCHEMAS)[M]>;
