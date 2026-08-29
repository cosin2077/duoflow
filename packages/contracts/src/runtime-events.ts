import { z } from "zod";

const RuntimeTimestampSchema = z.number().int().nonnegative();

export const RuntimeLifecycleEventTypeSchema = z.enum([
  "agent.run.requested",
  "agent.run.started",
  "agent.run.completed",
  "agent.run.failed",
  "agent.run.cancelled",
  "tool.started",
  "tool.completed",
  "tool.failed",
  "navigation.resume.requested",
  "navigation.resume.completed",
  "navigation.resume.failed",
  "conversation.compact.requested",
  "conversation.compact.completed",
  "conversation.compact.failed",
  "runtime.task.changed",
  "server.task.received",
  "server.task.cancel.requested",
]);

export const RuntimeEventScopeSchema = z
  .object({
    host: z.string().trim().min(1).max(500).optional(),
    conversationId: z.string().trim().min(1).max(128).optional(),
    runId: z.string().trim().min(1).max(128).optional(),
    tabId: z.number().int().nonnegative().optional(),
  })
  .strict();

export const RuntimeEventEnvelopeSchema = z
  .object({
    id: z.string().min(1).max(512),
    type: RuntimeLifecycleEventTypeSchema,
    payload: z.record(z.string(), z.unknown()).default({}),
    source: z.string().trim().min(1).max(128),
    scope: RuntimeEventScopeSchema,
    scopeKey: z.string().max(1_024),
    correlationId: z.string().trim().min(1).max(256).optional(),
    sequence: z.number().int().positive(),
    createdAt: RuntimeTimestampSchema,
  })
  .strict();

export type RuntimeLifecycleEventType = z.infer<typeof RuntimeLifecycleEventTypeSchema>;
export type RuntimeEventScope = z.infer<typeof RuntimeEventScopeSchema>;
export type RuntimeEventEnvelope = z.infer<typeof RuntimeEventEnvelopeSchema>;
