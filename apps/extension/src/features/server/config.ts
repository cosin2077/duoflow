import {
  ProviderProfileSchema,
  ProviderSettingsSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";

export interface ServerConfigPayload {
  app: "web-assist";
  version: 3;
  ts: number;
  chatSettings: Record<string, unknown>;
  siteData: Record<string, { tools: string; memory: string; customPrompt: string }>;
}

function activeProfile(settings: SettingsSnapshot) {
  return (
    settings.providers.profiles.find(
      (profile) => profile.id === settings.providers.activeProfileId,
    ) ?? settings.providers.profiles[0]
  );
}

function secretFreeProviders(settings: SettingsSnapshot): SettingsSnapshot["providers"] {
  return {
    ...settings.providers,
    profiles: settings.providers.profiles.map((profile) =>
      ProviderProfileSchema.parse(
        Object.fromEntries(
          Object.entries(profile).filter(([key]) => key !== "apiKey" && key !== "customHeaders"),
        ),
      ),
    ),
  };
}

function preserveLocalProviderSecrets(
  incoming: SettingsSnapshot["providers"],
  current: SettingsSnapshot["providers"],
): SettingsSnapshot["providers"] {
  return ProviderSettingsSchema.parse({
    ...incoming,
    profiles: incoming.profiles.map((profile) => {
      const local = current.profiles.find(({ id }) => id === profile.id);
      return {
        ...profile,
        ...(local?.apiKey === undefined ? {} : { apiKey: local.apiKey }),
        ...(local?.customHeaders === undefined ? {} : { customHeaders: local.customHeaders }),
      };
    }),
  });
}

function upstreamProviderSettings(
  chat: Record<string, unknown>,
  current: SettingsSnapshot["providers"],
): SettingsSnapshot["providers"] | undefined {
  const keys = ["apiBase", "model", "xlateModel", "visionModel", "contextWindow", "maxTurns"];
  if (!keys.some((key) => Object.hasOwn(chat, key))) return undefined;
  const selected =
    current.profiles.find(({ id }) => id === current.activeProfileId) ?? current.profiles[0];
  const baseUrl =
    typeof chat.apiBase === "string" && chat.apiBase ? chat.apiBase : selected?.baseUrl;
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
    ...(typeof chat.maxTurns === "number" ? { maxTurns: chat.maxTurns } : {}),
  });
  return ProviderSettingsSchema.parse({
    profiles: selected
      ? current.profiles.map((candidate) => (candidate.id === selected.id ? profile : candidate))
      : [profile],
    activeProfileId: current.activeProfileId ?? profile.id,
  });
}

