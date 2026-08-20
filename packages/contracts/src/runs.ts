import { z } from "zod";

import {
  ConversationIdSchema,
  RunEventIdSchema,
  RunIdSchema,
  SessionIdSchema,
  ToolCallIdSchema,
} from "./ids";

const TimestampSchema = z.number().int().nonnegative();

export const RunModeSchema = z.enum(["observe", "autonomous", "full-control"]);
export const RunStatusSchema = z.enum([
  "created",
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
  "paused",
  "uncertain",
  "completed",
  "failed",
  "aborted",
]);

export const PageTargetSchema = z
  .object({
    tabId: z.number().int().nonnegative(),
    windowId: z.number().int().nonnegative().optional(),
    frameId: z.number().int().nonnegative().default(0),
    documentId: z.string().min(1).optional(),
    url: z.string().url().optional(),
    navigationEpoch: z.number().int().nonnegative().optional(),
    snapshotRevision: z.number().int().nonnegative().optional(),
  })
  .strict();

export const AgentRunSchema = z
  .object({
    id: RunIdSchema,
    sessionId: SessionIdSchema,
    conversationId: ConversationIdSchema,
    mode: RunModeSchema,
    status: RunStatusSchema,
    target: PageTargetSchema.optional(),
    activeToolCallId: ToolCallIdSchema.optional(),
    providerProfileId: z.string().min(1).optional(),
    revision: z.number().int().nonnegative(),
    eventSequence: z.number().int().nonnegative(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .superRefine((run, context) => {
    const requiresDocument = ["running", "waiting_model", "waiting_tool"].includes(run.status);
    if (requiresDocument && !run.target?.documentId) {
      context.addIssue({
        code: "custom",
        path: ["target", "documentId"],
        message: `${run.status} runs require a target document`,
      });
    }
  });

export const RunEventTypeSchema = z.enum([
  "created",
  "started",
  "model_requested",
  "model_completed",
  "tool_planned",
  "tool_dispatched",
  "tool_committed",
  "document_waiting",
  "document_bound",
  "document_rebound",
  "tab_opened",
  "paused",
  "resumed",
  "runtime_recovered",
  "completed",
  "failed",
  "aborted",
  "uncertain",
]);

export const RunEventSchema = z
  .object({
    id: RunEventIdSchema,
    runId: RunIdSchema,
    sequence: z.number().int().positive(),
    type: RunEventTypeSchema,
    payload: z.record(z.string(), z.unknown()).default({}),
    createdAt: TimestampSchema,
  })
  .strict();

export type RunMode = z.infer<typeof RunModeSchema>;
export type RunStatus = z.infer<typeof RunStatusSchema>;
export type PageTarget = z.infer<typeof PageTargetSchema>;
export type AgentRun = z.infer<typeof AgentRunSchema>;
export type RunEventType = z.infer<typeof RunEventTypeSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;
