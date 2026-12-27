import { PRODUCT_NAME } from "@duoflow/brand";
import { z } from "zod";

import { ANNOTATION_V3_PICKABLE_COLORS } from "./annotation-v3";
import { LlmHeadersSchema, ProviderProfileSchema } from "./providers";
import { RunModeSchema } from "./runs";
import { CustomToolSchema } from "./tools";

const TimestampSchema = z.number().int().nonnegative();
const ShortcutSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:(?:ctrl|alt|shift|meta)\+)*(?:[a-z0-9]|f(?:[1-9]|1[0-2]))$/);
// Derived from the V3 palette rather than restated, so the picker and the store cannot drift.
const AnnotationColorSchema = z.enum(ANNOTATION_V3_PICKABLE_COLORS);
const ScreenPointSchema = z
  .object({
    x: z.number().finite().nonnegative(),
    y: z.number().finite().nonnegative(),
  })
  .strict();

export const SelectionToolbarOffsetSchema = z
  .object({
    anchor: z.enum(["top", "bottom"]),
    dx: z.number().finite().min(-4000).max(4000),
    dy: z.number().finite().min(-4000).max(4000),
  })
  .strict();
export type SelectionToolbarOffset = z.infer<typeof SelectionToolbarOffsetSchema>;

export const PageLayoutSettingsSchema = z
  .object({
    launcher: ScreenPointSchema.optional(),
    pageAgentPanelMode: z.enum(["mini", "window", "max"]).optional(),
    miniHud: z
      .object({
        left: z.number().finite().nonnegative(),
        bottom: z.number().finite().nonnegative(),
      })
      .strict()
      .nullable()
      .optional(),
    panel: ScreenPointSchema.extend({
      width: z.number().finite().positive(),
      height: z.number().finite().positive(),
    })
      .strict()
      .optional(),
    selectionToolbarOffset: SelectionToolbarOffsetSchema.nullable().optional(),
  })
  .strict();

export const VisionStreamModeSchema = z.enum(["off", "hybrid", "live"]);

export const DuplexVideoStreamModelSourceSchema = z.enum(["standalone", "profile"]);
export type DuplexVideoStreamModelSource = z.infer<typeof DuplexVideoStreamModelSourceSchema>;

export const DuplexVideoStreamModelSchema = z
  .object({
    enabled: z.boolean().optional(),
    source: DuplexVideoStreamModelSourceSchema.default("standalone"),
    profileId: z.string().trim().max(128).optional(),
    apiKey: z.string().max(512).default(""),
    baseUrl: z.string().trim().max(512).default(""),
    model: z.string().trim().min(1).max(128).default("gemini-live-1"),
  })
  .strict();
export type DuplexVideoStreamModelSettings = z.infer<typeof DuplexVideoStreamModelSchema>;

export const VisionStreamSettingsSchema = z
  .object({
    mode: VisionStreamModeSchema.default("off"),
    provider: z.string().trim().min(1).max(64).default("opendive"),
    instantActionEnabled: z.boolean().default(false),
    jpegQuality: z.number().int().min(30).max(95).default(65),
    maxFps: z.number().int().min(1).max(10).default(5),
    duplexModel: DuplexVideoStreamModelSchema.optional(),
  })
  .strict();

export const CapabilitySettingsSchema = z
  .object({
    domToolsEnabled: z.boolean().default(true),
    showUsageStats: z.boolean().default(false),
    agentOperationPointerEnabled: z.boolean().default(true),
    agentOperationPointerPace: z.enum(["normal", "demo"]).default("normal"),
    visionStream: VisionStreamSettingsSchema.optional(),
  })
  .strict();

export const DEFAULT_STARTER_TEMPLATES = [
  {
    label: "精炼总结当前页面",
    prompt: "帮我总结当前页面的内容，用精炼、有条理的语言提炼核心观点和关键结论。",
  },
  {
    label: "认知脚手架精学",
    prompt:
      "帮我真正学懂当前页面的内容。请你作为我的“认知脚手架”，不要一次性把所有内容全盘输出，而是将复杂内容拆解成便于理解的小步骤，一步一步循序渐进地引导我学习。每完成一步都用简短提问或互动确认我是否已经理解，等我确认掌握后再推进到下一步。整体按以下层次展开：\n1. 全局直觉：先用 1～2 句大白话说清它在解决什么问题、最核心的思路是什么，并给出接下来的学习路线图；\n2. 由浅入深：按从易到难的顺序分步拆解关键概念和推理链（每次只讲 1 个核心点），遇到专业术语用通俗类比或具体例子说明，讲完后确认我是否理解再继续；\n3. 系统框架：等关键概念都弄懂后，再将核心要点串成清晰的知识结构（指出各部分关系、适用边界或易混淆点）；\n4. 巩固检验：最后给出 2～3 个简短思考题或下一步追问方向，帮我确认是否真正掌握。\n现在请先从第 1 步开始。",
  },
  {
    label: "深度调研当前主题",
    prompt:
      "/research 结合当前页面主题进行深度调研，梳理背景、核心亮点、局限性与同类对比，并标注可靠来源。",
  },
  {
    label: "提取关键信息与要点",
    prompt: "帮我提取当前页面里的关键信息、数据或表格，整理成结构清晰、方便直接复用的清单或表格。",
  },
] as const;

