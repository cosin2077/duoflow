import { z } from "zod";

import { ApprovalGrantIdSchema, ArtifactIdSchema, RunIdSchema, ToolCallIdSchema } from "./ids";

const TimestampSchema = z.number().int().nonnegative();

export const ToolCapabilitySchema = z
  .object({
    scope: z.enum(["page", "browser", "network", "local"]),
    effect: z.enum(["read", "reversible-write", "external-write"]),
    risk: z.enum(["low", "medium", "high", "critical"]),
    executor: z.enum([
      "content",
      "cdp",
      "background",
      "user-script",
      "page",
      "companion",
      "server",
    ]),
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

export const CustomToolSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    description: z.string().trim().min(1).max(2_000),
    parameters: z.record(z.string(), z.unknown()).default({
      type: "object",
      properties: {},
      additionalProperties: false,
    }),
    implementation: z.string().trim().min(1).max(200_000),
  })
  .strict();

export const PageProvidedToolSchema = CustomToolSchema.omit({ implementation: true }).strict();

export const StoredSkillSchema = CustomToolSchema.extend({
  id: z.string().min(1).max(800),
  scope: z.enum(["global", "site"]),
  site: z.string().min(1).max(500).optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})
  .strict()
  .superRefine((skill, context) => {
    if (skill.scope === "site" && skill.site === undefined) {
      context.addIssue({ code: "custom", path: ["site"], message: "Site skill requires a site" });
    }
    if (skill.scope === "global" && skill.site !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["site"],
        message: "Global skill cannot have a site",
      });
    }
  });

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
export type CustomTool = z.infer<typeof CustomToolSchema>;
export type PageProvidedTool = z.infer<typeof PageProvidedToolSchema>;
export type StoredSkill = z.infer<typeof StoredSkillSchema>;
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;
export type ToolCall = z.infer<typeof ToolCallSchema>;
export type ApprovalGrant = z.infer<typeof ApprovalGrantSchema>;
