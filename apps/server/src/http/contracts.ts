import { z } from "zod";

export const ErrorResponseSchema = z.looseObject({
  ok: z.literal(false),
  code: z.string(),
  error: z.string(),
  requestId: z.string().optional(),
});

export const TaskParamsSchema = z.object({
  taskId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/),
});

const NonEmptyStringSchema = z.string().trim().min(1);
const OptionalStringSchema = z.string().optional();

export const FetchBodySchema = z.looseObject({
  url: z.string(),
  max_bytes: z.number().int().positive().optional(),
});
export const FetchBatchBodySchema = z.looseObject({
  urls: z.array(z.string()),
  max_bytes: z.number().int().positive().optional(),
});
// 分页参数以 UTF-8 字节计；读侧上限与写侧共享 FILE_WORKSPACE_MAX_BYTES，
// 超过该上限的文件必须靠 offset 分段读回，否则客户端会看到"数据丢失"。
export const FileReadBodySchema = z.looseObject({
  path: z.string(),
  offset: z.number().int().min(0).optional().describe("起始字节偏移（UTF-8 字节，默认 0）"),
  length: z
    .number()
    .int()
    .positive()
    .max(500 * 1024)
    .optional()
    .describe("本次读取字节数，上限 500 KiB（默认取到上限）"),
});
export const FileWriteBodySchema = z.looseObject({ path: z.string(), content: z.string() });
// 整段文本会被拼进单条 SSML 消息发往上游、音频全量缓存在内存，
// 因此必须有上限：bodyLimit（4 MiB）不是这个约束的表达方式。
export const TTS_TEXT_MAX_CHARS = 5_000;
// voice 会被拼进发往上游的 SSML。这里只接受合法的 Edge 语音标识形状，
// 而不是一份会随上游更新的固定清单：既能挡掉任意字符串与注入，又不会误杀真实语音。
export const TTS_VOICE_PATTERN = /^[a-z]{2,3}-[A-Z]{2}(?:-[a-z]{2,16}){0,2}-[A-Za-z]{3,32}Neural$/;
export const TtsBodySchema = z.looseObject({
  text: NonEmptyStringSchema.max(TTS_TEXT_MAX_CHARS),
  voice: z.string().trim().regex(TTS_VOICE_PATTERN, "voice 必须是合法的 Edge 语音标识").optional(),
});

const RecentConversationSchema = z.looseObject({
  id: NonEmptyStringSchema,
  title: OptionalStringSchema,
  updatedAt: z.number().optional(),
});
const RemoteTabSchema = z.looseObject({
  tabId: NonEmptyStringSchema,
  host: OptionalStringSchema,
  url: OptionalStringSchema,
  title: OptionalStringSchema,
  state: OptionalStringSchema,
  activeConvId: OptionalStringSchema,
  recentConversations: z.array(RecentConversationSchema).max(20).optional(),
});
const RemoteCapabilitySchema = z.string().trim().min(1).max(64);
const RemoteClientSchema = z.object({
  a2aVersion: z.literal("1.0").optional(),
  capabilities: z.array(RemoteCapabilitySchema).max(32).optional(),
  clientId: NonEmptyStringSchema,
  clientName: OptionalStringSchema,
  tabs: z.array(RemoteTabSchema).max(100),
  updatedAt: z.number(),
});
export const RemoteEndpointSchema = z.object({
  a2aVersion: z.literal("1.0").optional(),
  capabilities: z.array(RemoteCapabilitySchema).max(32).optional(),
  clientId: NonEmptyStringSchema.max(200),
  clientName: z.string().max(200).optional(),
  documentId: NonEmptyStringSchema.max(200),
  documentSequence: z.number().int().positive(),
  tab: RemoteTabSchema,
});

