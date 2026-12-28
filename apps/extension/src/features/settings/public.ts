import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  PageLayoutSettingsSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  PublicSettingsStatusSchema as SettingsStatusSchema,
  ShortcutSettingsSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import type { RpcClient } from "../../platform/messaging/client";
import { createChromeRpcClient } from "../../platform/messaging/client";

const PublicAgentSettingsSchema = AgentBehaviorSettingsSchema.pick({
  uiLocale: true,
  uiTheme: true,
  historyDisplayMode: true,
  runningSendMode: true,
  uiMode: true,
  miniAnswerExpanded: true,
  miniHudOpen: true,
  starterTemplates: true,
  extensionEnabled: true,
  fabEnabled: true,
  selectionToolbarEnabled: true,
  attachActivePageByDefault: true,
  settingsDensity: true,
  desktopNotifications: true,
  notificationSound: true,
  autoTabGroup: true,
  skipSettingsCloseConfirmation: true,
}).strict();

const PublicCapabilitySettingsSchema = CapabilitySettingsSchema.pick({
  showUsageStats: true,
  agentOperationPointerEnabled: true,
  agentOperationPointerPace: true,
}).strict();

const PublicShortcutSettingsSchema = ShortcutSettingsSchema.pick({
  panel: true,
  maximizePanel: true,
  translate: true,
  highlight: true,
  note: true,
  screenshot: true,
  screenshotMode: true,
  highlightEngine: true,
  highlightColor: true,
  noteColor: true,
}).strict();

const PublicStatusSchema = SettingsStatusSchema.omit({ providerName: true }).strict();

export const PublicSettingsSnapshotSchema = z
  .object({
    status: PublicStatusSchema,
    agent: PublicAgentSettingsSchema,
    capabilities: PublicCapabilitySettingsSchema,
    shortcuts: PublicShortcutSettingsSchema,
    pageLayout: PageLayoutSettingsSchema,
  })
  .strict();

// Zod 4 applies defaults inside .partial(). A patch must preserve every omitted field.
const PublicAgentPatchSchema = z
  .object({
    uiLocale: PublicAgentSettingsSchema.shape.uiLocale.unwrap().optional(),
    uiTheme: PublicAgentSettingsSchema.shape.uiTheme.unwrap().optional(),
    historyDisplayMode: PublicAgentSettingsSchema.shape.historyDisplayMode.unwrap().optional(),
    runningSendMode: PublicAgentSettingsSchema.shape.runningSendMode.unwrap().optional(),
    uiMode: PublicAgentSettingsSchema.shape.uiMode.unwrap().optional(),
    miniAnswerExpanded: PublicAgentSettingsSchema.shape.miniAnswerExpanded.unwrap().optional(),
    miniHudOpen: PublicAgentSettingsSchema.shape.miniHudOpen.unwrap().optional(),
    starterTemplates: PublicAgentSettingsSchema.shape.starterTemplates.unwrap().optional(),
    extensionEnabled: PublicAgentSettingsSchema.shape.extensionEnabled.unwrap().optional(),
    fabEnabled: PublicAgentSettingsSchema.shape.fabEnabled.unwrap().optional(),
    selectionToolbarEnabled: PublicAgentSettingsSchema.shape.selectionToolbarEnabled
      .unwrap()
      .optional(),
    attachActivePageByDefault: PublicAgentSettingsSchema.shape.attachActivePageByDefault
      .unwrap()
      .optional(),
    settingsDensity: PublicAgentSettingsSchema.shape.settingsDensity.unwrap().optional(),
    desktopNotifications: PublicAgentSettingsSchema.shape.desktopNotifications.unwrap().optional(),
    notificationSound: PublicAgentSettingsSchema.shape.notificationSound.unwrap().optional(),
    autoTabGroup: PublicAgentSettingsSchema.shape.autoTabGroup.unwrap().optional(),
    skipSettingsCloseConfirmation: PublicAgentSettingsSchema.shape.skipSettingsCloseConfirmation
      .unwrap()
      .optional(),
  })
  .strict();
