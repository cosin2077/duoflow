import { z } from "zod";

import { ArtifactIdSchema, ConversationIdSchema, MessageIdSchema, ToolCallIdSchema } from "./ids";
import { AgentRunSchema } from "./runs";

const TimestampSchema = z.number().int().nonnegative();

export const MessageRoleSchema = z.enum(["system", "user", "assistant", "tool"]);
export const MessageStatusSchema = z.enum(["streaming", "complete", "aborted", "error"]);

export const CanonicalMessageSchema = z
  .object({
    id: MessageIdSchema,
    conversationId: ConversationIdSchema,
    role: MessageRoleSchema,
    content: z.string(),
    reasoning: z.string().optional(),
    toolCallIds: z.array(ToolCallIdSchema).default([]),
    artifactIds: z.array(ArtifactIdSchema).default([]),
    status: MessageStatusSchema.default("complete"),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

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
export type Conversation = z.infer<typeof ConversationSchema>;
export type AgentSessionSnapshot = z.infer<typeof AgentSessionSnapshotSchema>;
