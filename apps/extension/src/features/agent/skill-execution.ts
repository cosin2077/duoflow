import { z } from "zod";
export const SkillExecutionSchema = z
  .object({
    runId: z.string(),
    conversationId: z.string(),
    taskCycleId: z.string(),
    callId: z.string(),
    origin: z.string(),
    name: z.string(),
    scope: z.enum(["global", "site"]),
    version: z.number().int().positive(),
    guideSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    inputKeys: z.array(z.string().max(80)).max(100),
    observedAt: z.number().nonnegative(),
    stage: z.literal("guide-loaded"),
  })
  .strict();
export type SkillExecution = z.infer<typeof SkillExecutionSchema>;
export function skillExecutionPrefix(conversationId: string, taskCycleId?: string) {
  return `skill-execution:${conversationId}:${taskCycleId ? `${taskCycleId}:` : ""}`;
}