export const StarterTemplateSchema = z
  .object({
    label: z.string().trim().min(1).max(24),
    prompt: z.string().trim().min(1).max(4_000),
  })
  .strict();
export const StarterTemplatesSchema = z.array(StarterTemplateSchema).max(12);
export type StarterTemplate = z.infer<typeof StarterTemplateSchema>;

export const UiLocalePreferenceSchema = z.enum(["system", "zh-CN", "en"]);
export type UiLocalePreference = z.infer<typeof UiLocalePreferenceSchema>;

export const UiThemePreferenceSchema = z.enum(["system", "light", "dark"]);
export type UiThemePreference = z.infer<typeof UiThemePreferenceSchema>;

export const NotificationSoundModeSchema = z.enum(["off", "background_only", "always"]);
export type NotificationSoundMode = z.infer<typeof NotificationSoundModeSchema>;

export const DEFAULT_EXCLUDED_SITE_PATTERNS = [
  "*.alipay.com",
  "*.paypal.com",
  "*.stripe.com",
  "*.cmbchina.com",
  "*.icbc.com.cn",
  "*.ccb.com",
  "*.bankofchina.com",
  "*.abchina.com",
  "*.chase.com",
  "*.bankofamerica.com",
] as const;

export function normalizeExcludedSitePattern(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  const withoutScheme = trimmed.replace(/^https?:\/\//u, "");
  const withoutPath = withoutScheme.replace(/\/.*$/u, "");
  return withoutPath.replace(/^\.+/u, "");
}

export function matchesExcludedSitePattern(
  urlOrHost: string,
  patterns: readonly string[],
): boolean {
  if (!urlOrHost || patterns.length === 0) return false;
  let host = "";
  try {
    host = new URL(urlOrHost).hostname.toLowerCase();
  } catch {
    host = urlOrHost
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//u, "")
      .replace(/\/.*$/u, "");
  }
  if (!host) return false;
  for (const raw of patterns) {
    const pattern = normalizeExcludedSitePattern(raw);
    if (!pattern) continue;
    if (pattern.startsWith("*.")) {
      const base = pattern.slice(2);
      if (base && (host === base || host.endsWith(`.${base}`))) return true;
    } else if (host === pattern) {
      return true;
    }
  }
  return false;
}

export function excludedPatternsToMatchPatterns(patterns: readonly string[]): string[] {
  const result = new Set<string>();
  for (const raw of patterns) {
    const pattern = normalizeExcludedSitePattern(raw);
    if (!pattern || /[^a-z0-9.*-]/u.test(pattern)) continue;
    if (pattern.startsWith("*.")) {
      const base = pattern.slice(2);
      if (!base || base.includes("*")) continue;
      result.add(`*://*.${base}/*`);
      result.add(`*://${base}/*`);
    } else if (!pattern.includes("*")) {
      result.add(`*://${pattern}/*`);
    }
  }
  return [...result];
}

export const AgentBehaviorSettingsSchema = z
  .object({
    uiLocale: UiLocalePreferenceSchema.default("system"),
    uiTheme: UiThemePreferenceSchema.default("system"),
    executionMode: RunModeSchema.default("guarded"),
    defaultConversationExecutionMode: z
      .enum(["inherit", "read_only", "guarded", "autonomous"])
      .default("inherit"),
    fullAccessEnabled: z.boolean().default(false),
    resumeInterruptedRuns: z.boolean().default(false),
    holdToExplainEnabled: z.boolean().default(true),
    compactTimeoutSec: z
      .number()
      .default(300)
      .transform((value) => Math.max(10, Math.min(3_600, Math.floor(value)))),
    conversationExportFormat: z.enum(["json", "markdown", "html"]).default("json"),
    conversationExportIncludeExecution: z.boolean().default(false),
    conversationExportIncludeAttachments: z.boolean().default(false),
    trajectoryEnabled: z.boolean().default(false),
    llmRequestRecordingEnabled: z.boolean().default(false),
    // Strictly opt-in: only upload redacted JSON trajectories to user's self-hosted DuoFlow Server when enabled.
    trajectoryServerUploadEnabled: z.boolean().default(false),
    trajectoryScope: z.enum(["site", "global"]).default("site"),
    trajectoryRetentionDays: z.number().int().min(1).max(365).default(7),
    trajectoryMaxMiB: z.number().int().min(8).max(128).default(128),
    crossTabAutoRun: z.boolean().default(false),
    autoSteering: z.boolean().default(false),
    autoSteerOnComplete: z.boolean().default(false),
    autoSteeringModel: z.string().trim().max(200).default(""),
    autoSteeringMax: z.number().int().min(0).max(20).default(3),
    autoSteerPrompt: z.string().trim().max(4_000).default(""),
    maxConversations: z.number().int().min(1).max(100_000).default(10_000),
    historyDisplayMode: z.enum(["context", "full"]).default("context"),
    runningSendMode: z.enum(["queue", "steer"]).default("queue"),
    uiMode: z.enum(["full", "mini"]).default("full"),
    miniAnswerExpanded: z.boolean().default(true),
    miniHudOpen: z.boolean().default(true),
    starterTemplates: StarterTemplatesSchema.default(() =>
      DEFAULT_STARTER_TEMPLATES.map((item) => ({ ...item })),
    ),
    settingsDensity: z.enum(["compact", "medium", "spacious"]).default("medium"),
    showAdvancedSettings: z.boolean().default(false),
    skipSettingsCloseConfirmation: z.boolean().default(true),
    // Enabled by default: unified cognitive memory recall, background Dream consolidation,
    // and dual-polarity procedural learning.
    reasoningBankEnabled: z.boolean().default(true),
    desktopNotifications: z.boolean().default(true),
    notificationSound: NotificationSoundModeSchema.default("background_only"),
    autoTabGroup: z.boolean().default(true),
    // Page surfaces only. The side panel stays available so the extension can be turned back on.
    extensionEnabled: z.boolean().default(true),
    fabEnabled: z.boolean().default(true),
    selectionToolbarEnabled: z.boolean().default(true),
    attachActivePageByDefault: z.boolean().default(true),
    // Opt-in: off by default so normal browsing never wraps host-page fetch/XHR;
    // enable when network_log needs fetch/XHR request & response bodies (excluded sites are always skipped).
    pageNetworkHookEnabled: z.boolean().default(false),
    // Domains excluded from page content-script / MAIN-world injection.
    excludedSitePatterns: z
      .array(z.string().trim().min(1).max(200))
      .max(200)
      .default(() => [...DEFAULT_EXCLUDED_SITE_PATTERNS]),
  })
  .strict();

export const ShortcutSettingsSchema = z
  .object({
    panel: ShortcutSchema.default("x"),
    maximizePanel: ShortcutSchema.default("alt+shift+m"),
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
    sitePrompts: z.record(z.string(), z.string()).default({}),
    globalToolsRaw: JsonArrayTextSchema.default(""),
    siteToolsRaw: z.record(z.string(), JsonArrayTextSchema).default({}),
    globalMemory: z.string().default(""),
    siteMemory: z.record(z.string(), z.string()).default({}),
    siteAgentOverrides: z
      .record(
        z.string().min(1),
        z
          .object({
            holdToExplainEnabled: z.boolean().optional(),
          })
          .strict(),
      )
      .default({}),
  })
  .strict();

export const ServiceSettingsSchema = z
  .object({
    search: z
      .object({
        provider: z
          .enum(["anysearch", "tavily", "brave", "deepseek", "searxng"])
          .default("anysearch"),
        apiKey: z.string().max(10_000).default(""),
        fallbackEnabled: z.boolean().optional(),
        fallbackProviders: z
          .array(z.enum(["anysearch", "tavily", "brave", "deepseek", "searxng"]))
          .max(5)
          .optional(),
        endpoints: z
          .partialRecord(
            z.enum(["anysearch", "tavily", "brave", "deepseek", "searxng"]),
            z.string().max(2000),
          )
          .optional(),
        apiKeys: z
          .object({
            anysearch: z.string().max(10_000).optional(),
            tavily: z.string().max(10_000).optional(),
            brave: z.string().max(10_000).optional(),
            deepseek: z.string().max(10_000).optional(),
            searxng: z.string().max(10_000).optional(),
          })
          .strict()
          .optional(),
        endpoint: z.string().max(2_000).default(""),
      })
      .strict()
      .default({ provider: "anysearch", apiKey: "", endpoint: "" }),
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
        hostName: z.string().min(1).default("com.duoflow.companion"),
      })
      .strict()
      .default({ hostName: "com.duoflow.companion" }),
    drive: z
      .object({
        clientId: z.string().default(""),
        autoBackup: z.boolean().default(false),
      })
      .strict()
      .default({ clientId: "", autoBackup: false }),
    archive: z
      .object({
        backupProvider: z.enum(["", "drive", "server"]).default(""),
        autoBackup: z.boolean().default(false),
      })
      .strict()
      .default({ backupProvider: "", autoBackup: false }),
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
  clientName: z.string().trim().min(1).max(120).default(`${PRODUCT_NAME} Browser`),
}).strict();

