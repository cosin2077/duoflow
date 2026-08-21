import { z } from "zod";

export const ProviderConnectionResultSchema = z
  .object({ latencyMs: z.number().int().nonnegative() })
  .strict();

export const SettingsContextSchema = z.object({ siteKey: z.string().min(1).optional() }).strict();

export type ProviderConnectionResult = z.infer<typeof ProviderConnectionResultSchema>;
export type SettingsContext = z.infer<typeof SettingsContextSchema>;
