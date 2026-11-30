import {
  createId,
  MemoryEntrySchema,
  MemoryIdSchema,
  ProviderProfileSchema,
  ProviderSettingsSchema,
  ProviderSiteOverrideSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import {
  preserveLocalProviderSecrets,
  withoutProviderSecrets,
} from "../../platform/storage/provider-secrets";

const PanelDimensionSchema = z.number().finite().positive();
const PanelOffsetSchema = z.number().finite().nonnegative();

/** 装饰性字段：面板位置或尺寸不合法就整体跳过，而不是让整包恢复被判为无效。 */
function panelLayout(panelPos: unknown, panelSize: unknown): { panel: PanelLayout } | undefined {
  if (!panelPos || typeof panelPos !== "object" || Array.isArray(panelPos)) return undefined;
  if (!panelSize || typeof panelSize !== "object" || Array.isArray(panelSize)) return undefined;
  const position = panelPos as { x?: unknown; y?: unknown };
  const size = panelSize as { w?: unknown; h?: unknown };
  const x = PanelOffsetSchema.safeParse(position.x);
  const y = PanelOffsetSchema.safeParse(position.y);
  const width = PanelDimensionSchema.safeParse(size.w);
  const height = PanelDimensionSchema.safeParse(size.h);
  if (!x.success || !y.success || !width.success || !height.success) return undefined;
  return { panel: { x: x.data, y: y.data, width: width.data, height: height.data } };
}

type PanelLayout = NonNullable<SettingsSnapshot["pageLayout"]["panel"]>;

/**
 * 归档里的站点键可能是 host、host:port 或完整 URL，而运行时的查询键不统一：
 * Memory 用 hostname，Prompt/Tools/站点 Provider 覆盖用 host。入口统一解析一次，
 * 保证同一 payload 内各表落到运行时真正会命中的键上。
 */
function siteKeys(site: string): { hostname: string; host: string } {
  try {
    const url = new URL(site.includes("://") ? site : `https://${site}`);
    return { hostname: url.hostname, host: url.host };
  } catch {
    return { hostname: site, host: site };
  }
}

interface ServerSiteSettings {
  apiBase?: string;
  model?: string;
  xlateModel?: string;
  visionModel?: string;
  customSystemPrompt?: string;
  holdToExplainEnabled?: boolean | undefined;
  llmRequestMode?: "auto" | "fetch" | "gm" | undefined;
}

interface ServerSiteData {
  tools: string;
  memory?: string;
  memoryRecordsRaw?: string;
  customPrompt: string;
  settings?: ServerSiteSettings;
}

export interface ServerConfigPayload {
  app: "duoflow";
  version: 3;
  ts: number;
  chatSettings: Record<string, unknown>;
  siteData: Record<string, ServerSiteData>;
}

function activeProfile(settings: SettingsSnapshot) {
  return (
    settings.providers.profiles.find(
      (profile) => profile.id === settings.providers.activeProfileId,
    ) ?? settings.providers.profiles[0]
  );
}

function upstreamProviderSettings(
  chat: Record<string, unknown>,
  current: SettingsSnapshot["providers"],
): SettingsSnapshot["providers"] | undefined {
  const keys = [
    "apiBase",
    "model",
    "xlateModel",
    "visionModel",
    "contextWindow",
    "contextWindowByModel",
    "contextWindowModelKey",
    "maxOutputTokens",
    "maxTurns",
  ];
  if (!keys.some((key) => Object.hasOwn(chat, key))) return undefined;
  const selected =
    current.profiles.find(({ id }) => id === current.activeProfileId) ?? current.profiles[0];
  const baseUrl = selected?.baseUrl;
  const model = typeof chat.model === "string" && chat.model ? chat.model : selected?.model;
  if (!baseUrl || !model) return undefined;
  const profile = ProviderProfileSchema.parse({
    ...(selected ?? {
      id: "server-restored",
      name: "Server restored",
      kind: "openai-compatible",
    }),
    baseUrl,
    model,
    ...(typeof chat.xlateModel === "string" ? { translationModel: chat.xlateModel } : {}),
    ...(typeof chat.visionModel === "string" ? { visionModel: chat.visionModel } : {}),
    ...(typeof chat.contextWindow === "number" ? { contextWindow: chat.contextWindow } : {}),
    ...(chat.contextWindowByModel &&
    typeof chat.contextWindowByModel === "object" &&
    !Array.isArray(chat.contextWindowByModel)
      ? { contextWindowByModel: chat.contextWindowByModel }
      : {}),
    ...(typeof chat.contextWindowModelKey === "string"
      ? { contextWindowModelKey: chat.contextWindowModelKey }
      : {}),
    ...(typeof chat.maxOutputTokens === "number" ? { maxOutputTokens: chat.maxOutputTokens } : {}),
    ...(typeof chat.maxTurns === "number" ? { maxTurns: chat.maxTurns } : {}),
  });
  return ProviderSettingsSchema.parse({
    profiles: selected
      ? current.profiles.map((candidate) => (candidate.id === selected.id ? profile : candidate))
      : [profile],
    activeProfileId: current.activeProfileId ?? profile.id,
    siteOverrides: current.siteOverrides,
  });
}

export function buildServerConfigPayload(settings: SettingsSnapshot): ServerConfigPayload {
  const profile = activeProfile(settings);
  const siteKeys = new Set([
    ...Object.keys(settings.extensions.sitePrompts),
    ...Object.keys(settings.extensions.siteToolsRaw),
    ...Object.keys(settings.extensions.siteMemory),
    ...Object.keys(settings.extensions.siteMemoryRecords),
    ...Object.keys(settings.extensions.systemPromptOverrides),
    ...Object.keys(settings.providers.siteOverrides),
    ...Object.keys(settings.extensions.siteAgentOverrides),
  ]);
  const siteData = Object.fromEntries(
    [...siteKeys].map((site) => {
      const override = settings.providers.siteOverrides[site];
      const systemPromptOverride = settings.extensions.systemPromptOverrides[site];
      const siteSettings: ServerSiteSettings = {
        ...(override?.baseUrl !== undefined ? { apiBase: override.baseUrl } : {}),
        ...(override?.model !== undefined ? { model: override.model } : {}),
        ...(override?.translationModel !== undefined
          ? { xlateModel: override.translationModel }
          : {}),
        ...(override?.visionModel !== undefined ? { visionModel: override.visionModel } : {}),
        ...(systemPromptOverride === undefined ? {} : { customSystemPrompt: systemPromptOverride }),
        ...(settings.extensions.siteAgentOverrides[site] === undefined
          ? {}
          : settings.extensions.siteAgentOverrides[site]),
      };
      return [
        site,
        {
          tools: settings.extensions.siteToolsRaw[site] ?? "",
          ...(Object.hasOwn(settings.extensions.siteMemory, site) ||
          Object.hasOwn(settings.extensions.siteMemoryRecords, site)
            ? {
                memory: settings.extensions.siteMemory[site] ?? "",
                memoryRecordsRaw: JSON.stringify(settings.extensions.siteMemoryRecords[site] ?? []),
              }
            : {}),
          customPrompt: settings.extensions.sitePrompts[site] ?? "",
          ...(Object.keys(siteSettings).length === 0 ? {} : { settings: siteSettings }),
        },
      ];
    }),
  );
  return {
    app: "duoflow",
    version: 3,
    ts: Date.now(),
    chatSettings: {
      apiBase: profile?.baseUrl ?? "",
      model: profile?.model ?? "",
      xlateModel: profile?.translationModel ?? "",
      visionModel: profile?.visionModel ?? "",
      contextWindow: profile?.contextWindow ?? 1_000_000,
      ...(profile?.contextWindowByModel === undefined
        ? {}
        : { contextWindowByModel: profile.contextWindowByModel }),
      ...(profile?.contextWindowModelKey === undefined
        ? {}
        : { contextWindowModelKey: profile.contextWindowModelKey }),
      maxOutputTokens: profile?.maxOutputTokens ?? 131_072,
      maxTurns: profile?.maxTurns ?? 2_000,
      memoryRaw: settings.extensions.globalMemory,
      memoryRecordsRaw: JSON.stringify(settings.extensions.globalMemoryRecords),
      showAdvancedSettings: settings.agent.showAdvancedSettings,
      skipSettingsCloseConfirmation: settings.agent.skipSettingsCloseConfirmation,
      showUsageStats: settings.capabilities.showUsageStats,
      maxConversations: settings.agent.maxConversations,
      historyDisplayMode: settings.agent.historyDisplayMode,
      holdToExplainEnabled: settings.agent.holdToExplainEnabled,
      llmRequestMode: settings.agent.llmRequestMode,
      shortcutKey: settings.shortcuts.panel,
      domToolsEnabled: settings.capabilities.domToolsEnabled,
      executionMode: settings.agent.executionMode,
      fullAccessEnabled: settings.agent.fullAccessEnabled,
      globalToolsRaw: settings.extensions.globalToolsRaw,
      customSystemPrompt: settings.extensions.systemPrompt,
      fabPos: settings.pageLayout.launcher ?? null,
      panelPos: settings.pageLayout.panel
        ? { x: settings.pageLayout.panel.x, y: settings.pageLayout.panel.y }
        : null,
      panelSize: settings.pageLayout.panel
        ? { w: settings.pageLayout.panel.width, h: settings.pageLayout.panel.height }
        : null,
      hlColor: settings.shortcuts.highlightColor,
      noteColor: settings.shortcuts.noteColor,
      hlEngine: settings.shortcuts.highlightEngine,
      selTranslateKey: settings.shortcuts.translate,
      selHighlightKey: settings.shortcuts.highlight,
      selNoteKey: settings.shortcuts.note,
      driveAutoBackup: settings.services.drive.autoBackup,
      defaultStorageProvider: settings.services.server.defaultStorageProvider,
      archiveBackupProvider: settings.services.archive.backupProvider,
      archiveAutoBackup: settings.services.archive.autoBackup,
      autoSteering: settings.agent.autoSteering,
      autoSteerOnComplete: settings.agent.autoSteerOnComplete,
      autoSteerModel: settings.agent.autoSteeringModel,
      autoSteerMax: settings.agent.autoSteeringMax,
      autoSteerPrompt: settings.agent.autoSteerPrompt,
      settingsDensity: settings.agent.settingsDensity,
      compactTimeoutSec: settings.agent.compactTimeoutSec,
      crossTabAutoRun: settings.agent.crossTabAutoRun,
      reasoningBankEnabled: settings.agent.reasoningBankEnabled,
      llmRequestRecordingEnabled: settings.agent.llmRequestRecordingEnabled,
      trajectoryEnabled: settings.agent.trajectoryEnabled,
      trajectoryMaxMiB: settings.agent.trajectoryMaxMiB,
      trajectoryRetentionDays: settings.agent.trajectoryRetentionDays,
      trajectoryScope: settings.agent.trajectoryScope,
      conversationExportFormat: settings.agent.conversationExportFormat,
      conversationExportIncludeExecution: settings.agent.conversationExportIncludeExecution,
      conversationExportIncludeAttachments: settings.agent.conversationExportIncludeAttachments,
      agentOperationPointerEnabled: settings.capabilities.agentOperationPointerEnabled,
      agentOperationPointerPace: settings.capabilities.agentOperationPointerPace,
      resumePending: settings.agent.resumeInterruptedRuns,
      shotKey: settings.shortcuts.screenshot,
      shotMode: settings.shortcuts.screenshotMode,
      providerProfiles: withoutProviderSecrets(settings.providers),
    },
    siteData,
  };
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function memoryRecordsFromConfig(raw: unknown, scope: "global" | "site", site?: string) {
  if (typeof raw !== "string") throw new Error("Memory索引必须为JSON文本");
  const rows: unknown = JSON.parse(raw);
  if (!Array.isArray(rows)) throw new Error("Memory索引必须为数组");
  return rows.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row))
      throw new Error("Memory索引记录无效");
    const value = row as Record<string, unknown>;
    // Userscript ids are opaque; retain valid extension ids and mint a local id
    // when importing an upstream record. Never interpret them as an IDB target.
    const id = MemoryIdSchema.safeParse(value.id);
    if (id.success) {
      const normalized = { ...value };
      for (const key of ["verifiedAt", "sourceConversationId", "sourceRefs"])
        if (normalized[key] === null) delete normalized[key];
      const native = MemoryEntrySchema.strip().safeParse(normalized);
      if (native.success)
        return MemoryEntrySchema.parse({
          ...native.data,
          scope,
          ...(scope === "site" ? { site } : {}),
        });
    }
    return MemoryEntrySchema.parse({
      id: id.success ? id.data : createId("memory"),
      scope,
      ...(scope === "site" ? { site } : {}),
      title: typeof value.title === "string" ? value.title.slice(0, 100) : "",
      content: value.content,
      active: value.active !== false,
      revision: typeof value.revision === "number" ? value.revision : 1,
      provenance: typeof value.provenance === "string" ? value.provenance : "upstream-memory-index",
      createdAt: typeof value.createdAt === "number" ? value.createdAt : 0,
      updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
      ...(typeof value.verifiedAt === "number" ? { verifiedAt: value.verifiedAt } : {}),
      ...(Array.isArray(value.sourceRefs) ? { sourceRefs: value.sourceRefs } : {}),
    });
  });
}

