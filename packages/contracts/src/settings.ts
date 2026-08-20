import { z } from "zod";

import { ProviderProfileSchema } from "./providers";

const TimestampSchema = z.number().int().nonnegative();

export const EnhancedControlSettingsSchema = z
  .object({
    enabled: z.boolean(),
    acknowledgedAt: TimestampSchema.optional(),
  })
  .strict()
  .superRefine((settings, context) => {
    if (settings.enabled && settings.acknowledgedAt === undefined) {
      context.addIssue({
        code: "custom",
        path: ["acknowledgedAt"],
        message: "Enhanced Page Control requires a recorded acknowledgement",
      });
    }
  });

export const ProviderSettingsSchema = z
  .object({
    profiles: z.array(ProviderProfileSchema).max(20),
    activeProfileId: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((settings, context) => {
    const ids = new Set(settings.profiles.map((profile) => profile.id));
    if (ids.size !== settings.profiles.length) {
      context.addIssue({
        code: "custom",
        path: ["profiles"],
        message: "Provider profile identifiers must be unique",
      });
    }
    if (settings.activeProfileId !== undefined && !ids.has(settings.activeProfileId)) {
      context.addIssue({
        code: "custom",
        path: ["activeProfileId"],
        message: "Active provider profile does not exist",
      });
    }
  });

export const SettingsSnapshotSchema = z
  .object({
    providers: ProviderSettingsSchema,
    enhancedControl: EnhancedControlSettingsSchema,
  })
  .strict();

export type EnhancedControlSettings = z.infer<typeof EnhancedControlSettingsSchema>;
export type ProviderSettings = z.infer<typeof ProviderSettingsSchema>;
export type SettingsSnapshot = z.infer<typeof SettingsSnapshotSchema>;
