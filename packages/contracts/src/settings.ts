import { z } from "zod";

import { ProviderProfileSchema } from "./providers";
import { RunModeSchema } from "./runs";
import { CustomToolSchema } from "./tools";

const TimestampSchema = z.number().int().nonnegative();
const ShortcutSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:(?:ctrl|alt|shift|meta)\+)*(?:[a-z0-9]|f(?:[1-9]|1[0-2]))$/);
const AnnotationColorSchema = z.enum(["yellow", "green", "blue", "pink"]);
const ScreenPointSchema = z
  .object({
    x: z.number().finite().nonnegative(),
    y: z.number().finite().nonnegative(),
  })
  .strict();

export const PageLayoutSettingsSchema = z
  .object({
    launcher: ScreenPointSchema.optional(),
    panel: ScreenPointSchema.extend({
      width: z.number().finite().positive(),
      height: z.number().finite().positive(),
    })
      .strict()
      .optional(),
  })
  .strict();

export const CapabilitySettingsSchema = z
  .object({
    domToolsEnabled: z.boolean().default(true),
    showUsageStats: z.boolean().default(false),
  })
  .strict();

export const AgentBehaviorSettingsSchema = z
  .object({
    executionMode: RunModeSchema.default("guarded"),
    resumeInterruptedRuns: z.boolean().default(false),
    compactTimeoutSec: z.number().int().min(1).max(3_600).default(300),
    crossTabAutoRun: z.boolean().default(false),
    autoSteering: z.boolean().default(false),
    autoSteerOnComplete: z.boolean().default(false),
    autoSteeringModel: z.string().trim().max(200).default(""),
    autoSteeringMax: z.number().int().min(0).max(20).default(3),
    maxConversations: z.number().int().min(1).max(100_000).default(10_000),
    historyDisplayMode: z.enum(["context", "full"]).default("context"),
    settingsDensity: z.enum(["compact", "medium", "spacious"]).default("medium"),
    reasoningBankEnabled: z.boolean().default(false),
    desktopNotifications: z.boolean().default(true),
  })
  .strict();

export const ShortcutSettingsSchema = z
  .object({
    panel: ShortcutSchema.default("a"),
    translate: ShortcutSchema.default("alt+t"),
    highlight: ShortcutSchema.default("alt+y"),
    note: ShortcutSchema.default("alt+n"),
    screenshot: ShortcutSchema.default("alt+s"),
    screenshotMode: z.enum(["page", "screen"]).default("page"),
    hostSelectionBySite: z.record(z.string(), z.boolean()).default({}),
    highlightEngine: z.enum(["mark", "highlight"]).default("mark"),
    highlightColor: AnnotationColorSchema.default("yellow"),
    noteColor: AnnotationColorSchema.default("blue"),
  })
  .strict();

const JsonArrayTextSchema = z.string().superRefine((value, context) => {
  if (!value.trim()) return;
  try {
    CustomToolSchema.array().parse(JSON.parse(value));
  } catch {
    context.addIssue({
      code: "custom",
      message: "Custom tools must be an array of executable tool definitions",
    });
  }
});

