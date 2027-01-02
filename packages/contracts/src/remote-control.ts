import { z } from "zod";

const TimestampSchema = z.number().int().nonnegative();
const RemoteIdSchema = z.string().trim().min(1).max(200);
const RemoteCapabilitySchema = z.string().trim().min(1).max(64);

/** Reserved virtual tabId for client-level direct agent chat without a bound webpage tab. */
export const REMOTE_AGENT_TAB_ID = "__agent__";

export function isRemoteAgentTabId(tabId: string | undefined): boolean {
  return tabId === REMOTE_AGENT_TAB_ID;
}

export const RemoteTaskActionSchema = z.enum(["agent.run", "agent.steer", "tab.open_run"]);
export type RemoteTaskAction = z.infer<typeof RemoteTaskActionSchema>;

export const RemoteConversationTargetSchema = z
  .object({
    mode: z.enum(["last", "new", "id", "session"]).default("last"),
    id: z.string().trim().max(200).default(""),
    sessionKey: z.string().trim().min(1).max(200).optional(),
    ephemeral: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === "id" && !value.id) {
      context.addIssue({ code: "custom", message: "conversation.id is required for id mode" });
    }
    if (value.mode === "session" && !value.sessionKey) {
      context.addIssue({
        code: "custom",
        message: "conversation.sessionKey is required for session mode",
      });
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
      .default(60 * 60_000),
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
  "opening",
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
    leaderTabId: RemoteIdSchema.optional(),
    tabId: RemoteIdSchema.optional(),
    documentId: RemoteIdSchema.optional(),
    claimedAt: TimestampSchema,
    expiresAt: TimestampSchema,
  })
  .strict();

const RemotePublicExecutionSchema = z
  .object({
    id: RemoteIdSchema.optional(),
    phase: z.enum(["accepted", "queued", "running"]).optional(),
    origin: z.string().max(512).optional(),
    navigation: z
      .object({ url: z.string().url().max(4_096), expiresAt: TimestampSchema })
      .strict()
      .nullable()
      .optional(),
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
    v: z.literal(1).optional(),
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
    opening: z
      .object({
        clientId: RemoteIdSchema,
        tabId: RemoteIdSchema,
        url: z.string().url().max(4_096),
        expiresAt: TimestampSchema,
      })
      .strict()
      .nullable()
      .optional(),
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
  openTabPrepared: z.boolean().optional(),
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
    capabilities: z.array(RemoteCapabilitySchema).max(32).optional(),
    tabs: z.array(RemoteClientTabSchema).max(100),
    updatedAt: TimestampSchema,
  })
  .strict();
export type RemoteClient = z.infer<typeof RemoteClientSchema>;

export const RemoteEndpointSchema = z
  .object({
    a2aVersion: z.literal("1.0").optional(),
    capabilities: z.array(RemoteCapabilitySchema).max(32).optional(),
    clientId: RemoteIdSchema,
    clientName: z.string().max(200).default(""),
    documentId: RemoteIdSchema,
    documentSequence: z.number().int().positive(),
    tab: RemoteClientTabSchema,
  })
  .strict();
export type RemoteEndpoint = z.infer<typeof RemoteEndpointSchema>;

export const RemotePullRequestSchema = z
  .object({
    endpoint: RemoteEndpointSchema,
    registerOnly: z.boolean().optional(),
  })
  .strict();
export type RemotePullRequest = z.infer<typeof RemotePullRequestSchema>;

export const RemoteAcceptRequestSchema = z
  .object({
    claimToken: z.string().min(1).max(512),
    clientId: RemoteIdSchema,
    tabId: RemoteIdSchema,
    documentId: RemoteIdSchema,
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
    result: z
      .string()
      .max(64 * 1024)
      .default(""),
    error: z
      .string()
      .max(64 * 1024)
      .default(""),
  })
  .strict();
export type RemoteEventRequest = z.infer<typeof RemoteEventRequestSchema>;

export const RemoteDisconnectRequestSchema = z
  .object({
    clientId: RemoteIdSchema,
    tabId: RemoteIdSchema.optional(),
    documentId: RemoteIdSchema.optional(),
  })
  .strict();
export type RemoteDisconnectRequest = z.infer<typeof RemoteDisconnectRequestSchema>;

export const RemoteOpenRequestSchema = z
  .object({ claimToken: z.string().min(1).max(512), endpoint: RemoteEndpointSchema })
  .strict();
export type RemoteOpenRequest = z.infer<typeof RemoteOpenRequestSchema>;

export const RemoteHandoffResponseSchema = z
  .object({
    ok: z.literal(true),
    task: RemotePublicTaskSchema,
    claimToken: z.string().min(1).max(512),
  })
  .strict();

export const RemoteNavigateRequestSchema = z
  .object({
    executionToken: z.string().min(1).max(512),
    url: z.string().url().max(4_096),
  })
  .strict();
export type RemoteNavigateRequest = z.infer<typeof RemoteNavigateRequestSchema>;

export const RemoteResumeRequestSchema = z
  .object({
    executionToken: z.string().min(1).max(512),
    endpoint: RemoteEndpointSchema,
    convId: RemoteIdSchema,
  })
  .strict();
export type RemoteResumeRequest = z.infer<typeof RemoteResumeRequestSchema>;

export const RemoteCancelCommandSchema = z
  .object({ taskId: RemoteIdSchema, executionToken: z.string().min(1), tabId: RemoteIdSchema })
  .strict();
export type RemoteCancelCommand = z.infer<typeof RemoteCancelCommandSchema>;

export const RemoteWsTicketResponseSchema = z
  .object({
    ok: z.literal(true),
    ticket: z.string().min(1).max(512),
    expiresAt: TimestampSchema,
  })
  .strict();