const PublicCapabilityPatchSchema = z
  .object({
    showUsageStats: PublicCapabilitySettingsSchema.shape.showUsageStats.unwrap().optional(),
    agentOperationPointerEnabled: PublicCapabilitySettingsSchema.shape.agentOperationPointerEnabled
      .unwrap()
      .optional(),
    agentOperationPointerPace: PublicCapabilitySettingsSchema.shape.agentOperationPointerPace
      .unwrap()
      .optional(),
  })
  .strict();
const PublicShortcutPatchSchema = z
  .object({
    panel: PublicShortcutSettingsSchema.shape.panel.unwrap().optional(),
    maximizePanel: PublicShortcutSettingsSchema.shape.maximizePanel.unwrap().optional(),
    translate: PublicShortcutSettingsSchema.shape.translate.unwrap().optional(),
    highlight: PublicShortcutSettingsSchema.shape.highlight.unwrap().optional(),
    note: PublicShortcutSettingsSchema.shape.note.unwrap().optional(),
    screenshot: PublicShortcutSettingsSchema.shape.screenshot.unwrap().optional(),
    screenshotMode: PublicShortcutSettingsSchema.shape.screenshotMode.unwrap().optional(),
    highlightEngine: PublicShortcutSettingsSchema.shape.highlightEngine.unwrap().optional(),
    highlightColor: PublicShortcutSettingsSchema.shape.highlightColor.unwrap().optional(),
    noteColor: PublicShortcutSettingsSchema.shape.noteColor.unwrap().optional(),
  })
  .strict();
const PublicPageLayoutPatchSchema = PageLayoutSettingsSchema.partial().strict();

export const PublicSettingsPatchSchema = z
  .object({
    agent: PublicAgentPatchSchema.optional(),
    capabilities: PublicCapabilityPatchSchema.optional(),
    shortcuts: PublicShortcutPatchSchema.optional(),
    pageLayout: PublicPageLayoutPatchSchema.optional(),
  })
  .strict();

export type PublicSettingsSnapshot = z.infer<typeof PublicSettingsSnapshotSchema>;
export type PublicSettingsPatch = z.infer<typeof PublicSettingsPatchSchema>;

export interface PublicSettingsSource {
  load(): Promise<PublicSettingsSnapshot>;
  patch(patch: PublicSettingsPatch): Promise<PublicSettingsSnapshot>;
}

function normalizeServerOrigin(rawUrl: string | undefined): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch {
    // Ignore malformed server URLs.
  }
  return undefined;
}

function publicStatus(settings: SettingsSnapshot): PublicSettingsSnapshot["status"] {
  const activeProfile = settings.providers.profiles.find(
    (profile) => profile.id === settings.providers.activeProfileId,
  );
  const serverOrigin = normalizeServerOrigin(settings.services.server.url);
  return PublicStatusSchema.parse({
    providerConfigured: activeProfile !== undefined,
    enhancedControlEnabled: settings.permissions.enhancedControl.enabled,
    companionEnabled: settings.permissions.companion.enabled,
    driveConfigured: Boolean(settings.services.drive.clientId),
    ...(serverOrigin === undefined ? {} : { serverOrigin }),
  });
}

function publicShortcuts(settings: SettingsSnapshot): PublicSettingsSnapshot["shortcuts"] {
  return PublicShortcutSettingsSchema.parse({
    panel: settings.shortcuts.panel,
    maximizePanel: settings.shortcuts.maximizePanel,
    translate: settings.shortcuts.translate,
    highlight: settings.shortcuts.highlight,
    note: settings.shortcuts.note,
    screenshot: settings.shortcuts.screenshot,
    screenshotMode: settings.shortcuts.screenshotMode,
    highlightEngine: settings.shortcuts.highlightEngine,
    highlightColor: settings.shortcuts.highlightColor,
    noteColor: settings.shortcuts.noteColor,
  });
}