export const RemoteTaskCreateBodySchema = z.looseObject({
  idempotencyKey: OptionalStringSchema,
  action: z.enum(["agent.run", "agent.steer", "tab.open_run"]),
  sessionKey: OptionalStringSchema,
  ephemeral: z.boolean().optional(),
  target: z
    .looseObject({
      clientId: OptionalStringSchema,
      tabId: OptionalStringSchema,
      host: OptionalStringSchema,
      conversation: z
        .looseObject({
          mode: z.enum(["last", "new", "id", "session"]).optional(),
          id: OptionalStringSchema,
          sessionKey: OptionalStringSchema,
          ephemeral: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
  input: z.looseObject({ text: NonEmptyStringSchema, url: OptionalStringSchema }),
  parentTaskId: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/)
    .optional(),
  notBefore: z.number().int().positive().optional(),
  expiresInMs: z
    .number()
    .int()
    .positive()
    .max(7 * 24 * 60 * 60 * 1000)
    .optional(),
});
export const RemotePullBodySchema = z.strictObject({
  endpoint: RemoteEndpointSchema,
  registerOnly: z.boolean().optional(),
});
export const RemoteDisconnectBodySchema = z.object({
  clientId: NonEmptyStringSchema,
  tabId: NonEmptyStringSchema.optional(),
  documentId: NonEmptyStringSchema.optional(),
});
export const RemoteOpenBodySchema = z.object({
  claimToken: NonEmptyStringSchema,
  endpoint: RemoteEndpointSchema,
});
export const RemoteAcceptBodySchema = z.object({
  claimToken: NonEmptyStringSchema,
  clientId: NonEmptyStringSchema,
  tabId: NonEmptyStringSchema,
  convId: NonEmptyStringSchema,
  documentId: NonEmptyStringSchema,
});
export const RemoteEventBodySchema = z.looseObject({
  executionToken: NonEmptyStringSchema,
  sequence: z.number().int().positive(),
  type: z.enum(["queued", "running", "completed", "failed", "cancelled", "uncertain"]),
  result: OptionalStringSchema,
  error: OptionalStringSchema,
});

export const LiveResponseSchema = z.object({
  ok: z.literal(true),
  name: z.literal("duoflow-server"),
  status: z.literal("live"),
});
export const ReadyResponseSchema = z.object({
  ok: z.literal(true),
  name: z.literal("duoflow-server"),
  status: z.literal("ready"),
});
export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  name: z.literal("duoflow-server"),
  version: z.string(),
  serverVersion: z.string(),
  basePath: z.string(),
  capabilities: z.array(z.string()),
  root: z.string(),
  uptime: z.number().int().nonnegative(),
});
export const ToolsResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
  tools: z.array(z.unknown()),
});

export const PublicRemoteTaskSchema = z.looseObject({
  taskId: z.string(),
  action: z.enum(["agent.run", "agent.steer", "tab.open_run"]),
  status: z.enum([
    "queued",
    "claimed",
    "opening",
    "dispatched",
    "running",
    "cancel_requested",
    "uncertain",
    "completed",
    "failed",
    "cancelled",
  ]),
  target: z.object({
    clientId: z.string(),
    tabId: z.string(),
    host: z.string(),
    conversation: z.object({
      mode: z.enum(["last", "new", "id", "session"]),
      id: z.string(),
      sessionKey: z.string().optional(),
      ephemeral: z.boolean().optional(),
    }),
  }),
  input: z.object({ text: z.string(), url: z.string() }),
  createdAt: z.number(),
  updatedAt: z.number(),
  expiresAt: z.number(),
  stateDeadlineAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
});
export const RemoteTaskResponseSchema = z.object({
  ok: z.literal(true),
  task: PublicRemoteTaskSchema,
});
export const RemoteTaskListQuerySchema = z.object({
  taskId: z.string().trim().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  group: z.enum(["active", "scheduled", "attention", "history"]).optional(),
  source: z.enum(["a2a", "remote"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: PublicRemoteTaskSchema.shape.status.optional(),
  clientId: z.string().trim().min(1).max(200).optional(),
});
export const RemoteTaskListResponseSchema = z.object({
  summary: z.object({
    activeCount: z.number(),
    a2aTaskCount: z.number(),
    a2aActiveCount: z.number(),
    scheduledCount: z.number(),
    attentionCount: z.number(),
  }),
  ok: z.literal(true),
  total: z.number().int().nonnegative(),
  tasks: z.array(PublicRemoteTaskSchema),
});
export const RemoteClientsResponseSchema = z.object({
  ok: z.literal(true),
  clients: z.array(RemoteClientSchema),
});
export const RemotePullResponseSchema = z.object({
  ok: z.literal(true),
  task: PublicRemoteTaskSchema.nullable(),
  claimToken: z.string(),
  cancelCommands: z.array(
    z.object({ taskId: z.string(), executionToken: z.string(), tabId: z.string() }),
  ),
});
export const RemoteDisconnectResponseSchema = z.object({
  ok: z.literal(true),
  disconnected: z.literal(true),
  changed: z.number().int().nonnegative(),
});
export const RemoteAcceptResponseSchema = z.object({
  ok: z.literal(true),
  task: PublicRemoteTaskSchema,
  executionToken: z.string(),
  executionId: z.string(),
});
export const RemoteEventResponseSchema = z.object({
  ok: z.literal(true),
  task: PublicRemoteTaskSchema,
  duplicate: z.boolean(),
});

export const FetchResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    status: z.number().int(),
    contentType: z.string(),
    truncated: z.boolean(),
    content: z.string(),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export const FetchBatchResponseSchema = z.object({
  ok: z.literal(true),
  count: z.number().int().nonnegative(),
  results: z.array(z.intersection(FetchResultSchema, z.object({ url: z.string() }))),
});
export const FileReadResponseSchema = z.object({
  ok: z.literal(true),
  path: z.string(),
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
  content: z.string(),
  offset: z.number().int().nonnegative().describe("本次读取的起始字节偏移"),
  nextOffset: z
    .number()
    .int()
    .nonnegative()
    .describe("下一次读取应使用的 offset；已按完整码点对齐，读到文件末尾时等于 size"),
});
export const FileWriteResponseSchema = z.object({
  ok: z.literal(true),
  path: z.string(),
  bytes: z.number().int().nonnegative(),
});

export const VpsExecBodySchema = z.looseObject({
  command: z.string().trim().min(1).max(5000),
  cwd: z.string().max(512).optional(),
});
export const VpsApprovalSchema = z.object({
  id: z.string().min(1),
  commandPreview: z.string(),
  cwdPreview: z.string(),
  risk: z.enum(["low", "medium", "high"]),
  reason: z.string(),
  commandHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  expiresAt: z.number().int().positive(),
});
export const VpsApprovalApproveBodySchema = z.object({
  commandHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
export const VpsApprovalParamsSchema = z.object({ approvalId: z.string().min(1).max(128) });
export const VpsApprovalErrorSchema = z.object({
  ok: z.literal(false),
  code: z.enum([
    "approval_not_found",
    "approval_expired",
    "approval_consumed",
    "approval_hash_mismatch",
  ]),
  error: z.string(),
});
export const VpsApprovalDenyResponseSchema = z.object({
  ok: z.literal(true),
  denied: z.literal(true),
});
export const VpsExecResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    exit: z.number().int(),
    stdout: z.string(),
    stderr: z.string(),
    durationMs: z.number().int().nonnegative(),
    truncated: z.boolean(),
    reason: z
      .enum(["timeout", "output_limit"])
      .optional()
      .describe("本次执行被主动终止的原因；未终止时不出现"),
    cwd: z.string(),
  }),
  z.object({
    ok: z.literal(false),
    error: z.string(),
    layer: z.enum(["hard", "judge"]),
    decision: z.enum(["confirm", "deny"]).optional(),
    reason: z.string().optional(),
    need_confirmation: z.boolean().optional(),
    message: z.string().optional(),
    approval: VpsApprovalSchema.optional(),
  }),
]);
export const VpsApprovalActionResponseSchema = z.union([
  VpsExecResultSchema,
  VpsApprovalErrorSchema,
]);

