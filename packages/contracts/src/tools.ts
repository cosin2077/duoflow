import { z } from "zod";

import { ApprovalGrantIdSchema, ArtifactIdSchema, RunIdSchema, ToolCallIdSchema } from "./ids";

const TimestampSchema = z.number().int().nonnegative();

export const ToolCapabilitySchema = z
  .object({
    scope: z.enum(["page", "browser", "network", "local"]),
    effect: z.enum(["read", "reversible-write", "external-write"]),
    risk: z.enum(["low", "medium", "high", "critical"]),
    executor: z.enum(["content", "cdp", "background", "user-script", "companion"]),
    replay: z.enum(["safe", "reconcile", "never"]),
    permissions: z.array(z.string()),
  })
  .strict();

export const ToolDefinitionSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    description: z.string().min(1),
    parameters: z.record(z.string(), z.unknown()),
    capability: ToolCapabilitySchema,
  })
  .strict();

export const ToolCallStatusSchema = z.enum([
  "planned",
  "approved",
  "dispatched",
  "acknowledged",
  "committed",
  "failed",
  "uncertain",
]);

export const ToolCallSchema = z
  .object({
    id: ToolCallIdSchema,
    runId: RunIdSchema,
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
    capability: ToolCapabilitySchema,
    status: ToolCallStatusSchema,
    idempotencyKey: z.string().min(1),
    approvalGrantId: ApprovalGrantIdSchema.optional(),
    artifactIds: z.array(ArtifactIdSchema).default([]),
    observation: z.string().optional(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export const ApprovalGrantSchema = z
  .object({
    id: ApprovalGrantIdSchema,
    runId: RunIdSchema,
    sitePattern: z.string().min(1),
    capabilities: z.array(z.string().min(1)).min(1),
    toolCallId: ToolCallIdSchema.optional(),
    expiresAt: TimestampSchema,
    replayAllowed: z.boolean(),
    createdAt: TimestampSchema,
    signature: z.string().min(1),
  })
  .strict();

export type ToolCapability = z.infer<typeof ToolCapabilitySchema>;
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;
export type ToolCall = z.infer<typeof ToolCallSchema>;
export type ApprovalGrant = z.infer<typeof ApprovalGrantSchema>;
