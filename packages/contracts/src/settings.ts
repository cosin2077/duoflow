import { z } from "zod";

import { ProviderProfileSchema } from "./providers";

const TimestampSchema = z.number().int().nonnegative();
const ShortcutSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:(?:ctrl|alt|shift|meta)\+)*(?:[a-z0-9]|f(?:[1-9]|1[0-2]))$/);
const AnnotationColorSchema = z.enum(["yellow", "green", "blue", "pink"]);

export const CapabilitySettingsSchema = z
  .object({
    domToolsEnabled: z.boolean().default(true),
    runJsEnabled: z.boolean().default(false),
    showUsageStats: z.boolean().default(true),
  })
  .strict();

export const ShortcutSettingsSchema = z
  .object({
    panel: ShortcutSchema.default("x"),
    translate: ShortcutSchema.default("alt+a"),
    highlight: ShortcutSchema.default("alt+y"),
    note: ShortcutSchema.default("ctrl+n"),
    hostSelectionBySite: z.record(z.string(), z.boolean()).default({}),
    highlightEngine: z.enum(["mark", "highlight"]).default("mark"),
    highlightColor: AnnotationColorSchema.default("pink"),
    noteColor: AnnotationColorSchema.default("blue"),
  })
  .strict();

const JsonArrayTextSchema = z.string().superRefine((value, context) => {
  if (!value.trim()) return;
  try {
    if (!Array.isArray(JSON.parse(value))) throw new Error("not an array");
  } catch {
    context.addIssue({ code: "custom", message: "Custom tools must be a JSON array" });
  }
});

export const ExtensionSettingsSchema = z
  .object({
    systemPrompt: z.string().default(""),
    sitePrompts: z.record(z.string(), z.string()).default({}),
    globalToolsRaw: JsonArrayTextSchema.default(""),
    siteToolsRaw: z.record(z.string(), JsonArrayTextSchema).default({}),
    globalMemory: z.string().default(""),
    siteMemory: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export const ServiceSettingsSchema = z
  .object({
    companion: z
      .object({
        enabled: z.boolean().default(false),
        hostName: z.string().min(1).default("com.web_assist.companion"),
      })
      .strict()
      .default({ enabled: false, hostName: "com.web_assist.companion" }),
    drive: z
      .object({
        clientId: z.string().default(""),
        autoBackup: z.boolean().default(false),
      })
      .strict()
      .default({ clientId: "", autoBackup: false }),
  })
  .strict();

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
    capabilities: CapabilitySettingsSchema.default({
      domToolsEnabled: true,
      runJsEnabled: false,
      showUsageStats: true,
    }),
    shortcuts: ShortcutSettingsSchema.default({
      panel: "x",
      translate: "alt+a",
      highlight: "alt+y",
      note: "ctrl+n",
      hostSelectionBySite: {},
      highlightEngine: "mark",
      highlightColor: "pink",
      noteColor: "blue",
    }),
    extensions: ExtensionSettingsSchema.default({
      systemPrompt: "",
      sitePrompts: {},
      globalToolsRaw: "",
      siteToolsRaw: {},
      globalMemory: "",
      siteMemory: {},
    }),
    services: ServiceSettingsSchema.default({
      companion: { enabled: false, hostName: "com.web_assist.companion" },
      drive: { clientId: "", autoBackup: false },
    }),
  })
  .strict();

export const PublicSettingsStatusSchema = z
  .object({
    providerConfigured: z.boolean(),
    providerName: z.string().optional(),
    enhancedControlEnabled: z.boolean(),
    companionEnabled: z.boolean(),
    driveConfigured: z.boolean(),
  })
  .strict();

export type CapabilitySettings = z.infer<typeof CapabilitySettingsSchema>;
export type EnhancedControlSettings = z.infer<typeof EnhancedControlSettingsSchema>;
export type ExtensionSettings = z.infer<typeof ExtensionSettingsSchema>;
export type ProviderSettings = z.infer<typeof ProviderSettingsSchema>;
export type PublicSettingsStatus = z.infer<typeof PublicSettingsStatusSchema>;
export type ServiceSettings = z.infer<typeof ServiceSettingsSchema>;
export type ShortcutSettings = z.infer<typeof ShortcutSettingsSchema>;
export type SettingsSnapshot = z.infer<typeof SettingsSnapshotSchema>;