/** 外部 payload 可借此授予全站/单站脚本执行或放开审批，导入时一律丢弃。 */
export type HighRiskServerConfigKey =
  | "globalToolsRaw"
  | "executionMode"
  | "fullAccessEnabled"
  | "apiBase"
  | "providerProfiles"
  | `siteApiBase:${string}`
  | `siteToolsRaw:${string}`;

export interface ServerConfigApplyResult {
  settings: SettingsSnapshot;
  /** 归档中与本地不同、因此被丢弃的高危字段；非空时调用方必须让用户知情。 */
  skipped: HighRiskServerConfigKey[];
}

function isRunMode(value: unknown): value is "guarded" | "read_only" | "autonomous" {
  return value === "guarded" || value === "read_only" || value === "autonomous";
}

function skippedHighRiskKeys(
  chat: Record<string, unknown>,
  current: SettingsSnapshot,
): HighRiskServerConfigKey[] {
  const skipped: HighRiskServerConfigKey[] = [];
  if (
    typeof chat.globalToolsRaw === "string" &&
    chat.globalToolsRaw !== current.extensions.globalToolsRaw
  )
    skipped.push("globalToolsRaw");
  if (isRunMode(chat.executionMode) && chat.executionMode !== current.agent.executionMode)
    skipped.push("executionMode");
  if (
    typeof chat.fullAccessEnabled === "boolean" &&
    chat.fullAccessEnabled !== current.agent.fullAccessEnabled
  )
    skipped.push("fullAccessEnabled");
  return skipped;
}

