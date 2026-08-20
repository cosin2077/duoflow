import { z } from "zod";

import { AgentRunSchema } from "./runs";

export const RunSnapshotEnvelopeSchema = z
  .object({
    version: z.literal(1),
    type: z.literal("run.snapshot"),
    run: AgentRunSchema,
  })
  .strict();

export type RunSnapshotEnvelope = z.infer<typeof RunSnapshotEnvelopeSchema>;
