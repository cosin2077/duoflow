import { z } from "zod";

export const PAGE_AUTOMATION_TRIGGERS = [
  "document_start",
  "dom_ready",
  "elements_available",
  "spa_navigation",
  "pageshow",
] as const;
export const PAGE_AUTOMATION_ACTIONS = ["remove", "hide"] as const;

const MAX_ORIGINS = 10;
const MAX_PATHS = 20;
const MAX_SELECTORS = 20;
const MAX_SELECTOR_LENGTH = 512;
const MAX_MATCHES = 500;
// Keep the public JSON Schema conservative enough to describe the same exact
// origin contract enforced by URL.origin === input in the runtime: no wildcard,
// credentials, query/hash, default port, or path.
const EXACT_ORIGIN_PATTERN =
  "^(?:http://(?:\\[[0-9A-Fa-f:.]+\\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(?!80$)[1-9][0-9]{0,4})?|https://(?:\\[[0-9A-Fa-f:.]+\\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(?!443$)[1-9][0-9]{0,4})?)$";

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
const PathSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => value.startsWith("/") && !/[^\w\-./*~%:@!$'()+,;=]/u.test(value),
    "path 必须是合法 pathname glob",
  );

export const PageAutomationTriggerSchema = z.enum(PAGE_AUTOMATION_TRIGGERS);
export const PageAutomationActionSchema = z.enum(PAGE_AUTOMATION_ACTIONS);
export const PageAutomationRuleInputSchema = z
  .object({
    schemaVersion: z.literal(1).optional(),
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{1,63}$/u)
      .optional(),
    name: z.string().trim().min(1).max(100),
    scope: z
      .object({
        origins: z.array(ExactOriginSchema).min(1).max(MAX_ORIGINS),
        paths: z.preprocess(
          (value) => (Array.isArray(value) && value.length === 0 ? ["/*"] : value),
          z.array(PathSchema).min(1).max(MAX_PATHS).default(["/*"]),
        ),
      })
      .strict(),
    triggers: z
      .array(PageAutomationTriggerSchema)
      .min(1)
      .superRefine((values, context) => {
        if (new Set(values).size !== values.length) {
          context.addIssue({ code: "custom", message: "triggers 不能重复" });
        }
      }),
    match: z
      .object({
        selectors: z
          .array(z.string().trim().min(1).max(MAX_SELECTOR_LENGTH))
          .min(1)
          .max(MAX_SELECTORS),
      })
      .strict(),
    action: z.object({ type: PageAutomationActionSchema }).strict(),
    options: z
      .object({
        maxMatches: z.number().int().min(1).max(MAX_MATCHES).default(100),
        debounceMs: z.number().int().min(50).max(2000).default(200),
        oncePerDocument: z.boolean().default(false),
      })
      .strict()
      .default({ maxMatches: 100, debounceMs: 200, oncePerDocument: false }),
    enabled: z.boolean().default(true),
    revision: z.number().int().positive().optional(),
    createdAt: z.number().int().positive().optional(),
    updatedAt: z.number().int().positive().optional(),
  })
  .strict();

export const PageAutomationCommandSchema = z
  .object({
    action: z.enum(["list", "create", "update", "delete", "enable", "disable", "test", "run_now"]),
    id: z.string().min(1).max(64).optional(),
    rule: PageAutomationRuleInputSchema.optional(),
    expectedRevision: z.number().int().positive().optional(),
    confirmed: z.boolean().optional(),
  })
  .strict();

export const ManagePageAutomationsCommandSchema = z
  .object({ type: z.literal("managePageAutomations"), command: PageAutomationCommandSchema })
  .strict();

export const PAGE_AUTOMATION_RULE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "scope", "triggers", "match", "action"],
  properties: {
    schemaVersion: { type: "integer", const: 1 },
    id: { type: "string", pattern: "^[a-z][a-z0-9_-]{1,63}$" },
    name: { type: "string", minLength: 1, maxLength: 100, pattern: ".*\\S.*" },
    scope: {
      type: "object",
      additionalProperties: false,
      required: ["origins"],
      properties: {
        origins: {
          type: "array",
          minItems: 1,
          maxItems: MAX_ORIGINS,
          uniqueItems: true,
          items: {
            type: "string",
            minLength: 1,
            maxLength: 2048,
            pattern: EXACT_ORIGIN_PATTERN,
          },
        },
        paths: {
          type: "array",
          minItems: 1,
          maxItems: MAX_PATHS,
          uniqueItems: true,
          items: {
            type: "string",
            minLength: 1,
            maxLength: 256,
            pattern: "^/[\\w\\-./*~%:@!$'()+,;=]+$",
          },
          default: ["/*"],
        },
      },
    },
    triggers: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", enum: [...PAGE_AUTOMATION_TRIGGERS] },
    },
    match: {
      type: "object",
      additionalProperties: false,
      required: ["selectors"],
      properties: {
        selectors: {
          type: "array",
          minItems: 1,
          maxItems: MAX_SELECTORS,
          uniqueItems: true,
          items: {
            type: "string",
            minLength: 1,
            maxLength: MAX_SELECTOR_LENGTH,
            pattern: ".*\\S.*",
          },
        },
      },
    },
    action: {
      type: "object",
      additionalProperties: false,
      required: ["type"],
      properties: { type: { type: "string", enum: [...PAGE_AUTOMATION_ACTIONS] } },
    },
    options: {
      type: "object",
      additionalProperties: false,
      properties: {
        maxMatches: { type: "integer", minimum: 1, maximum: MAX_MATCHES, default: 100 },
        debounceMs: { type: "integer", minimum: 50, maximum: 2000, default: 200 },
        oncePerDocument: { type: "boolean", default: false },
      },
      default: {},
    },
    enabled: { type: "boolean", default: true },
    revision: { type: "integer", minimum: 1 },
    createdAt: { type: "integer", minimum: 1 },
    updatedAt: { type: "integer", minimum: 1 },
  },
} as const;

export type PageAutomationRuleInput = z.input<typeof PageAutomationRuleInputSchema>;