/** 只应用非高危字段；高危字段永远不写入本地设置。 */
export function applyServerConfigPayloadReport(
  current: SettingsSnapshot,
  raw: unknown,
): ServerConfigApplyResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Server 配置备份格式无效");
  const payload = raw as { chatSettings?: unknown; siteData?: unknown; app?: unknown };
  if (payload.app !== undefined && payload.app !== "duoflow")
    throw new Error("Server 配置来源无效");
  if (
    !payload.chatSettings ||
    typeof payload.chatSettings !== "object" ||
    Array.isArray(payload.chatSettings)
  ) {
    throw new Error("Server 配置备份缺少 chatSettings");
  }
  const chat = payload.chatSettings as Record<string, unknown>;
  const skipped = skippedHighRiskKeys(chat, current);
  if (
    typeof chat.apiBase === "string" &&
    chat.apiBase &&
    chat.apiBase !== activeProfile(current)?.baseUrl
  )
    skipped.push("apiBase");
  const importedProviders =
    chat.providerProfiles === undefined
      ? upstreamProviderSettings(chat, current.providers)
      : preserveLocalProviderSecrets(
          ProviderSettingsSchema.parse(chat.providerProfiles),
          current.providers,
        );
  // 归档只恢复已有连接的元数据；连接地址和激活连接属于本机信任配置。
  // 同时保留站点地址，防止站点密钥或继承的 profile 密钥被送到归档指定的主机。
  if (
    importedProviders &&
    chat.providerProfiles !== undefined &&
    (importedProviders.profiles.some(
      (profile) =>
        profile.baseUrl !== current.providers.profiles.find(({ id }) => id === profile.id)?.baseUrl,
    ) ||
      importedProviders.activeProfileId !== current.providers.activeProfileId ||
      Object.entries(importedProviders.siteOverrides).some(
        ([site, override]) => override.baseUrl !== current.providers.siteOverrides[site]?.baseUrl,
      ))
  )
    skipped.push("providerProfiles");
  const providerSettings =
    importedProviders === undefined
      ? undefined
      : {
          ...current.providers,
          profiles: current.providers.profiles.map((local) => ({
            ...(importedProviders.profiles.find(({ id }) => id === local.id) ?? local),
            baseUrl: local.baseUrl,
            ...(local.apiKey === undefined ? {} : { apiKey: local.apiKey }),
            ...(local.customHeaders === undefined ? {} : { customHeaders: local.customHeaders }),
          })),
          siteOverrides: Object.fromEntries(
            [
              ...new Set([
                ...Object.keys(current.providers.siteOverrides),
                ...Object.keys(importedProviders.siteOverrides),
              ]),
            ].map((site) => {
              const { baseUrl: _, ...metadata } = importedProviders.siteOverrides[site] ?? {};
              return [site, { ...current.providers.siteOverrides[site], ...metadata }];
            }),
          ),
        };
  const next = SettingsSnapshotSchema.parse({
    ...current,
    ...(providerSettings === undefined ? {} : { providers: providerSettings }),
    capabilities: {
      ...current.capabilities,
      ...(typeof chat.domToolsEnabled === "boolean"
        ? { domToolsEnabled: chat.domToolsEnabled }
        : {}),
      ...(typeof chat.showUsageStats === "boolean" ? { showUsageStats: chat.showUsageStats } : {}),
      ...(typeof chat.agentOperationPointerEnabled === "boolean"
        ? { agentOperationPointerEnabled: chat.agentOperationPointerEnabled }
        : {}),
      ...(chat.agentOperationPointerPace === "normal" || chat.agentOperationPointerPace === "demo"
        ? { agentOperationPointerPace: chat.agentOperationPointerPace }
        : {}),
    },
    shortcuts: {
      ...current.shortcuts,
      ...(typeof chat.shortcutKey === "string" ? { panel: chat.shortcutKey } : {}),
      ...(typeof chat.selTranslateKey === "string" ? { translate: chat.selTranslateKey } : {}),
      ...(typeof chat.selHighlightKey === "string" ? { highlight: chat.selHighlightKey } : {}),
      ...(typeof chat.selNoteKey === "string" ? { note: chat.selNoteKey } : {}),
      ...(typeof chat.shotKey === "string" ? { screenshot: chat.shotKey } : {}),
      ...(chat.shotMode === "page" || chat.shotMode === "screen"
        ? { screenshotMode: chat.shotMode }
        : {}),
      ...(typeof chat.hlEngine === "string" ? { highlightEngine: chat.hlEngine } : {}),
      ...(typeof chat.hlColor === "string" ? { highlightColor: chat.hlColor } : {}),
      ...(typeof chat.noteColor === "string" ? { noteColor: chat.noteColor } : {}),
    },
    extensions: {
      ...current.extensions,
      ...(typeof chat.customSystemPrompt === "string"
        ? { systemPrompt: chat.customSystemPrompt }
        : {}),
      ...(typeof chat.memoryRaw === "string"
        ? {
            globalMemory: chat.memoryRaw,
            globalMemoryRecords:
              chat.memoryRecordsRaw === undefined
                ? []
                : memoryRecordsFromConfig(chat.memoryRecordsRaw, "global"),
          }
        : {}),
    },
    agent: {
      ...current.agent,
      ...(typeof chat.maxConversations === "number"
        ? { maxConversations: chat.maxConversations }
        : {}),
      ...(chat.historyDisplayMode === "context" || chat.historyDisplayMode === "full"
        ? { historyDisplayMode: chat.historyDisplayMode }
        : {}),
      ...(typeof chat.holdToExplainEnabled === "boolean"
        ? { holdToExplainEnabled: chat.holdToExplainEnabled }
        : {}),
      ...(typeof chat.skipSettingsCloseConfirmation === "boolean"
        ? { skipSettingsCloseConfirmation: chat.skipSettingsCloseConfirmation }
        : {}),
      ...(typeof chat.showAdvancedSettings === "boolean"
        ? { showAdvancedSettings: chat.showAdvancedSettings }
        : {}),
      ...(chat.llmRequestMode === "auto" ||
      chat.llmRequestMode === "fetch" ||
      chat.llmRequestMode === "gm"
        ? { llmRequestMode: chat.llmRequestMode }
        : {}),
      ...(typeof chat.autoSteering === "boolean" ? { autoSteering: chat.autoSteering } : {}),
      ...(typeof chat.autoSteerOnComplete === "boolean"
        ? { autoSteerOnComplete: chat.autoSteerOnComplete }
        : {}),
      ...(typeof chat.autoSteerModel === "string"
        ? { autoSteeringModel: chat.autoSteerModel }
        : {}),
      ...(typeof chat.autoSteerMax === "number" ? { autoSteeringMax: chat.autoSteerMax } : {}),
      ...(typeof chat.autoSteerPrompt === "string"
        ? { autoSteerPrompt: chat.autoSteerPrompt }
        : {}),
      ...(chat.settingsDensity === "compact" ||
      chat.settingsDensity === "medium" ||
      chat.settingsDensity === "spacious"
        ? { settingsDensity: chat.settingsDensity }
        : {}),
      ...(typeof chat.compactTimeoutSec === "number"
        ? { compactTimeoutSec: chat.compactTimeoutSec }
        : {}),
      ...(typeof chat.crossTabAutoRun === "boolean"
        ? { crossTabAutoRun: chat.crossTabAutoRun }
        : {}),
      ...(typeof chat.reasoningBankEnabled === "boolean"
        ? { reasoningBankEnabled: chat.reasoningBankEnabled }
        : {}),
      ...(typeof chat.llmRequestRecordingEnabled === "boolean"
        ? { llmRequestRecordingEnabled: chat.llmRequestRecordingEnabled }
        : {}),
      ...(typeof chat.trajectoryEnabled === "boolean"
        ? { trajectoryEnabled: chat.trajectoryEnabled }
        : {}),
      ...(typeof chat.trajectoryMaxMiB === "number"
        ? { trajectoryMaxMiB: chat.trajectoryMaxMiB }
        : {}),
      ...(chat.trajectoryScope === "site" || chat.trajectoryScope === "global"
        ? { trajectoryScope: chat.trajectoryScope }
        : {}),
      ...(chat.conversationExportFormat === "json" ||
      chat.conversationExportFormat === "markdown" ||
      chat.conversationExportFormat === "html"
        ? { conversationExportFormat: chat.conversationExportFormat }
        : {}),
      ...(typeof chat.conversationExportIncludeExecution === "boolean"
        ? { conversationExportIncludeExecution: chat.conversationExportIncludeExecution }
        : {}),
      ...(typeof chat.conversationExportIncludeAttachments === "boolean"
        ? { conversationExportIncludeAttachments: chat.conversationExportIncludeAttachments }
        : {}),
      ...(typeof chat.trajectoryRetentionDays === "number"
        ? { trajectoryRetentionDays: chat.trajectoryRetentionDays }
        : {}),
      ...(typeof chat.resumePending === "boolean"
        ? { resumeInterruptedRuns: chat.resumePending }
        : {}),
    },
    services: {
      ...current.services,
      drive: {
        ...current.services.drive,
        ...(typeof chat.driveAutoBackup === "boolean" ? { autoBackup: chat.driveAutoBackup } : {}),
      },
      server: {
        ...current.services.server,
        ...(chat.defaultStorageProvider === "" ||
        chat.defaultStorageProvider === "drive" ||
        chat.defaultStorageProvider === "server"
          ? { defaultStorageProvider: chat.defaultStorageProvider }
          : {}),
      },
      archive: {
        ...current.services.archive,
        ...(chat.archiveBackupProvider === "" ||
        chat.archiveBackupProvider === "drive" ||
        chat.archiveBackupProvider === "server"
          ? { backupProvider: chat.archiveBackupProvider }
          : {}),
        ...(typeof chat.archiveAutoBackup === "boolean"
          ? { autoBackup: chat.archiveAutoBackup }
          : {}),
      },
    },
    pageLayout: {
      ...current.pageLayout,
      ...(chat.fabPos && typeof chat.fabPos === "object" ? { launcher: chat.fabPos } : {}),
      ...(panelLayout(chat.panelPos, chat.panelSize) ?? {}),
    },
  });
  if (
    payload.siteData &&
    typeof payload.siteData === "object" &&
    !Array.isArray(payload.siteData)
  ) {
    const siteData = payload.siteData as Record<string, unknown>;
    const sitePrompts = { ...next.extensions.sitePrompts };
    const siteMemory = { ...next.extensions.siteMemory };
    const siteMemoryRecords = { ...next.extensions.siteMemoryRecords };
    const systemPromptOverrides = { ...next.extensions.systemPromptOverrides };
    const providerSiteOverrides = { ...next.providers.siteOverrides };
    const siteAgentOverrides = { ...next.extensions.siteAgentOverrides };
    const memoryImports = new Map<string, string>();
    for (const [site, rawSite] of Object.entries(siteData)) {
      if (!rawSite || typeof rawSite !== "object" || Array.isArray(rawSite)) continue;
      const value = rawSite as Record<string, unknown>;
      // 归一化一次：Memory 按 hostname 查询，Prompt/Tools/Provider 覆盖按 host 查询。
      const { hostname: memorySite, host: settingsSite } = siteKeys(site);
      if (Object.hasOwn(value, "customPrompt")) {
        sitePrompts[settingsSite] = stringValue(
          value.customPrompt,
          sitePrompts[settingsSite] ?? "",
        );
      }
      // 站点级 Tools 与 globalToolsRaw 同类：任意页面脚本源码，导入即注入，因此只报告不写入。
      if (
        Object.hasOwn(value, "tools") &&
        typeof value.tools === "string" &&
        value.tools !== (next.extensions.siteToolsRaw[settingsSite] ?? "")
      ) {
        // 报告里保留归档原始键：用户要在归档里找到这一项，归一化后的键反而对不上。
        skipped.push(`siteToolsRaw:${site}`);
      }
      if (Object.hasOwn(value, "memory")) {
        const signature = JSON.stringify({ content: value.memory, index: value.memoryRecordsRaw });
        const previousImport = memoryImports.get(memorySite);
        if (previousImport !== undefined && previousImport !== signature)
          throw new Error("多个站点的Memory映射到同一hostname且内容不同，请分开导入并核对");
        memoryImports.set(memorySite, signature);
        siteMemory[memorySite] = stringValue(value.memory, siteMemory[memorySite] ?? "");
        siteMemoryRecords[memorySite] =
          value.memoryRecordsRaw === undefined
            ? []
            : memoryRecordsFromConfig(value.memoryRecordsRaw, "site", memorySite);
      }
      if (!value.settings || typeof value.settings !== "object" || Array.isArray(value.settings)) {
        continue;
      }
      const remoteSettings = value.settings as Record<string, unknown>;
      // apiBase 与 siteToolsRaw 同类：归档可借此把流量导向任意网关，只报告不写入。
      // 报告保留归档原始键，与 siteToolsRaw 一致，方便用户在归档里定位。
      if (
        typeof remoteSettings.apiBase === "string" &&
        remoteSettings.apiBase !== providerSiteOverrides[settingsSite]?.baseUrl
      )
        skipped.push(`siteApiBase:${site}`);
      let providerOverride = ProviderSiteOverrideSchema.parse(
        providerSiteOverrides[settingsSite] ?? {},
      );
      const providerFields = [
        ["model", "model"],
        ["xlateModel", "translationModel"],
        ["visionModel", "visionModel"],
      ] as const;
      for (const [remoteKey, localKey] of providerFields) {
        const remoteValue = remoteSettings[remoteKey];
        if (typeof remoteValue !== "string") continue;
        const parsed = ProviderSiteOverrideSchema.safeParse({
          ...providerOverride,
          [localKey]: remoteValue,
        });
        if (parsed.success) providerOverride = parsed.data;
      }
      if (Object.keys(providerOverride).length === 0) delete providerSiteOverrides[settingsSite];
      else providerSiteOverrides[settingsSite] = providerOverride;
      if (typeof remoteSettings.customSystemPrompt === "string") {
        systemPromptOverrides[settingsSite] = remoteSettings.customSystemPrompt;
      }
      const agentPatch: Record<string, "auto" | "fetch" | "gm" | boolean> = {};
      if (typeof remoteSettings.holdToExplainEnabled === "boolean") {
        agentPatch.holdToExplainEnabled = remoteSettings.holdToExplainEnabled;
      }
      if (
        remoteSettings.llmRequestMode === "auto" ||
        remoteSettings.llmRequestMode === "fetch" ||
        remoteSettings.llmRequestMode === "gm"
      ) {
        agentPatch.llmRequestMode = remoteSettings.llmRequestMode;
      }
      if (Object.keys(agentPatch).length > 0) siteAgentOverrides[settingsSite] = agentPatch;
    }
    return {
      settings: SettingsSnapshotSchema.parse({
        ...next,
        providers: { ...next.providers, siteOverrides: providerSiteOverrides },
        extensions: {
          ...next.extensions,
          systemPromptOverrides,
          sitePrompts,
          siteMemory,
          siteMemoryRecords,
          siteAgentOverrides,
        },
      }),
      skipped,
    };
  }
  return { settings: next, skipped };
}

/** 兼容只关心设置的调用方；高危字段同样被丢弃，需要差异时用 Report 版本。 */
export function applyServerConfigPayload(
  current: SettingsSnapshot,
  raw: unknown,
): SettingsSnapshot {
  return applyServerConfigPayloadReport(current, raw).settings;
}
