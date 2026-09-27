import { z } from "zod";

export const LIFECYCLE_HOOK_TRIGGERS = [
  "document_start",
  "dom_ready",
  "elements_available",
  "spa_navigation",
  "pageshow",
] as const;

export const LifecycleHookTriggerSchema = z.enum(LIFECYCLE_HOOK_TRIGGERS);
export type LifecycleHookTrigger = (typeof LIFECYCLE_HOOK_TRIGGERS)[number];
export const LifecycleHookExecutionWorldSchema = z.enum(["MAIN", "USER_SCRIPT"]);
export type LifecycleHookExecutionWorld = z.infer<typeof LifecycleHookExecutionWorldSchema>;

const ExactOriginSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash &&
        url.origin === value
      );
    } catch {
      return false;
    }
  }, "origin 必须是精确的 http/https origin");

const LifecycleHookConnectOriginsSchema = z
  .array(ExactOriginSchema)
  .max(50)
  .superRefine((values, context) => {
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: "custom", message: "connectOrigins 不能重复" });
    }
  })
  .default([]);

const LifecycleHookAllowedToolNamesSchema = z
  .array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u))
  .max(80)
  .superRefine((values, context) => {
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: "custom", message: "allowedToolNames 不能重复" });
    }
  })
  .default([]);

export const LifecycleHookScopeSchema = z.union([
  z.literal("global"),
  z.object({ type: z.literal("global") }).strict(),
  z.object({ type: z.literal("origin"), origin: ExactOriginSchema }).strict(),
]);

export const LifecycleHookOptionsSchema = z
  .object({
    debounceMs: z.number().int().min(50).max(5000).default(200),
    timeoutMs: z.number().int().min(100).max(120_000).default(10_000),
    maxRunsPerDocument: z.number().int().min(1).max(1000).default(100),
  })
  .strict()
  .default({ debounceMs: 200, timeoutMs: 10_000, maxRunsPerDocument: 100 });

export const LifecycleHookInputSchema = z
  .object({
    schemaVersion: z.literal(1).optional(),
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{1,63}$/u)
      .optional(),
    name: z.string().trim().min(1).max(100),
    scope: LifecycleHookScopeSchema,
    triggers: z
      .array(LifecycleHookTriggerSchema)
      .min(1)
      .max(LIFECYCLE_HOOK_TRIGGERS.length)
      .superRefine((values, context) => {
        if (new Set(values).size !== values.length) {
          context.addIssue({ code: "custom", message: "triggers 不能重复" });
        }
      }),
    source: z
      .string()
      .trim()
      .min(1)
      .max(64 * 1024),
    executionWorld: LifecycleHookExecutionWorldSchema.default("MAIN"),
    connectOrigins: LifecycleHookConnectOriginsSchema,
    allowedToolNames: LifecycleHookAllowedToolNamesSchema,
    options: LifecycleHookOptionsSchema,
    enabled: z.boolean().default(true),
    revision: z.number().int().positive().optional(),
    createdAt: z.number().int().positive().optional(),
    updatedAt: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.allowedToolNames.length > 0 && value.executionWorld !== "USER_SCRIPT") {
      context.addIssue({
        code: "custom",
        path: ["executionWorld"],
        message: "Hook 工具调用需要启用扩展隔离世界",
      });
    }
  });

export const LifecycleHookCommandSchema = z
  .object({
    action: z.enum(["list", "create", "update", "delete", "enable", "disable", "test", "run_now"]),
    id: z.string().min(1).max(64).optional(),
    hook: z.record(z.string(), z.unknown()).optional(),
    expectedRevision: z.number().int().positive().optional(),
    confirmed: z.boolean().optional(),
  })
  .strict();

export const ManageLifecycleHooksCommandSchema = z
  .object({ type: z.literal("manageLifecycleHooks"), command: LifecycleHookCommandSchema })
  .strict();

export type LifecycleHookInput = z.input<typeof LifecycleHookInputSchema>;
export type LifecycleHookCommand = z.infer<typeof LifecycleHookCommandSchema>;

export const LIFECYCLE_HOOK_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "scope", "triggers", "source"],
  properties: {
    schemaVersion: { type: "integer", const: 1 },
    id: { type: "string", pattern: "^[a-z][a-z0-9_-]{1,63}$" },
    name: { type: "string", minLength: 1, maxLength: 100 },
    scope: {
      oneOf: [
        { type: "string", enum: ["global"] },
        { type: "object", additionalProperties: false, properties: { type: { const: "global" } } },
        {
          type: "object",
          additionalProperties: false,
          required: ["type", "origin"],
          properties: {
            type: { const: "origin" },
            origin: { type: "string", format: "uri" },
          },
        },
      ],
    },
    triggers: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { enum: [...LIFECYCLE_HOOK_TRIGGERS] },
    },
    source: { type: "string", minLength: 1, maxLength: 64 * 1024 },
    executionWorld: { type: "string", enum: ["MAIN", "USER_SCRIPT"], default: "MAIN" },
    connectOrigins: {
      type: "array",
      maxItems: 50,
      uniqueItems: true,
      items: { type: "string", format: "uri" },
      default: [],
    },
    allowedToolNames: {
      type: "array",
      maxItems: 80,
      uniqueItems: true,
      items: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
      default: [],
    },
    options: {
      type: "object",
      additionalProperties: false,
      properties: {
        debounceMs: { type: "integer", minimum: 50, maximum: 5000, default: 200 },
        timeoutMs: { type: "integer", minimum: 100, maximum: 120_000, default: 10_000 },
        maxRunsPerDocument: { type: "integer", minimum: 1, maximum: 1000, default: 100 },
      },
      default: {},
    },
    enabled: { type: "boolean", default: true },
    revision: { type: "integer", minimum: 1 },
    createdAt: { type: "integer", minimum: 1 },
    updatedAt: { type: "integer", minimum: 1 },
  },
} as const;
