import { z } from "zod";

import { ArtifactIdSchema, ConversationIdSchema, MessageIdSchema, ToolCallIdSchema } from "./ids";
import { AgentRunSchema } from "./runs";

const TimestampSchema = z.number().int().nonnegative();

export const MessageRoleSchema = z.enum(["system", "user", "assistant", "tool"]);
export const MessageStatusSchema = z.enum(["streaming", "complete", "aborted", "error"]);
export const AgentEnvironmentContextSchema = z
  .object({
    selection: z
      .object({
        text: z.string().trim().min(1).max(20_000),
        elementTag: z
          .string()
          .regex(/^[a-z][a-z0-9-]*$/)
          .optional(),
        elementText: z.string().trim().max(500).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const ContextSummaryBoundarySchema = z
  .object({
    throughMessageId: MessageIdSchema,
    originalMessageCount: z.number().int().positive(),
    estimatedTokens: z.number().int().nonnegative(),
  })
  .strict();
export const CanonicalToolCallSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
export const CanonicalToolResultSchema = z
  .object({
    toolCallId: z.string().min(1),
    name: z.string().min(1),
    result: z.string(),
  })
  .strict();

export const CanonicalMessageSchema = z
  .object({
    id: MessageIdSchema,
    conversationId: ConversationIdSchema,
    role: MessageRoleSchema,
    kind: z.enum(["background-tab-outcome"]).optional(),
    content: z.string(),
    reasoning: z.string().optional(),
    contextSummary: ContextSummaryBoundarySchema.optional(),
    toolCalls: z.array(CanonicalToolCallSchema).optional(),
    toolResult: CanonicalToolResultSchema.optional(),
    toolCallIds: z.array(ToolCallIdSchema).default([]),
    artifactIds: z.array(ArtifactIdSchema).default([]),
    modelArtifactIds: z.array(ArtifactIdSchema).default([]),
    status: MessageStatusSchema.default("complete"),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .superRefine((message, context) => {
    if (message.contextSummary !== undefined && message.role !== "system") {
      context.addIssue({
        code: "custom",
        path: ["contextSummary"],
        message: "Context summaries must use the system role",
      });
    }
    if (message.toolCalls !== undefined && message.role !== "assistant") {
      context.addIssue({
        code: "custom",
        path: ["toolCalls"],
        message: "Tool calls must use the assistant role",
      });
    }
    if (message.toolResult !== undefined && message.role !== "tool") {
      context.addIssue({
        code: "custom",
        path: ["toolResult"],
        message: "Tool results must use the tool role",
      });
    }
  });

export const ConversationSchema = z
  .object({
    id: ConversationIdSchema,
    title: z.string().min(1).max(200),
    messageIds: z.array(MessageIdSchema).default([]),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    revision: z.number().int().nonnegative(),
  })
  .strict();

export const AgentSessionSnapshotSchema = z
  .object({
    run: AgentRunSchema,
    conversation: ConversationSchema,
    messages: z.array(CanonicalMessageSchema),
  })
  .strict()
  .superRefine((snapshot, context) => {
    if (snapshot.run.conversationId !== snapshot.conversation.id) {
      context.addIssue({ code: "custom", message: "Run and conversation do not match" });
    }
    if (
      snapshot.messages.some(({ conversationId }) => conversationId !== snapshot.conversation.id)
    ) {
      context.addIssue({ code: "custom", message: "Snapshot messages do not match conversation" });
    }
  });

export type CanonicalMessage = z.infer<typeof CanonicalMessageSchema>;
export type AgentEnvironmentContext = z.infer<typeof AgentEnvironmentContextSchema>;
export type CanonicalToolCall = z.infer<typeof CanonicalToolCallSchema>;
export type CanonicalToolResult = z.infer<typeof CanonicalToolResultSchema>;
export type ContextSummaryBoundary = z.infer<typeof ContextSummaryBoundarySchema>;
export type Conversation = z.infer<typeof ConversationSchema>;
export type AgentSessionSnapshot = z.infer<typeof AgentSessionSnapshotSchema>;