export function projectPublicSettings(settings: SettingsSnapshot): PublicSettingsSnapshot {
  return PublicSettingsSnapshotSchema.parse({
    status: publicStatus(settings),
    agent: {
      uiLocale: settings.agent.uiLocale,
      uiTheme: settings.agent.uiTheme,
      historyDisplayMode: settings.agent.historyDisplayMode,
      runningSendMode: settings.agent.runningSendMode,
      uiMode: settings.agent.uiMode,
      miniAnswerExpanded: settings.agent.miniAnswerExpanded,
      miniHudOpen: settings.agent.miniHudOpen,
      starterTemplates: settings.agent.starterTemplates,
      extensionEnabled: settings.agent.extensionEnabled,
      fabEnabled: settings.agent.fabEnabled,
      selectionToolbarEnabled: settings.agent.selectionToolbarEnabled,
      attachActivePageByDefault: settings.agent.attachActivePageByDefault,
      settingsDensity: settings.agent.settingsDensity,
      desktopNotifications: settings.agent.desktopNotifications,
      notificationSound: settings.agent.notificationSound,
      autoTabGroup: settings.agent.autoTabGroup,
      skipSettingsCloseConfirmation: settings.agent.skipSettingsCloseConfirmation,
    },
    capabilities: {
      showUsageStats: settings.capabilities.showUsageStats,
      agentOperationPointerEnabled: settings.capabilities.agentOperationPointerEnabled,
      agentOperationPointerPace: settings.capabilities.agentOperationPointerPace,
    },
    shortcuts: publicShortcuts(settings),
    pageLayout: settings.pageLayout,
  });
}

export function applyPublicSettingsPatch(
  settings: SettingsSnapshot,
  input: unknown,
): SettingsSnapshot {
  const patch = PublicSettingsPatchSchema.parse(input);
  const nextPageLayout =
    patch.pageLayout === undefined
      ? settings.pageLayout
      : PageLayoutSettingsSchema.parse({ ...settings.pageLayout, ...patch.pageLayout });
  return SettingsSnapshotSchema.parse({
    ...settings,
    ...(patch.agent === undefined
      ? {}
      : { agent: AgentBehaviorSettingsSchema.parse({ ...settings.agent, ...patch.agent }) }),
    ...(patch.capabilities === undefined
      ? {}
      : {
          capabilities: CapabilitySettingsSchema.parse({
            ...settings.capabilities,
            ...patch.capabilities,
          }),
        }),
    ...(patch.shortcuts === undefined
      ? {}
      : {
          shortcuts: ShortcutSettingsSchema.parse({
            ...settings.shortcuts,
            ...patch.shortcuts,
          }),
        }),
    pageLayout: nextPageLayout,
  });
}

export function applyPublicSettingsSnapshotPatch(
  settings: PublicSettingsSnapshot,
  input: unknown,
): PublicSettingsSnapshot {
  const patch = PublicSettingsPatchSchema.parse(input);
  return PublicSettingsSnapshotSchema.parse({
    ...settings,
    ...(patch.agent === undefined ? {} : { agent: { ...settings.agent, ...patch.agent } }),
    ...(patch.capabilities === undefined
      ? {}
      : { capabilities: { ...settings.capabilities, ...patch.capabilities } }),
    ...(patch.shortcuts === undefined
      ? {}
      : { shortcuts: { ...settings.shortcuts, ...patch.shortcuts } }),
    ...(patch.pageLayout === undefined
      ? {}
      : { pageLayout: { ...settings.pageLayout, ...patch.pageLayout } }),
  });
}

export function createPublicSettingsSource(client: RpcClient): PublicSettingsSource {
  return {
    load: async () =>
      PublicSettingsSnapshotSchema.parse(await client.call("settings.public.get", {})),
    patch: async (patch) =>
      PublicSettingsSnapshotSchema.parse(await client.call("settings.public.patch", { patch })),
  };
}

export const chromePublicSettingsSource = createPublicSettingsSource(createChromeRpcClient());

export type PublicShortcutSettings = z.infer<typeof PublicShortcutSettingsSchema>;