export type RemoteWsTicketResponse = z.infer<typeof RemoteWsTicketResponseSchema>;

export const RemoteWsClientMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("client.hello"),
      requestId: RemoteIdSchema.optional(),
      clientId: RemoteIdSchema,
      clientName: z.string().max(200).default(""),
      endpoints: z.array(RemoteEndpointSchema).max(100),
    })
    .strict(),
  z
    .object({
      type: z.literal("endpoint.upsert"),
      requestId: RemoteIdSchema.optional(),
      endpoint: RemoteEndpointSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("endpoint.remove"),
      requestId: RemoteIdSchema.optional(),
      clientId: RemoteIdSchema,
      tabId: RemoteIdSchema.optional(),
      documentId: RemoteIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.open"),
      requestId: RemoteIdSchema,
      taskId: RemoteIdSchema,
      claimToken: z.string().min(1).max(512),
      endpoint: RemoteEndpointSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.handoff"),
      requestId: RemoteIdSchema,
      taskId: RemoteIdSchema,
      endpoint: RemoteEndpointSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.accept"),
      requestId: RemoteIdSchema,
      taskId: RemoteIdSchema,
      claimToken: z.string().min(1).max(512),
      clientId: RemoteIdSchema,
      tabId: RemoteIdSchema,
      documentId: RemoteIdSchema,
      convId: RemoteIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.navigate"),
      requestId: RemoteIdSchema,
      taskId: RemoteIdSchema,
      executionToken: z.string().min(1).max(512),
      url: z.string().url().max(4_096),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.resume"),
      requestId: RemoteIdSchema,
      taskId: RemoteIdSchema,
      executionToken: z.string().min(1).max(512),
      endpoint: RemoteEndpointSchema,
      convId: RemoteIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("task.event"),
      requestId: RemoteIdSchema.optional(),
      taskId: RemoteIdSchema,
      executionToken: z.string().min(1).max(512),
      sequence: z.number().int().positive(),
      eventType: RemoteEventTypeSchema,
      result: z
        .string()
        .max(64 * 1024)
        .default(""),
      error: z
        .string()
        .max(64 * 1024)
        .default(""),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.delta"),
      taskId: RemoteIdSchema,
      executionToken: z.string().min(1).max(512),
      kind: z.enum(["text", "thinking", "tool", "status"]),
      text: z
        .string()
        .max(16 * 1024)
        .optional(),
      detail: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("rpc.result"),
      requestId: RemoteIdSchema,
      ok: z.boolean(),
      data: z.record(z.string(), z.unknown()).optional(),
      code: z.string().optional(),
      error: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("ping"),
      ts: TimestampSchema.optional(),
    })
    .strict(),
]);
export type RemoteWsClientMessage = z.infer<typeof RemoteWsClientMessageSchema>;

export const RemoteWsRpcMethodSchema = z.enum([
  "conversations.list",
  "conversations.get",
  "conversations.message.get",
  "conversations.create",
  "conversations.rename",
  "conversations.delete",
  "conversations.select",
  "tabs.open",
  "tabs.close",
  "tabs.navigate",
  "tabs.screenshot",
  "tabs.content",
  "tabs.eval",
  "tabs.snapshot",
  "tabs.act",
  "tabs.wait",
  "tabs.batch",
  "tabs.history",
  "tabs.network",
  "tabs.console",
]);
export type RemoteWsRpcMethod = z.infer<typeof RemoteWsRpcMethodSchema>;

export const LiveTelemetryEventTypeSchema = z.enum([
  "run.start",
  "model.request",
  "model.response",
  "model.failure",
  "tool.call",
  "tool.result",
  "tool.failure",
  "run.end",
]);
export type LiveTelemetryEventType = z.infer<typeof LiveTelemetryEventTypeSchema>;

export const LiveTelemetryEventSchema = z
  .object({
    runId: RemoteIdSchema,
    seq: z.number().int().nonnegative().optional(),
    conversationId: RemoteIdSchema.optional(),
    title: z.string().max(300).optional(),
    origin: z.string().max(500).optional(),
    siteUrl: z.string().max(1000).optional(),
    model: z.string().max(200).optional(),
    mode: z.string().max(64).optional(),
    source: z.string().max(64).optional(),
    extensionVersion: z.string().max(64).optional(),
    eventType: LiveTelemetryEventTypeSchema,
    ts: TimestampSchema,
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type LiveTelemetryEvent = z.infer<typeof LiveTelemetryEventSchema>;

export const RemoteWsServerMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("server.welcome"),
      heartbeatMs: z.number().int().positive(),
      serverVersion: z.string().max(64).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.dispatch"),
      task: RemotePublicTaskSchema,
      claimToken: z.string().min(1).max(512),
    })
    .strict(),
  z
    .object({
      type: z.literal("task.cancel"),
      taskId: RemoteIdSchema,
      executionToken: z.string().min(1),
      tabId: RemoteIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("rpc.call"),
      requestId: RemoteIdSchema,
      method: RemoteWsRpcMethodSchema,
      params: z.record(z.string(), z.unknown()).default({}),
    })
    .strict(),
  z
    .object({
      type: z.literal("telemetry.watch"),
      enabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("ack"),
      requestId: RemoteIdSchema,
      ok: z.boolean(),
      data: z.record(z.string(), z.unknown()).optional(),
      code: z.string().optional(),
      error: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("pong"),
      ts: TimestampSchema.optional(),
    })
    .strict(),
]);
export type RemoteWsServerMessage = z.infer<typeof RemoteWsServerMessageSchema>;
