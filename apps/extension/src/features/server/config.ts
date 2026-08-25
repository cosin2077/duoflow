import {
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
      apiKey: profile?.apiKey ?? "",
      model: profile?.model ?? "",
      contextWindow: profile?.contextWindow ?? 1_000_000,
      maxTurns: profile?.maxTurns ?? 2_000,
      memoryRaw: settings.extensions.globalMemory,
      showUsageStats: settings.capabilities.showUsageStats,
      pageRuntimePluginsEnabled: settings.capabilities.pageRuntimePluginsEnabled,
      maxConversations: settings.agent.maxConversations,
      historyDisplayMode: settings.agent.historyDisplayMode,
      shortcutKey: settings.shortcuts.panel,
      runJsEnabled: settings.capabilities.runJsEnabled,
      domToolsEnabled: settings.capabilities.domToolsEnabled,
      globalToolsRaw: settings.extensions.globalToolsRaw,
      customSystemPrompt: settings.extensions.systemPrompt,
      fabPos: settings.pageLayout.launcher ?? null,
      panelPos: settings.pageLayout.panel
        ? { x: settings.pageLayout.panel.x, y: settings.pageLayout.panel.y }
        : null,
      panelSize: settings.pageLayout.panel
        ? { width: settings.pageLayout.panel.width, height: settings.pageLayout.panel.height }
        : null,
      hlColor: settings.shortcuts.highlightColor,
      noteColor: settings.shortcuts.noteColor,
      hlEngine: settings.shortcuts.highlightEngine,
      selTranslateKey: settings.shortcuts.translate,
      selHighlightKey: settings.shortcuts.highlight,
      selNoteKey: settings.shortcuts.note,
      driveAutoBackup: settings.services.drive.autoBackup,
      autoSteering: settings.agent.autoSteering,
      autoSteeringModel: settings.agent.autoSteeringModel,
      autoSteerMax: settings.agent.autoSteeringMax,
      reasoningBankEnabled: settings.agent.reasoningBankEnabled,
      resumePending: settings.agent.resumeInterruptedRuns,
      shotKey: settings.shortcuts.screenshot,
      shotMode: settings.shortcuts.screenshotMode,
      providerProfiles: settings.providers,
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
      ? undefined
      : ProviderSettingsSchema.parse(chat.providerProfiles);
  const next = SettingsSnapshotSchema.parse({
    ...current,
    ...(providerSettings === undefined ? {} : { providers: providerSettings }),
    capabilities: {
      ...current.capabilities,
      ...(typeof chat.domToolsEnabled === "boolean"
        ? { domToolsEnabled: chat.domToolsEnabled }
        : {}),
      ...(typeof chat.runJsEnabled === "boolean" ? { runJsEnabled: chat.runJsEnabled } : {}),
      ...(typeof chat.showUsageStats === "boolean" ? { showUsageStats: chat.showUsageStats } : {}),
      ...(typeof chat.pageRuntimePluginsEnabled === "boolean"
        ? { pageRuntimePluginsEnabled: chat.pageRuntimePluginsEnabled }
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
      ...(typeof chat.globalToolsRaw === "string" ? { globalToolsRaw: chat.globalToolsRaw } : {}),
      ...(typeof chat.memoryRaw === "string" ? { globalMemory: chat.memoryRaw } : {}),
    },
    agent: {
      ...current.agent,
      ...(typeof chat.maxConversations === "number"
        ? { maxConversations: chat.maxConversations }
        : {}),
      ...(chat.historyDisplayMode === "context" || chat.historyDisplayMode === "full"
        ? { historyDisplayMode: chat.historyDisplayMode }
        : {}),
      ...(typeof chat.autoSteering === "boolean" ? { autoSteering: chat.autoSteering } : {}),
      ...(typeof chat.autoSteeringModel === "string"
        ? { autoSteeringModel: chat.autoSteeringModel }
        : {}),
      ...(typeof chat.autoSteerMax === "number" ? { autoSteeringMax: chat.autoSteerMax } : {}),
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
        ? { panel: { ...(chat.panelPos as object), ...(chat.panelSize as object) } }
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
