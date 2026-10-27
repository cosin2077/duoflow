import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  PageLayoutSettingsSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  PublicSettingsStatusSchema as SettingsStatusSchema,
  ShortcutSettingsSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import type { RpcClient } from "../../platform/messaging/client";
import { createChromeRpcClient } from "../../platform/messaging/client";

const PublicAgentSettingsSchema = AgentBehaviorSettingsSchema.pick({
  historyDisplayMode: true,
  uiMode: true,
  extensionEnabled: true,
  settingsDensity: true,
  desktopNotifications: true,
  skipSettingsCloseConfirmation: true,
}).strict();

const PublicCapabilitySettingsSchema = CapabilitySettingsSchema.pick({
  showUsageStats: true,
  agentOperationPointerEnabled: true,
  agentOperationPointerPace: true,
}).strict();

const PublicShortcutSettingsSchema = ShortcutSettingsSchema.pick({
  panel: true,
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

const PublicPageLayoutPatchSchema = PageLayoutSettingsSchema.partial().strict();

export const PublicSettingsPatchSchema = z
  .object({
    agent: PublicAgentSettingsSchema.partial().optional(),
    capabilities: PublicCapabilitySettingsSchema.partial().optional(),
    shortcuts: PublicShortcutSettingsSchema.partial().optional(),
    pageLayout: PublicPageLayoutPatchSchema.optional(),
  })
  .strict();

export type PublicSettingsSnapshot = z.infer<typeof PublicSettingsSnapshotSchema>;
export type PublicSettingsPatch = z.infer<typeof PublicSettingsPatchSchema>;

export interface PublicSettingsSource {
  load(): Promise<PublicSettingsSnapshot>;
  patch(patch: PublicSettingsPatch): Promise<PublicSettingsSnapshot>;
  openTrustedSettings?(): Promise<void>;
}

function publicStatus(settings: SettingsSnapshot): PublicSettingsSnapshot["status"] {
  const activeProfile = settings.providers.profiles.find(
    (profile) => profile.id === settings.providers.activeProfileId,
  );
  return PublicStatusSchema.parse({
    providerConfigured: activeProfile !== undefined,
    enhancedControlEnabled: settings.permissions.enhancedControl.enabled,
    companionEnabled: settings.permissions.companion.enabled,
    driveConfigured: Boolean(settings.services.drive.clientId),
  });
}

function publicShortcuts(settings: SettingsSnapshot): PublicSettingsSnapshot["shortcuts"] {
  return PublicShortcutSettingsSchema.parse({
    panel: settings.shortcuts.panel,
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
      historyDisplayMode: settings.agent.historyDisplayMode,
      uiMode: settings.agent.uiMode,
      extensionEnabled: settings.agent.extensionEnabled,
      settingsDensity: settings.agent.settingsDensity,
      desktopNotifications: settings.agent.desktopNotifications,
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
    openTrustedSettings: async () => {
      await client.call("extension.open", { view: "settings" });
    },
  };
}

export const chromePublicSettingsSource = createPublicSettingsSource(createChromeRpcClient());

export type PublicShortcutSettings = z.infer<typeof PublicShortcutSettingsSchema>;
