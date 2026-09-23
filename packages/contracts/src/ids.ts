import { z } from "zod";

export const IdPrefixSchema = z.enum([
  "run",
  "session",
  "conversation",
  "message",
  "tool",
  "event",
  "artifact",
  "grant",
  "request",
  "annotation",
  "memory",
  "queue",
  "research",
]);
export type IdPrefix = z.infer<typeof IdPrefixSchema>;

function idSchema(prefix: IdPrefix) {
  return z
    .string()
    .regex(
      new RegExp(
        `^${prefix}_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`,
        "i",
      ),
    );
}

export const RunIdSchema = idSchema("run").brand<"RunId">();
export const SessionIdSchema = idSchema("session").brand<"SessionId">();
const EphemeralConversationIdSchema = z
  .string()
  .regex(/^c_tab_task_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
export const ConversationIdSchema = z
  .union([idSchema("conversation"), EphemeralConversationIdSchema])
  .brand<"ConversationId">();
export const MessageIdSchema = idSchema("message").brand<"MessageId">();
export const ToolCallIdSchema = idSchema("tool").brand<"ToolCallId">();
export const RunEventIdSchema = idSchema("event").brand<"RunEventId">();
export const ArtifactIdSchema = idSchema("artifact").brand<"ArtifactId">();
export const ApprovalGrantIdSchema = idSchema("grant").brand<"ApprovalGrantId">();
export const RequestIdSchema = idSchema("request").brand<"RequestId">();
export const AnnotationIdSchema = idSchema("annotation").brand<"AnnotationId">();
export const MemoryIdSchema = idSchema("memory").brand<"MemoryId">();
export const QueuedInstructionIdSchema = idSchema("queue").brand<"QueuedInstructionId">();
export const ResearchAnchorIdSchema = idSchema("research").brand<"ResearchAnchorId">();

export type RunId = z.infer<typeof RunIdSchema>;
export type SessionId = z.infer<typeof SessionIdSchema>;
export type ConversationId = z.infer<typeof ConversationIdSchema>;
export type MessageId = z.infer<typeof MessageIdSchema>;
export type ToolCallId = z.infer<typeof ToolCallIdSchema>;
export type RunEventId = z.infer<typeof RunEventIdSchema>;
export type ArtifactId = z.infer<typeof ArtifactIdSchema>;
export type ApprovalGrantId = z.infer<typeof ApprovalGrantIdSchema>;
export type RequestId = z.infer<typeof RequestIdSchema>;
export type AnnotationId = z.infer<typeof AnnotationIdSchema>;
export type MemoryId = z.infer<typeof MemoryIdSchema>;
export type QueuedInstructionId = z.infer<typeof QueuedInstructionIdSchema>;
export type ResearchAnchorId = z.infer<typeof ResearchAnchorIdSchema>;

interface IdByPrefix {
  run: RunId;
  session: SessionId;
  conversation: ConversationId;
  message: MessageId;
  tool: ToolCallId;
  event: RunEventId;
  artifact: ArtifactId;
  grant: ApprovalGrantId;
  request: RequestId;
  annotation: AnnotationId;
  memory: MemoryId;
  queue: QueuedInstructionId;
  research: ResearchAnchorId;
}

export function createId<P extends keyof IdByPrefix>(prefix: P): IdByPrefix[P] {
  return `${prefix}_${crypto.randomUUID()}` as IdByPrefix[P];
}
