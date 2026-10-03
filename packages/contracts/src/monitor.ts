import { z } from "zod";

const CompareOp = z.enum(["gt", "gte", "lt", "lte", "eq"]);
export const MonitorConditionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("element"),
      op: z.enum(["present", "gone", "visible", "hidden", "clickable"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("text"),
      op: z.enum(["includes", "equals", "changed"]),
      value: z.string().max(4096).optional(),
    })
    .strict()
    .refine((condition) => condition.op === "changed" || Boolean(condition.value), {
      message: "text includes/equals require value",
    }),
  z
    .object({
      kind: z.enum(["number", "delta", "percent"]),
      op: CompareOp,
      value: z.union([z.number().finite(), z.string().trim().min(1).max(256)]),
    })
    .strict(),
]);
export const MonitorObservationSchema = z
  .object({
    at: z.number().int().nonnegative(),
    url: z.string().url().max(4096),
    valid: z.boolean(),
    exists: z.boolean(),
    visible: z.boolean(),
    clickable: z.boolean(),
    text: z.string().max(4096).optional(),
    error: z.string().max(300).optional(),
  })
  .strict();
export const MonitorRecordSchema = z
  .object({
    version: z.literal(1),
    title: z.string().min(1).max(120),
    url: z.string().url().max(4096),
    selector: z.string().min(1).max(1000),
    condition: MonitorConditionSchema,
    baseline: MonitorObservationSchema.optional(),
    lastObservation: MonitorObservationSchema.optional(),
    state: z.enum(["waiting", "blocked", "paused", "matched", "expired", "cancelled"]),
    revision: z.number().int().positive(),
    createdAt: z.number().int().nonnegative(),
    deadlineAt: z.number().int().nonnegative(),
    checks: z.number().int().nonnegative(),
    changeCount: z.number().int().nonnegative(),
    evidence: MonitorObservationSchema.optional(),
    matchedAt: z.number().int().nonnegative().optional(),
    notification: z.enum(["none", "attempted", "sent", "failed", "uncertain"]).default("none"),
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const MonitorArgumentsSchema = z
  .object({
    action: z.enum(["create", "get", "list", "pause", "resume", "cancel", "remove"]),
    id: z.string().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    selector: z.string().trim().min(1).max(1000).optional(),
    condition: MonitorConditionSchema.optional(),
    intervalMs: z.number().int().min(5000).max(3600000).default(15000),
    timeoutMs: z.number().int().min(5000).max(604800000).default(3600000),
    expectedRevision: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export type MonitorCondition = z.infer<typeof MonitorConditionSchema>;
export type MonitorObservation = z.infer<typeof MonitorObservationSchema>;
export type MonitorRecord = z.infer<typeof MonitorRecordSchema>;