export const ExtensionSettingsSchema = z
  .object({
    systemPrompt: z.string().default(""),
    systemPromptOverrides: z.record(z.string().min(1), z.string()).default({}),
    sitePrompts: z.record(z.string(), z.string()).default({}),
    globalToolsRaw: JsonArrayTextSchema.default(""),
    siteToolsRaw: z.record(z.string(), JsonArrayTextSchema).default({}),
    globalMemory: z.string().default(""),
    siteMemory: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export const ServiceSettingsSchema = z
  .object({
    search: z
      .object({ apiKey: z.string().max(2_000).default("") })
      .strict()
      .default({ apiKey: "" }),
    server: z
      .object({
        url: z.string().trim().max(2_000).default(""),
        authMode: z.enum(["token", "basic"]).default("token"),
        username: z.string().max(512).default(""),
        password: z.string().max(2_000).default(""),
        token: z.string().max(2_000).default(""),
        defaultStorageProvider: z.enum(["", "drive", "server"]).optional(),
      })
      .strict()
      .default({ url: "", authMode: "token", username: "", password: "", token: "" }),
    companion: z
      .object({
        hostName: z.string().min(1).default("com.web_assist.companion"),
      })
      .strict()
      .default({ hostName: "com.web_assist.companion" }),
    drive: z
      .object({
        clientId: z.string().default(""),
        autoBackup: z.boolean().default(false),
      })
      .strict()
      .default({ clientId: "", autoBackup: false }),
  })
  .strict();

export const PermissionDomainSchema = z
  .object({
    enabled: z.boolean().default(false),
    acknowledgedAt: TimestampSchema.optional(),
    connectionFingerprint: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict()
  .superRefine((settings, context) => {
    if (settings.enabled && settings.acknowledgedAt === undefined) {
      context.addIssue({
        code: "custom",
        path: ["acknowledgedAt"],
        message: "Enabled permissions require a recorded acknowledgement",
      });
    }
  });

export const RemoteControlPermissionSchema = PermissionDomainSchema.extend({
  clientName: z.string().trim().min(1).max(120).default("Web Assist Browser"),
}).strict();

export const PermissionSettingsSchema = z
  .object({
    remoteControl: RemoteControlPermissionSchema.default({
      enabled: false,
      clientName: "Web Assist Browser",
    }),
    browserControl: PermissionDomainSchema.default({ enabled: false }),
    pageSource: PermissionDomainSchema.default({ enabled: false }),
    enhancedControl: PermissionDomainSchema.default({ enabled: false }),
    pageExtensions: PermissionDomainSchema.default({ enabled: false }),
    companion: PermissionDomainSchema.default({ enabled: false }),
  })
  .strict();

export const ProviderSiteOverrideSchema = z
  .object({
    baseUrl: z.string().url().optional(),
    apiKey: z.string().max(2_000).optional(),
    model: z.string().min(1).max(200).optional(),
    translationModel: z.string().max(200).optional(),
    visionModel: z.string().max(200).optional(),
  })
  .strict();

export const ProviderSiteConfigurationSchema = z
  .object({
    siteKey: z.string().trim().min(1),
    override: ProviderSiteOverrideSchema.optional(),
  })
  .strict();

export const ProviderSettingsSchema = z
  .object({
    profiles: z.array(ProviderProfileSchema).max(20),
    activeProfileId: z.string().min(1).optional(),
    siteOverrides: z.record(z.string().min(1), ProviderSiteOverrideSchema).default({}),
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
    permissions: PermissionSettingsSchema.default({
      remoteControl: { enabled: false, clientName: "Web Assist Browser" },
      browserControl: { enabled: false },
      pageSource: { enabled: false },
      enhancedControl: { enabled: false },
      pageExtensions: { enabled: false },
      companion: { enabled: false },
    }),
    capabilities: CapabilitySettingsSchema.default({
      domToolsEnabled: true,
      showUsageStats: false,
    }),
    shortcuts: ShortcutSettingsSchema.default({
      panel: "a",
      translate: "alt+t",
      highlight: "alt+y",
      note: "alt+n",
      screenshot: "alt+s",
      screenshotMode: "page",
      hostSelectionBySite: {},
      highlightEngine: "mark",
      highlightColor: "yellow",
      noteColor: "blue",
    }),
    extensions: ExtensionSettingsSchema.default({
      systemPrompt: "",
      systemPromptOverrides: {},
      sitePrompts: {},
      globalToolsRaw: "",
      siteToolsRaw: {},
      globalMemory: "",
      siteMemory: {},
    }),
    services: ServiceSettingsSchema.default({
      search: { apiKey: "" },
      server: { url: "", authMode: "token", username: "", password: "", token: "" },
      companion: { hostName: "com.web_assist.companion" },
      drive: { clientId: "", autoBackup: false },
    }),
    pageLayout: PageLayoutSettingsSchema.default({}),
    agent: AgentBehaviorSettingsSchema.default({
      executionMode: "guarded",
      resumeInterruptedRuns: false,
      compactTimeoutSec: 300,
      crossTabAutoRun: false,
      autoSteering: false,
      autoSteerOnComplete: false,
      autoSteeringModel: "",
      autoSteeringMax: 3,
      maxConversations: 10_000,
      historyDisplayMode: "context",
      settingsDensity: "medium",
      reasoningBankEnabled: false,
      desktopNotifications: true,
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
export type AgentBehaviorSettings = z.infer<typeof AgentBehaviorSettingsSchema>;
export type PermissionDomain = z.infer<typeof PermissionDomainSchema>;
export type PermissionSettings = z.infer<typeof PermissionSettingsSchema>;
export type ExtensionSettings = z.infer<typeof ExtensionSettingsSchema>;
export type ProviderSiteOverride = z.infer<typeof ProviderSiteOverrideSchema>;
export type ProviderSiteConfiguration = z.infer<typeof ProviderSiteConfigurationSchema>;
export type ProviderSettings = z.infer<typeof ProviderSettingsSchema>;
export type PublicSettingsStatus = z.infer<typeof PublicSettingsStatusSchema>;
export type PageLayoutSettings = z.infer<typeof PageLayoutSettingsSchema>;
export type ServiceSettings = z.infer<typeof ServiceSettingsSchema>;
export type ServerSettings = z.infer<typeof ServiceSettingsSchema>["server"];
export type ShortcutSettings = z.infer<typeof ShortcutSettingsSchema>;
export type SettingsSnapshot = z.infer<typeof SettingsSnapshotSchema>;
