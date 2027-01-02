import { z } from "zod";
import { AgentStatusNotebookSchema } from "./agent-status";
import {
  ArtifactIdSchema,
  ConversationIdSchema,
  MessageIdSchema,
  RunIdSchema,
  ToolCallIdSchema,
} from "./ids";
import { ContextCalibrationMapSchema } from "./providers";
import { AgentRunSchema, RunModeSchema } from "./runs";
import { ToolCallStatusSchema, ToolOutputTrustSchema } from "./tools";
import { UserInputRequestSchema } from "./user-input";

const TimestampSchema = z.number().int().nonnegative();

export const MessageRoleSchema = z.enum(["system", "user", "assistant", "tool"]);
export const MessageStatusSchema = z.enum(["streaming", "complete", "aborted", "error"]);
export const AssistantRunOutcomeSchema = z.enum(["success", "error", "aborted", "limit"]);
export const SharedStoreDirectoryBaselineSchema = z
  .object({
    capturedAt: TimestampSchema,
    error: z.boolean().optional(),
    namespaces: z
      .array(
        z
          .object({
            namespace: z.string().min(1).max(256),
            count: z.number().int().nonnegative().max(1_000_000),
            items: z
              .array(
                z
                  .object({
                    kind: z.enum(["data", "memo"]),
                    name: z.string().min(1).max(160),
                    description: z.string().max(80),
                    revision: z.string().regex(/^shared_[A-Za-z0-9_-]{1,100}$/u),
                  })
                  .strict(),
              )
              .max(5),
          })
          .strict(),
      )
      .max(3),
  })
  .strict();
export const ModelUsageSchema = z
  .object({
    inputTotal: z.number().int().nonnegative().nullable(),
    inputUncached: z.number().int().nonnegative().nullable(),
    cacheRead: z.number().int().nonnegative().nullable(),
    cacheWrite: z.number().int().nonnegative().nullable(),
    outputTotal: z.number().int().nonnegative().nullable(),
    reasoning: z.number().int().nonnegative().nullable(),
    source: z.enum(["provider", "estimated"]),
  })
  .strict();
export const UnexecutedToolCallSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
    executed: z.literal(false),
  })
  .strict();