export function buildServerConfigPayload(settings: SettingsSnapshot): ServerConfigPayload {
  const profile = activeProfile(settings);
  const siteKeys = new Set([
    ...Object.keys(settings.extensions.sitePrompts),
    ...Object.keys(settings.extensions.siteToolsRaw),
    ...Object.keys(settings.extensions.siteMemory),
  ]);
  const siteData = Object.fromEntries(
    [...siteKeys].map((site) => [
      site,
      {
        tools: settings.extensions.siteToolsRaw[site] ?? "",
        memory: settings.extensions.siteMemory[site] ?? "",
        customPrompt: settings.extensions.sitePrompts[site] ?? "",
      },
    ]),
  );
  return {
    app: "web-assist",
    version: 3,
    ts: Date.now(),
    chatSettings: {
      apiBase: profile?.baseUrl ?? "",
      model: profile?.model ?? "",
      xlateModel: profile?.translationModel ?? "",
      visionModel: profile?.visionModel ?? "",
      contextWindow: profile?.contextWindow ?? 1_000_000,
      maxTurns: profile?.maxTurns ?? 2_000,
      memoryRaw: settings.extensions.globalMemory,
      showUsageStats: settings.capabilities.showUsageStats,
      maxConversations: settings.agent.maxConversations,
      historyDisplayMode: settings.agent.historyDisplayMode,
      shortcutKey: settings.shortcuts.panel,
      domToolsEnabled: settings.capabilities.domToolsEnabled,
      executionMode: settings.agent.executionMode,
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
      autoSteering: settings.agent.autoSteering,
      autoSteerOnComplete: settings.agent.autoSteerOnComplete,
      autoSteerModel: settings.agent.autoSteeringModel,
      autoSteerMax: settings.agent.autoSteeringMax,
      settingsDensity: settings.agent.settingsDensity,
      compactTimeoutSec: settings.agent.compactTimeoutSec,
      crossTabAutoRun: settings.agent.crossTabAutoRun,
      reasoningBankEnabled: settings.agent.reasoningBankEnabled,
      resumePending: settings.agent.resumeInterruptedRuns,
      shotKey: settings.shortcuts.screenshot,
      shotMode: settings.shortcuts.screenshotMode,
      providerProfiles: secretFreeProviders(settings),
    },
    siteData,
  };
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function applyServerConfigPayload(
  current: SettingsSnapshot,
  raw: unknown,
): SettingsSnapshot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Server 配置备份格式无效");
  const payload = raw as { chatSettings?: unknown; siteData?: unknown; app?: unknown };
  if (payload.app !== undefined && payload.app !== "web-assist")
    throw new Error("Server 配置来源无效");
  if (
    !payload.chatSettings ||
    typeof payload.chatSettings !== "object" ||
    Array.isArray(payload.chatSettings)
  ) {
    throw new Error("Server 配置备份缺少 chatSettings");
  }
  const chat = payload.chatSettings as Record<string, unknown>;
  const providerSettings =
    chat.providerProfiles === undefined
      ? upstreamProviderSettings(chat, current.providers)
      : preserveLocalProviderSecrets(
          ProviderSettingsSchema.parse(chat.providerProfiles),
          current.providers,
        );
  const next = SettingsSnapshotSchema.parse({
    ...current,
    ...(providerSettings === undefined ? {} : { providers: providerSettings }),
    capabilities: {
      ...current.capabilities,
      ...(typeof chat.domToolsEnabled === "boolean"
        ? { domToolsEnabled: chat.domToolsEnabled }
        : {}),
      ...(typeof chat.showUsageStats === "boolean" ? { showUsageStats: chat.showUsageStats } : {}),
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
      ...(typeof chat.globalToolsRaw === "string" ? { globalToolsRaw: chat.globalToolsRaw } : {}),
      ...(typeof chat.memoryRaw === "string" ? { globalMemory: chat.memoryRaw } : {}),
    },
    agent: {
      ...current.agent,
      ...(chat.executionMode === "guarded" ||
      chat.executionMode === "read_only" ||
      chat.executionMode === "autonomous"
        ? { executionMode: chat.executionMode }
        : {}),
      ...(typeof chat.maxConversations === "number"
        ? { maxConversations: chat.maxConversations }
        : {}),
      ...(chat.historyDisplayMode === "context" || chat.historyDisplayMode === "full"
        ? { historyDisplayMode: chat.historyDisplayMode }
        : {}),
      ...(typeof chat.autoSteering === "boolean" ? { autoSteering: chat.autoSteering } : {}),
      ...(typeof chat.autoSteerOnComplete === "boolean"
        ? { autoSteerOnComplete: chat.autoSteerOnComplete }
        : {}),
      ...(typeof chat.autoSteerModel === "string"
        ? { autoSteeringModel: chat.autoSteerModel }
        : {}),
      ...(typeof chat.autoSteerMax === "number" ? { autoSteeringMax: chat.autoSteerMax } : {}),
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
    },
    pageLayout: {
      ...current.pageLayout,
      ...(chat.fabPos && typeof chat.fabPos === "object" ? { launcher: chat.fabPos } : {}),
      ...(chat.panelPos &&
      chat.panelSize &&
      typeof chat.panelPos === "object" &&
      typeof chat.panelSize === "object"
        ? {
            panel: {
              ...(chat.panelPos as object),
              width: (chat.panelSize as { w?: unknown }).w,
              height: (chat.panelSize as { h?: unknown }).h,
            },
          }
        : {}),
    },
  });
  if (
    payload.siteData &&
    typeof payload.siteData === "object" &&
    !Array.isArray(payload.siteData)
  ) {
    const siteData = payload.siteData as Record<string, unknown>;
    const sitePrompts = { ...next.extensions.sitePrompts };
    const siteToolsRaw = { ...next.extensions.siteToolsRaw };
    const siteMemory = { ...next.extensions.siteMemory };
    for (const [site, rawSite] of Object.entries(siteData)) {
      if (!rawSite || typeof rawSite !== "object" || Array.isArray(rawSite)) continue;
      const value = rawSite as Record<string, unknown>;
      sitePrompts[site] = stringValue(value.customPrompt, sitePrompts[site] ?? "");
      siteToolsRaw[site] = stringValue(value.tools, siteToolsRaw[site] ?? "");
      siteMemory[site] = stringValue(value.memory, siteMemory[site] ?? "");
    }
    return SettingsSnapshotSchema.parse({
      ...next,
      extensions: { ...next.extensions, sitePrompts, siteToolsRaw, siteMemory },
    });
  }
  return next;
}
