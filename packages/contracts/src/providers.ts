import { z } from "zod";

export const ProviderKindSchema = z.enum(["openai-compatible", "anthropic", "gemini"]);
export const ModelVisionSupportSchema = z.enum(["unknown", "supported", "unsupported"]);
export const ModelCapabilityKeySchema = z.string().min(3).max(4_096);
export const ModelCapabilityRecordSchema = z
  .object({
    key: ModelCapabilityKeySchema,
    vision: ModelVisionSupportSchema,
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

export const ProviderProfileSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
    kind: ProviderKindSchema,
    baseUrl: z.string().url(),
    model: z.string().min(1),
    translationModel: z.string().default(""),
    visionModel: z.string().default(""),
    contextWindow: z.number().int().min(0).max(10_000_000).default(1_000_000),
    maxTurns: z.number().int().min(1).max(10_000).default(2_000),
    apiKey: z.string().min(1).optional(),
    customHeaders: z.record(z.string(), z.string()).optional(),
  })
  .strict();

export type ProviderKind = z.infer<typeof ProviderKindSchema>;
export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;
export type ModelCapabilityKey = z.infer<typeof ModelCapabilityKeySchema>;
export type ModelCapabilityRecord = z.infer<typeof ModelCapabilityRecordSchema>;
export type ModelVisionSupport = z.infer<typeof ModelVisionSupportSchema>;
