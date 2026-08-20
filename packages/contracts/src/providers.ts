import { z } from "zod";

export const ProviderKindSchema = z.enum(["openai-compatible", "anthropic", "gemini"]);

export const ProviderProfileSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
    kind: ProviderKindSchema,
    baseUrl: z.string().url(),
    model: z.string().min(1),
    apiKey: z.string().min(1).optional(),
    customHeaders: z.record(z.string(), z.string()).optional(),
  })
  .strict();

export type ProviderKind = z.infer<typeof ProviderKindSchema>;
export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;
