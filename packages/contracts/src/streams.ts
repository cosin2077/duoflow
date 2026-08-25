import { z } from "zod";

import { AgentRunSchema, RunEventTypeSchema } from "./runs";

export const RunSnapshotEnvelopeSchema = z
  .object({
    version: z.literal(1),
    type: z.literal("run.snapshot"),
    run: AgentRunSchema,
    eventType: RunEventTypeSchema.optional(),
  })
  .strict();

export type RunSnapshotEnvelope = z.infer<typeof RunSnapshotEnvelopeSchema>;
