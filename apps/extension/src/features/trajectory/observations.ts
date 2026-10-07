import { z } from "zod";
export const CaptureOwnerSchema = z
  .object({
    runId: z.string().min(1).max(160),
    callId: z.string().max(160).optional(),
    logicalRequestId: z.string().max(160).optional(),
    foreground: z.boolean().default(false),
  })
  .strict();
export type CaptureOwner = z.infer<typeof CaptureOwnerSchema>;
export const CaptureConfigSchema = z
  .object({
    documentId: z.string().min(1).max(160),
    generation: z.number().int().nonnegative(),
    owners: z.array(CaptureOwnerSchema).max(32),
  })
  .strict();
export type CaptureConfig = z.infer<typeof CaptureConfigSchema>;
export const BrowserObservationSchema = z
  .object({
    owner: CaptureOwnerSchema,
    category: z.enum(["dom", "mouse", "network"]),
    observedAt: z.number().finite().nonnegative(),
    source: z.enum(["page", "agent"]),
    data: z.record(z.string(), z.unknown()),
  })
  .strict();
export type BrowserObservation = z.infer<typeof BrowserObservationSchema>;
export const ObservationPacketSchema = z
  .object({
    documentId: z.string().min(1).max(160),
    batchId: z.string().min(1).max(160),
    rows: z.array(BrowserObservationSchema).max(100),
  })
  .strict();
