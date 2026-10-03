import { z } from "zod";
import { ConversationIdSchema } from "./ids";
import { MonitorRecordSchema } from "./monitor";

const RuntimeIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._-]*$/i);
const RuntimeTimestampSchema = z.number().int().nonnegative();

export const RuntimeTaskScheduleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delay"), delayMs: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal("once"), runAt: RuntimeTimestampSchema }).strict(),
  z.object({ type: z.literal("interval"), intervalMs: z.number().int().min(1_000) }).strict(),
]);

export const RuntimeAgentActionSchema = z
  .object({
    type: z.literal("agent"),
    instruction: z.string().trim().min(1).max(32_000),
    trigger: z.enum(["queue", "run-if-idle", "steer"]).default("queue"),
    allowSteer: z.boolean().default(false),
  })
  .strict()
  .refine((action) => action.trigger !== "steer" || action.allowSteer, {
    message: "Runtime steer actions require explicit authorization",
    path: ["allowSteer"],
  });

export const RuntimeEventActionSchema = z
  .object({
    type: z.literal("event"),
    event: RuntimeIdentifierSchema,
    payload: z.unknown().optional(),
  })
  .strict();

export const RuntimeTaskActionSchema = z.union([
  RuntimeAgentActionSchema,
  RuntimeEventActionSchema,
]);

export const RuntimeTaskClaimSchema = z
  .object({
    token: z.string().min(1),
    owner: z.string().min(1),
    scheduledAt: RuntimeTimestampSchema,
    claimedAt: RuntimeTimestampSchema,
    expiresAt: RuntimeTimestampSchema,
  })
  .strict();

export const RuntimeTaskSchema = z
  .object({
    id: RuntimeIdentifierSchema,
    pluginId: RuntimeIdentifierSchema.default("system"),
    conversationId: ConversationIdSchema.optional(),
    schedule: RuntimeTaskScheduleSchema,
    action: RuntimeTaskActionSchema,
    monitor: MonitorRecordSchema.optional(),
    misfire: z.enum(["coalesce", "run-once", "skip"]).default("coalesce"),
    enabled: z.boolean().default(true),
    nextRunAt: RuntimeTimestampSchema.nullable(),
    lastRunAt: RuntimeTimestampSchema.optional(),
    failureCount: z.number().int().nonnegative().default(0),
    claim: RuntimeTaskClaimSchema.optional(),
    lastQueuedOccurrenceAt: RuntimeTimestampSchema.optional(),
    lastStatus: z
      .enum([
        "pending",
        "running",
        "queued",
        "deferred",
        "skipped",
        "completed",
        "failed",
        "cancelled",
      ])
      .default("pending"),
    lastError: z.string().max(500).optional(),
    createdAt: RuntimeTimestampSchema,
    updatedAt: RuntimeTimestampSchema,
  })
  .strict();

export const RuntimeTaskDefinitionSchema = RuntimeTaskSchema.omit({
  nextRunAt: true,
  lastRunAt: true,
  failureCount: true,
  claim: true,
  lastQueuedOccurrenceAt: true,
  lastStatus: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  id: RuntimeIdentifierSchema.optional(),
  pluginId: RuntimeIdentifierSchema.default("system"),
  misfire: z.enum(["coalesce", "run-once", "skip"]).default("coalesce"),
  enabled: z.boolean().default(true),
});

export const RuntimePluginSubscriptionSchema = z
  .object({
    event: RuntimeIdentifierSchema,
    conversationId: ConversationIdSchema.optional(),
    instruction: z.string().trim().min(1).max(32_000),
    trigger: z.enum(["queue", "run-if-idle", "steer"]).default("queue"),
    allowSteer: z.boolean().default(false),
  })
  .strict()
  .refine((subscription) => subscription.trigger !== "steer" || subscription.allowSteer, {
    message: "Runtime steer subscriptions require explicit authorization",
    path: ["allowSteer"],
  });

export const RuntimePluginCapabilitiesSchema = z
  .object({
    subscriptions: RuntimeIdentifierSchema.array().max(64),
    emits: RuntimeIdentifierSchema.array().max(64),
    schedules: z.boolean(),
  })
  .strict();

export const RuntimePluginSchema = z
  .object({
    id: RuntimeIdentifierSchema,
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
    owner: z
      .union([
        z.object({ kind: z.literal("trusted") }).strict(),
        z
          .object({
            kind: z.literal("page"),
            origin: z.string().url(),
            tabId: z.number().int().nonnegative(),
            frameId: z.number().int().nonnegative(),
            documentId: z.string().min(1),
            capabilityDigest: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .strict(),
      ])
      .default({ kind: "trusted" }),
    capabilities: RuntimePluginCapabilitiesSchema.default({
      subscriptions: [],
      emits: [],
      schedules: false,
    }),
    subscriptions: RuntimePluginSubscriptionSchema.array().max(64).default([]),
    taskIds: RuntimeIdentifierSchema.array().max(128).default([]),
    createdAt: RuntimeTimestampSchema,
    updatedAt: RuntimeTimestampSchema,
  })
  .strict();

export const RuntimePluginRegistrationSchema = z
  .object({
    id: RuntimeIdentifierSchema,
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
    capabilities: RuntimePluginCapabilitiesSchema.default({
      subscriptions: [],
      emits: [],
      schedules: false,
    }),
    subscriptions: RuntimePluginSubscriptionSchema.array().max(64).default([]),
  })
  .strict();

export type RuntimeTaskSchedule = z.infer<typeof RuntimeTaskScheduleSchema>;
export type RuntimeTaskAction = z.infer<typeof RuntimeTaskActionSchema>;
export type RuntimeTaskClaim = z.infer<typeof RuntimeTaskClaimSchema>;
export type RuntimeTask = z.infer<typeof RuntimeTaskSchema>;
export type RuntimeTaskDefinition = z.infer<typeof RuntimeTaskDefinitionSchema>;
export type RuntimePluginSubscription = z.infer<typeof RuntimePluginSubscriptionSchema>;
export type RuntimePluginCapabilities = z.infer<typeof RuntimePluginCapabilitiesSchema>;
export type RuntimePlugin = z.infer<typeof RuntimePluginSchema>;
export type RuntimePluginRegistration = z.infer<typeof RuntimePluginRegistrationSchema>;
export type RuntimePluginRegistrationInput = z.input<typeof RuntimePluginRegistrationSchema>;
