import { z } from "zod";

import { ApprovalGrantIdSchema, ArtifactIdSchema, RunIdSchema, ToolCallIdSchema } from "./ids";

const TimestampSchema = z.number().int().nonnegative();
export const Sha256DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const ToolOutputTrustSchema = z.enum([
  "trusted-status",
  "page",
  "web",
  "server",
  "cross-tab",
  "attachment",
  "local-file",
  "generated-data",
]);
export const ToolSurfaceSchema = z.enum(["agent", "page-ui", "settings", "runtime"]);
export const ToolRuntimePolicySchema = z
  .object({
    outputTrust: ToolOutputTrustSchema,
    timeoutMs: z.number().int().min(100).max(300_000),
    surfaces: z.array(ToolSurfaceSchema).min(1),
  })
  .strict();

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
    runtime: ToolRuntimePolicySchema,
  })
  .strict();

export const HttpOriginSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === value &&
      url.username === "" &&
      url.password === ""
    );
  }, "Connect permissions must be exact HTTP(S) origins");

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
    enabled: z.boolean().default(true),
    version: z.number().int().positive().default(1),
    runtime: z.enum(["page", "privileged"]).default("page"),
    connectOrigins: z.array(HttpOriginSchema).max(32).default([]),
  })
  .strict();
export const PageToolCapabilityManifestSchema = z
  .object({
    dom: z.enum(["none", "read", "write"]),
    connectOrigins: z.array(HttpOriginSchema).max(32),
    storage: z.enum(["none", "read", "write"]),
    surfaces: z
      .array(z.enum(["agent", "page-ui"]))
      .min(1)
      .max(2),
    timeoutMs: z.number().int().min(100).max(300_000),
  })
  .strict();

export const PageProvidedToolSchema = CustomToolSchema.omit({
  implementation: true,
  enabled: true,
  version: true,
  runtime: true,
  connectOrigins: true,
})
  .extend({ manifest: PageToolCapabilityManifestSchema })
  .strict();

export const StoredSkillSchema = CustomToolSchema.extend({
  id: z.string().min(1).max(800),
  scope: z.enum(["global", "site"]),
  site: z.string().min(1).max(500).optional(),
  connectOrigins: z.array(HttpOriginSchema).max(32).default([]),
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

export const ToolApprovalContextSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("apps_operation"),
      operationId: z.string().min(1).max(256),
      connectionId: z.string().min(1).max(200),
      connectionLabel: z.string().max(400),
      summary: z.string().max(2000),
      targets: z
        .array(
          z
            .object({
              appId: z.string(),
              connectionId: z.string(),
              kind: z.string(),
              id: z.string(),
            })
            .strict(),
        )
        .max(100),
      snapshotDigest: Sha256DigestSchema,
      expiresAt: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("page_commit"),
      documentId: z.string().min(1).optional(),
      action: z.string().min(1).max(300),
      target: z.string().max(160),
      formAction: z.string().max(400).optional(),
      method: z.string().max(10).optional(),
      fields: z
        .array(z.object({ name: z.string().max(80), value: z.string().max(120) }).strict())
        .max(12)
        .default([]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("click_at_target"),
      documentId: z.string().min(1),
      targetToken: z.string().min(1),
      hit: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("callable_script"),
      scriptId: z.string().min(1).max(64),
      revision: z.number().int().positive(),
      sourceHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      documentId: z.string().min(1),
      url: z.string().url(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("server_shell"),
      serverUrl: z.string().url(),
      serverGeneration: z.number().int().positive(),
      approvalId: z.string().min(1).max(128),
      commandHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      commandPreview: z.string().max(5_000),
      cwdPreview: z.string().max(512),
      risk: z.enum(["low", "medium", "high"]),
      reason: z.string().max(2_000),
      expiresAt: z.number().int().positive(),
    })
    .strict(),
]);

export const ToolCallSchema = z
  .object({
    id: ToolCallIdSchema,
    runId: RunIdSchema,
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
    capability: ToolCapabilitySchema,
    definitionDigest: Sha256DigestSchema,
    status: ToolCallStatusSchema,
    idempotencyKey: z.string().min(1),
    approvalGrantId: ApprovalGrantIdSchema.optional(),
    approvalContext: ToolApprovalContextSchema.optional(),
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
    definitionDigest: Sha256DigestSchema,
    toolCallId: ToolCallIdSchema.optional(),
    requestDigest: Sha256DigestSchema.optional(),
    expiresAt: TimestampSchema,
    replayAllowed: z.boolean(),
    createdAt: TimestampSchema,
    signature: z.string().min(1),
  })
  .strict();

export type ToolCapability = z.infer<typeof ToolCapabilitySchema>;
export type ToolOutputTrust = z.infer<typeof ToolOutputTrustSchema>;
export type ToolSurface = z.infer<typeof ToolSurfaceSchema>;
export type ToolRuntimePolicy = z.infer<typeof ToolRuntimePolicySchema>;
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;
export type CustomTool = z.infer<typeof CustomToolSchema>;
export type PageToolCapabilityManifest = z.infer<typeof PageToolCapabilityManifestSchema>;
export type PageProvidedTool = z.infer<typeof PageProvidedToolSchema>;
export type StoredSkill = z.infer<typeof StoredSkillSchema>;
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;
export type ToolApprovalContext = z.infer<typeof ToolApprovalContextSchema>;
export type ToolCall = z.infer<typeof ToolCallSchema>;
export type ApprovalGrant = z.infer<typeof ApprovalGrantSchema>;
