import { z } from "zod";

const AttachedTargetEventSchema = z
  .object({
    sessionId: z.string().min(1),
    targetInfo: z
      .object({
        targetId: z.string().min(1),
        type: z.string(),
        url: z.string(),
      })
      .passthrough(),
  })
  .passthrough();

export interface AttachedTarget {
  targetId: string;
  sessionId: string;
  type: string;
  url: string;
}

export function parseAttachedTarget(input: unknown): AttachedTarget | undefined {
  const parsed = AttachedTargetEventSchema.safeParse(input);
  if (!parsed.success) return undefined;
  return {
    targetId: parsed.data.targetInfo.targetId,
    sessionId: parsed.data.sessionId,
    type: parsed.data.targetInfo.type,
    url: parsed.data.targetInfo.url,
  };
}
