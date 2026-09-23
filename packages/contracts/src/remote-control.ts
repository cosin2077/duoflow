import { z } from "zod";

const TimestampSchema = z.number().int().nonnegative();
const RemoteIdSchema = z.string().trim().min(1).max(200);

export const RemoteTaskActionSchema = z.enum(["agent.run", "agent.steer", "tab.open_run"]);
export type RemoteTaskAction = z.infer<typeof RemoteTaskActionSchema>;

export const RemoteConversationTargetSchema = z
  .object({
    mode: z.enum(["last", "new", "id"]).default("last"),
    id: z.string().trim().max(200).default(""),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === "id" && !value.id) {
      context.addIssue({ code: "custom", message: "conversation.id is required for id mode" });
    }
  });
export type RemoteConversationTarget = z.infer<typeof RemoteConversationTargetSchema>;

export const RemoteTaskTargetSchema = z
  .object({
    clientId: z.string().trim().max(200).default(""),
    tabId: z.string().trim().max(200).default(""),
    host: z
      .string()
      .trim()
      .max(512)
      .transform((value) => value.toLowerCase())
      .default(""),
    conversation: RemoteConversationTargetSchema.default({ mode: "last", id: "" }),
  })
  .strict();
export type RemoteTaskTarget = z.infer<typeof RemoteTaskTargetSchema>;

export const RemoteTaskInputSchema = z
  .object({
    text: z.string().trim().min(1).max(32_000),
    url: z.string().trim().max(4_096).default(""),
  })
  .strict();
export type RemoteTaskInput = z.infer<typeof RemoteTaskInputSchema>;

export const RemoteTaskCreateSchema = z
  .object({
    idempotencyKey: z.string().trim().max(200).default(""),
    action: RemoteTaskActionSchema,
    target: RemoteTaskTargetSchema.default({
      clientId: "",
      tabId: "",
      host: "",
      conversation: { mode: "last", id: "" },
    }),
    input: RemoteTaskInputSchema,
    expiresInMs: z
      .number()
      .int()
      .positive()
      .max(7 * 24 * 60 * 60_000)
      .default(15 * 60_000),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.action !== "tab.open_run") return;
    try {
      const url = new URL(value.input.url);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol");
    } catch {
      context.addIssue({ code: "custom", path: ["input", "url"], message: "HTTP(S) URL required" });
    }
  });
export type RemoteTaskCreate = z.infer<typeof RemoteTaskCreateSchema>;

export const RemoteTaskStatusSchema = z.enum([
  "queued",
  "claimed",
  "dispatched",
  "running",
  "completed",
  "failed",
  "cancelled",
  "cancel_requested",
  "uncertain",
]);
export type RemoteTaskStatus = z.infer<typeof RemoteTaskStatusSchema>;

const RemotePublicClaimSchema = z
  .object({
    clientId: RemoteIdSchema,
    leaderTabId: RemoteIdSchema,
    claimedAt: TimestampSchema,
    expiresAt: TimestampSchema,
  })
  .strict();

const RemotePublicExecutionSchema = z
  .object({
    clientId: RemoteIdSchema,
    tabId: RemoteIdSchema,
    convId: RemoteIdSchema,
    acceptedAt: TimestampSchema,
    lastEventAt: TimestampSchema,
    lastSequence: z.number().int().nonnegative(),
    lastEventHash: z.string(),
  })
  .strict();

export const RemotePublicTaskSchema = z
  .object({
    v: z.literal(1),
    taskId: RemoteIdSchema,
    idempotencyKey: z.string().max(200),
    action: RemoteTaskActionSchema,
    target: RemoteTaskTargetSchema,
    input: RemoteTaskInputSchema,
    resolvedClientId: z.string().max(200),
    resolvedTabId: z.string().max(200),
    resolvedConvId: z.string().max(200),
    status: RemoteTaskStatusSchema,
    blockedReason: z.string(),
    claim: RemotePublicClaimSchema.nullable(),
    execution: RemotePublicExecutionSchema.nullable(),
    result: z.string(),
    error: z.string(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    expiresAt: TimestampSchema,
    stateDeadlineAt: TimestampSchema.nullable().optional(),
    finishedAt: TimestampSchema.nullable(),
  })
  .strict();
export type RemotePublicTask = z.infer<typeof RemotePublicTaskSchema>;

export const RemoteTaskSchema = RemotePublicTaskSchema.extend({
  claimToken: z.string().min(1).max(512).optional(),
  executionToken: z.string().min(1).max(512).optional(),
}).strict();
export type RemoteTask = z.infer<typeof RemoteTaskSchema>;

const RemoteConversationSummarySchema = z
  .object({ id: RemoteIdSchema, title: z.string().max(300), updatedAt: TimestampSchema })
  .strict();

const RemoteClientTabSchema = z
  .object({
    tabId: RemoteIdSchema,
    host: z
      .string()
      .max(512)
      .transform((value) => value.toLowerCase()),
    url: z.string().max(4_096),
    title: z.string().max(1_000),
    state: z.string().max(32),
    activeConvId: z.string().max(200),
    recentConversations: z.array(RemoteConversationSummarySchema).max(20),
  })
  .strict();

export const RemoteClientSchema = z
  .object({
    clientId: RemoteIdSchema,
    clientName: z.string().max(200),
    leaderTabId: RemoteIdSchema,
    tabs: z.array(RemoteClientTabSchema).max(100),
    updatedAt: TimestampSchema.optional(),
  })
  .strict();
export type RemoteClient = z.infer<typeof RemoteClientSchema>;

export const RemotePullRequestSchema = z
  .object({
    client: RemoteClientSchema.omit({ updatedAt: true }),
    waitMs: z.number().int().min(0).max(25_000).default(0),
  })
  .strict();
export type RemotePullRequest = z.infer<typeof RemotePullRequestSchema>;

export const RemoteAcceptRequestSchema = z
  .object({
    claimToken: z.string().min(1).max(512),
    clientId: RemoteIdSchema,
    tabId: RemoteIdSchema,
    convId: RemoteIdSchema,
  })
  .strict();
export type RemoteAcceptRequest = z.infer<typeof RemoteAcceptRequestSchema>;

export const RemoteEventTypeSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "uncertain",
]);
export type RemoteEventType = z.infer<typeof RemoteEventTypeSchema>;

export const RemoteEventRequestSchema = z
  .object({
    executionToken: z.string().min(1).max(512),
    sequence: z.number().int().positive(),
    type: RemoteEventTypeSchema,
    result: z.string().max(100_000).default(""),
    error: z.string().max(100_000).default(""),
  })
  .strict();
export type RemoteEventRequest = z.infer<typeof RemoteEventRequestSchema>;

export const RemoteDisconnectRequestSchema = z.object({ clientId: RemoteIdSchema }).strict();
export type RemoteDisconnectRequest = z.infer<typeof RemoteDisconnectRequestSchema>;

export const RemoteCancelCommandSchema = z
  .object({ taskId: RemoteIdSchema, executionToken: z.string().min(1), tabId: RemoteIdSchema })
  .strict();
export type RemoteCancelCommand = z.infer<typeof RemoteCancelCommandSchema>;
