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

export const DEFAULT_CONTEXT_WINDOW = 1_000_000;
export const UNKNOWN_MODEL_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

export function contextWindowModelKey(profile: Pick<ProviderProfile, "baseUrl" | "model">): string {
  return `${profile.baseUrl.replace(/\/+$/u, "")}\n${profile.model.trim()}`;
}

export function resolveProviderContextWindow(profile: ProviderProfile): number {
  const modelKey = contextWindowModelKey(profile);
  const modelWindows = profile.contextWindowByModel ?? {};
  const mapped = modelWindows[modelKey];
  if (mapped !== undefined) return mapped;
  if (Object.keys(modelWindows).length > 0) return UNKNOWN_MODEL_CONTEXT_WINDOW;
  if (profile.contextWindowModelKey && profile.contextWindowModelKey !== modelKey) {
    return UNKNOWN_MODEL_CONTEXT_WINDOW;
  }
  return profile.contextWindow > 0 ? profile.contextWindow : DEFAULT_CONTEXT_WINDOW;
}

export function resolveProviderMaxOutputTokens(contextWindow: number, requested?: number): number {
  const configured =
    Number.isFinite(requested) && (requested ?? 0) > 0
      ? Math.floor(requested as number)
      : DEFAULT_MAX_OUTPUT_TOKENS;
  return Math.max(
    1,
    Math.min(configured, DEFAULT_MAX_OUTPUT_TOKENS, Math.floor(contextWindow * 0.2)),
  );
}

export const ProviderProfileSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
    kind: ProviderKindSchema,
    baseUrl: z.string().url(),
    model: z.string().min(1),
    translationModel: z.string().default(""),
    visionModel: z.string().default(""),
    contextWindow: z.number().int().min(0).max(10_000_000).default(DEFAULT_CONTEXT_WINDOW),
    contextWindowByModel: z
      .record(z.string().trim().min(1).max(2_000), z.number().int().min(16_384).max(10_000_000))
      .optional(),
    contextWindowModelKey: z.string().trim().max(2_000).optional(),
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