export const TtsErrorResponseSchema = z.object({ ok: z.literal(false), error: z.string() });
export const TtsAudioResponseSchema = z
  .instanceof(Buffer)
  .meta({ type: "string", format: "binary" });

export const RemoteHandoffResponseSchema = z.object({
  ok: z.literal(true),
  task: PublicRemoteTaskSchema,
  claimToken: z.string(),
});

export const RemoteNavigateBodySchema = z.object({
  executionToken: NonEmptyStringSchema,
  url: z.string().url().max(4096),
});
export const RemoteResumeBodySchema = z.object({
  executionToken: NonEmptyStringSchema,
  endpoint: RemoteEndpointSchema,
  convId: NonEmptyStringSchema.max(200),
});
export const RemoteWsTicketResponseSchema = z.object({
  ok: z.literal(true),
  ticket: z.string(),
  expiresAt: z.number().int().nonnegative(),
});
export const RemoteConversationCreateBodySchema = z
  .object({
    tabId: z.union([NonEmptyStringSchema, z.number().int().nonnegative()]).optional(),
    title: z.string().trim().min(1).max(200).optional(),
  })
  .optional();
export const RemoteConversationRenameBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
});
export const RemoteConversationSelectBodySchema = z
  .object({
    tabId: z.union([NonEmptyStringSchema, z.number().int().nonnegative()]).optional(),
  })
  .optional();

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
    runId: NonEmptyStringSchema.max(200),
    seq: z.number().int().nonnegative().optional(),
    conversationId: NonEmptyStringSchema.max(200).optional(),
    title: z.string().max(300).optional(),
    origin: z.string().max(500).optional(),
    siteUrl: z.string().max(1000).optional(),
    model: z.string().max(200).optional(),
    mode: z.string().max(64).optional(),
    source: z.string().max(64).optional(),
    extensionVersion: z.string().max(64).optional(),
    eventType: LiveTelemetryEventTypeSchema,
    ts: z.number().int().nonnegative(),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type LiveTelemetryEvent = z.infer<typeof LiveTelemetryEventSchema>;