export const PromptMessageKindSchema = z.enum(["control", "context", "data"]);
export const PromptMessageTrustSchema = z.enum(["runtime", "user", "persistent", "untrusted"]);
export const PromptEnvelopeProjectionSchema = z
  .object({
    kind: PromptMessageKindSchema,
    source: z.string().trim().min(1).max(100),
    trust: PromptMessageTrustSchema,
    payload: z.unknown(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export const AgentContextReferenceSchema = z
  .object({
    kind: z.enum(["page", "selection", "link", "image", "reply"]),
    label: z.string().trim().max(240).optional(),
    text: z.string().trim().max(20_000).optional(),
    prefix: z.string().trim().max(128).optional(),
    suffix: z.string().trim().max(128).optional(),
    url: z.string().trim().max(4_096).optional(),
    sourceTitle: z.string().trim().max(240).optional(),
    sourceUrl: z.string().trim().max(4_096).optional(),
    sourceMessageId: MessageIdSchema.optional(),
  })
  .strict();

export const AgentEnvironmentContextSchema = z
  .object({
    page: z
      .object({
        host: z.string().trim().max(180),
        path: z.string().trim().max(600),
        title: z.string().trim().max(240),
      })
      .strict()
      .optional(),
    selection: z
      .object({
        text: z.string().trim().min(1).max(20_000),
        elementTag: z
          .string()
          .regex(/^[a-z][a-z0-9-]*$/)
          .optional(),
        elementText: z.string().trim().max(500).optional(),
        sourceHost: z.string().trim().max(180).optional(),
        sourcePath: z.string().trim().max(600).optional(),
      })
      .strict()
      .optional(),
    annotations: z
      .array(
        z
          .object({
            text: z.string().trim().min(1).max(240),
            color: z.string().trim().max(40).optional(),
            note: z.string().trim().max(300).optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    notifications: z
      .array(
        z
          .object({
            id: z.string().trim().max(180),
            from: z.string().trim().max(180),
            preview: z.string().trim().max(300),
          })
          .strict(),
      )
      .max(5)
      .optional(),
    relatedPages: z
      .array(
        z
          .object({
            title: z.string().trim().max(240),
            url: z.string().url(),
            text: z.string().max(12_000),
          })
          .strict(),
      )
      .max(3)
      .optional(),
    references: z.array(AgentContextReferenceSchema).max(5).optional(),
  })
  .strict();
export const ContextSummaryBoundarySchema = z
  .object({
    throughMessageId: MessageIdSchema,
    mode: z.enum(["normal", "super"]).optional(),
    anchorUserId: MessageIdSchema.nullable().optional(),
    sourceLastMessageId: MessageIdSchema.nullable().optional(),
    historyProjectionBudget: z.number().int().nonnegative().optional(),
    originalMessageCount: z.number().int().positive(),
    estimatedTokens: z.number().int().nonnegative(),
    sourceTokens: z.number().int().nonnegative().optional(),
    summaryTokens: z.number().int().nonnegative().optional(),
  })
  .strict();
export const CanonicalToolCallSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    targetName: z.string().trim().min(1).max(160).optional(),
    arguments: z.record(z.string(), z.unknown()),
    status: ToolCallStatusSchema.optional(),
    durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
  })
  .strict();
export const CanonicalToolResultSchema = z
  .object({
    toolCallId: z.string().min(1),
    name: z.string().min(1),
    result: z.string(),
    outputTrust: ToolOutputTrustSchema,
    /** Dispatcher-declared trust of the result text; projection keeps the weaker of the two. */
    observationTrust: ToolOutputTrustSchema.optional(),
    status: z.enum(["completed", "failed"]).optional(),
    durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
  })
  .strict();

export const CanonicalMessageSchema = z
  .object({
    id: MessageIdSchema,
    conversationId: ConversationIdSchema,
    role: MessageRoleSchema,
    taskCycleId: MessageIdSchema.optional(),
    runOutcome: AssistantRunOutcomeSchema.optional(),
    kind: z.enum(["background-tab-outcome", "notice"]).optional(),
    noticeLevel: z.enum(["info", "warn", "error"]).optional(),
    incompleteReason: z.string().trim().min(1).max(120).optional(),
    traceError: z.string().trim().min(1).max(240).optional(),
    traceDurationMs: z.number().int().nonnegative().max(86_400_000).optional(),
    runDurationMs: z.number().int().nonnegative().max(86_400_000).optional(),
    unexecutedToolCalls: z.array(UnexecutedToolCallSchema).max(128).optional(),
    usage: ModelUsageSchema.optional(),
    content: z.string(),
    collapsed: z.boolean().optional(),
    promptEnvelope: PromptEnvelopeProjectionSchema.optional(),
    reasoning: z.string().optional(),
    reasoningSignature: z.string().min(1).optional(),
    contextSummary: ContextSummaryBoundarySchema.optional(),
    toolCalls: z.array(CanonicalToolCallSchema).optional(),
    toolResult: CanonicalToolResultSchema.optional(),
    userInput: UserInputRequestSchema.optional(),
    toolCallIds: z.array(ToolCallIdSchema).default([]),
    artifactIds: z.array(ArtifactIdSchema).default([]),
    modelArtifactIds: z.array(ArtifactIdSchema).default([]),
    artifactDescriptions: z.record(ArtifactIdSchema, z.string().trim().min(1).max(300)).default({}),
    references: z.array(AgentContextReferenceSchema).max(5).optional(),
    status: MessageStatusSchema.default("complete"),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .superRefine((message, context) => {
    if (
      message.userInput &&
      (message.kind !== "notice" || message.userInput.conversationId !== message.conversationId)
    ) {
      context.addIssue({
        code: "custom",
        path: ["userInput"],
        message: "交互组件必须绑定所属会话的 notice 消息",
      });
    }
    if (message.taskCycleId !== undefined && message.role !== "user") {
      context.addIssue({
        code: "custom",
        path: ["taskCycleId"],
        message: "Task cycle IDs must be stored on user messages",
      });
    }
    if (message.references !== undefined && message.role !== "user") {
      context.addIssue({
        code: "custom",
        path: ["references"],
        message: "Context references must be stored on user messages",
      });
    }
    if (message.collapsed !== undefined && message.role !== "assistant") {
      context.addIssue({
        code: "custom",
        path: ["collapsed"],
        message: "Only assistant messages can store a collapsed state",
      });
    }
    if (message.runOutcome !== undefined && message.role !== "assistant") {
      context.addIssue({
        code: "custom",
        path: ["runOutcome"],
        message: "Run outcomes must use the assistant role",
      });
    }
    if (message.traceError !== undefined && message.role !== "assistant") {
      context.addIssue({
        code: "custom",
        path: ["traceError"],
        message: "Trace errors must use the assistant role",
      });
    }
    if (message.traceDurationMs !== undefined && message.role !== "assistant") {
      context.addIssue({
        code: "custom",
        path: ["traceDurationMs"],
        message: "Trace durations must use the assistant role",
      });
    }
    if (message.runDurationMs !== undefined && message.role !== "assistant") {
      context.addIssue({
        code: "custom",
        path: ["runDurationMs"],
        message: "Run durations must use the assistant role",
      });
    }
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
    if (message.kind === "notice" && message.role !== "system") {
      context.addIssue({
        code: "custom",
        path: ["kind"],
        message: "Persistent notices must use the system role",
      });
    }
    if (message.kind === "notice" && message.noticeLevel === undefined) {
      context.addIssue({
        code: "custom",
        path: ["noticeLevel"],
        message: "Persistent notices require a notice level",
      });
    }
    if (message.noticeLevel !== undefined && message.kind !== "notice") {
      context.addIssue({
        code: "custom",
        path: ["noticeLevel"],
        message: "Notice levels require the notice kind",
      });
    }
  });

export const TaskUsageSchema = z
  .object({
    taskCycleId: MessageIdSchema,
    turns: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    turnsComplete: z.boolean(),
    tokensComplete: z.boolean(),
    hasUsage: z.boolean(),
    lastLatencyMs: z.number().nonnegative().nullable(),
    pending: z.boolean().default(false),
  })
  .strict();
export type TaskUsage = z.infer<typeof TaskUsageSchema>;
export const UsageContextSchema = z
  .object({
    tokens: z.number().int().nonnegative().nullable(),
    estimated: z.boolean(),
    contextWindow: z.number().int().positive(),
  })
  .strict();
export type UsageContext = z.infer<typeof UsageContextSchema>;

export const ConversationModelSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      [...value].every(
        (character) => character.charCodeAt(0) > 31 && character.charCodeAt(0) !== 127,
      ),
    "模型名不能包含控制字符",
  );
export const ReasoningEffortSchema = z.enum(["off", "low", "medium", "high"]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const ConversationSchema = z
  .object({
    id: ConversationIdSchema,
    /**
     * Authoritative pointer to the conversation's latest/active `AgentRun`.
     * Updated atomically whenever a new run is created for this conversation.
     * Older records may omit it and fall back to canonical run selection.
     */
    currentRunId: RunIdSchema.optional(),
    title: z.string().min(1).max(200),
    // Keeps automatic naming from overwriting an explicit user/system title.
    // Older archives omit this field and are normalized from the title value.
    titleSource: z.enum(["default", "auto", "manual", "system"]).optional(),
    origin: z.enum(["user", "remote", "a2a"]).optional(),
    siteOrigin: z.string().url().optional(),
    sharedTaskId: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u)
      .optional(),
    sharedStoreDirectoryBaseline: SharedStoreDirectoryBaselineSchema.optional(),
    messageIds: z.array(MessageIdSchema).default([]),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    lastUserMessageAt: TimestampSchema.optional(),
    pinnedAt: TimestampSchema.optional(),
    /** Sequence anchor of the latest compaction summary for O(1) active-window reads. */
    activeStartSeq: z.number().int().positive().optional(),
    revision: z.number().int().nonnegative(),
    ephemeralTask: z.boolean().optional(),
    autoSteerPrompt: z.string().trim().max(4_000).optional(),
    modelOverride: ConversationModelSchema.optional(),
    reasoningEffort: ReasoningEffortSchema.optional(),
    executionMode: RunModeSchema.optional(),
    agentStatus: AgentStatusNotebookSchema.optional(),
    stats: z
      .object({
        turns: z.number().int().nonnegative().default(0),
        totalTokens: z.number().int().nonnegative().default(0),
        lastPromptTokens: z.number().int().nonnegative().optional(),
        lastLatencyMs: z.number().int().nonnegative().optional(),
        taskUsage: TaskUsageSchema.optional(),
        usageContext: UsageContextSchema.optional(),
        contextCalibrationByModel: ContextCalibrationMapSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const ConversationDraftSchema = z
  .object({
    conversationId: ConversationIdSchema,
    text: z.string().max(100_000).default(""),
    artifactIds: z
      .array(ArtifactIdSchema)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, "Draft artifact IDs must be unique")
      .default([]),
    revision: z.number().int().nonnegative(),
    updatedAt: TimestampSchema,
  })
  .strict();

export const AgentSessionSnapshotSchema = z
  .object({
    run: AgentRunSchema,
    usageContext: UsageContextSchema.optional(),
    conversation: ConversationSchema,
    // 与 settings.maxConversations 同量级：快照是运行期同步载荷，不该是无界数组。
    messages: z.array(CanonicalMessageSchema).max(100_000),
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
export type ModelUsage = z.infer<typeof ModelUsageSchema>;
export type PromptMessageKind = z.infer<typeof PromptMessageKindSchema>;
export type PromptMessageTrust = z.infer<typeof PromptMessageTrustSchema>;
export type PromptEnvelopeProjection = z.infer<typeof PromptEnvelopeProjectionSchema>;
export type AgentContextReference = z.infer<typeof AgentContextReferenceSchema>;
export type AgentEnvironmentContext = z.infer<typeof AgentEnvironmentContextSchema>;
export type CanonicalToolCall = z.infer<typeof CanonicalToolCallSchema>;
export type CanonicalToolResult = z.infer<typeof CanonicalToolResultSchema>;
export type ContextSummaryBoundary = z.infer<typeof ContextSummaryBoundarySchema>;
export type Conversation = z.infer<typeof ConversationSchema>;
export const MAX_PINNED_CONVERSATIONS = 5;
export function conversationSortTimestamp(
  conversation: Pick<Conversation, "createdAt" | "lastUserMessageAt">,
): number {
  return conversation.lastUserMessageAt ?? conversation.createdAt;
}
export function compareConversationsForHistory(
  left: Pick<Conversation, "id" | "createdAt" | "lastUserMessageAt" | "pinnedAt">,
  right: Pick<Conversation, "id" | "createdAt" | "lastUserMessageAt" | "pinnedAt">,
): number {
  const leftPinned = left.pinnedAt !== undefined;
  const rightPinned = right.pinnedAt !== undefined;
  if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
  if (leftPinned && rightPinned && right.pinnedAt !== left.pinnedAt) {
    return (right.pinnedAt ?? 0) - (left.pinnedAt ?? 0);
  }
  const rightSort = conversationSortTimestamp(right);
  const leftSort = conversationSortTimestamp(left);
  if (rightSort !== leftSort) return rightSort - leftSort;
  if (right.createdAt !== left.createdAt) {
    return right.createdAt - left.createdAt;
  }
  return right.id.localeCompare(left.id);
}
export type ConversationDraft = z.infer<typeof ConversationDraftSchema>;
export type AgentSessionSnapshot = z.infer<typeof AgentSessionSnapshotSchema>;