export const PermissionSettingsSchema = z
  .object({
    remoteControl: RemoteControlPermissionSchema.default({
      enabled: false,
      clientName: `${PRODUCT_NAME} Browser`,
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
    customHeaders: LlmHeadersSchema.optional(),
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
      remoteControl: { enabled: false, clientName: `${PRODUCT_NAME} Browser` },
      browserControl: { enabled: false },
      pageSource: { enabled: false },
      enhancedControl: { enabled: false },
      pageExtensions: { enabled: false },
      companion: { enabled: false },
    }),
    capabilities: CapabilitySettingsSchema.default({
      domToolsEnabled: true,
      showUsageStats: false,
      agentOperationPointerEnabled: true,
      agentOperationPointerPace: "normal",
    }),
    shortcuts: ShortcutSettingsSchema.default({
      panel: "x",
      maximizePanel: "alt+shift+m",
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
      sitePrompts: {},
      globalToolsRaw: "",
      siteToolsRaw: {},
      globalMemory: "",
      siteMemory: {},
      siteAgentOverrides: {},
    }),
    services: ServiceSettingsSchema.default({
      search: { provider: "anysearch", apiKey: "", endpoint: "" },
      server: { url: "", authMode: "token", username: "", password: "", token: "" },
      companion: { hostName: "com.duoflow.companion" },
      drive: { clientId: "", autoBackup: false },
      archive: { backupProvider: "", autoBackup: false },
    }),
    pageLayout: PageLayoutSettingsSchema.default({}),
    agent: AgentBehaviorSettingsSchema.default({
      uiLocale: "system",
      uiTheme: "system",
      executionMode: "guarded",
      defaultConversationExecutionMode: "inherit",
      fullAccessEnabled: false,
      resumeInterruptedRuns: false,
      holdToExplainEnabled: true,
      compactTimeoutSec: 300,
      conversationExportFormat: "json",
      conversationExportIncludeExecution: false,
      conversationExportIncludeAttachments: false,
      trajectoryEnabled: false,
      llmRequestRecordingEnabled: false,
      trajectoryServerUploadEnabled: false,
      trajectoryScope: "site",
      trajectoryRetentionDays: 7,
      trajectoryMaxMiB: 128,
      crossTabAutoRun: false,
      autoSteering: false,
      autoSteerOnComplete: false,
      autoSteeringModel: "",
      autoSteeringMax: 3,
      autoSteerPrompt: "",
      maxConversations: 10_000,
      historyDisplayMode: "context",
      runningSendMode: "queue",
      uiMode: "full",
      miniAnswerExpanded: true,
      miniHudOpen: true,
      starterTemplates: DEFAULT_STARTER_TEMPLATES.map((item) => ({ ...item })),
      settingsDensity: "medium",
      showAdvancedSettings: false,
      skipSettingsCloseConfirmation: true,
      reasoningBankEnabled: true,
      desktopNotifications: true,
      notificationSound: "background_only",
      autoTabGroup: true,
      extensionEnabled: true,
      fabEnabled: true,
      selectionToolbarEnabled: true,
      attachActivePageByDefault: true,
      pageNetworkHookEnabled: false,
      excludedSitePatterns: [...DEFAULT_EXCLUDED_SITE_PATTERNS],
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
    serverOrigin: z.string().optional(),
  })
  .strict();

export type VisionStreamMode = z.infer<typeof VisionStreamModeSchema>;
export type VisionStreamSettings = z.infer<typeof VisionStreamSettingsSchema>;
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
