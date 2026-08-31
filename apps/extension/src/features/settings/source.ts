import {
  type AgentBehaviorSettings,
  type CapabilitySettings,
  type ExtensionSettings,
  type PermissionSettings,
  type ProviderProfile,
  type ServiceSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type ShortcutSettings,
} from "@web-assist/contracts";
import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";
import {
  type ProviderConnectionResult,
  ProviderConnectionResultSchema,
  type SettingsContext,
  SettingsContextSchema,
} from "./contracts";
import { availablePermissions, type PermissionAvailability } from "./permission-state";

export interface SettingsSource {
  countConversations(): Promise<number>;
  load(): Promise<SettingsSnapshot>;
  loadContext(): Promise<SettingsContext>;
  loadPermissionAvailability?(): Promise<PermissionAvailability>;
  testProvider(profile: ProviderProfile): Promise<ProviderConnectionResult>;
  saveProvider(profile: ProviderProfile): Promise<SettingsSnapshot>;
  savePermissions(settings: PermissionSettings): Promise<SettingsSnapshot>;
  saveAgent(settings: AgentBehaviorSettings): Promise<SettingsSnapshot>;
  saveCapabilities(settings: CapabilitySettings): Promise<SettingsSnapshot>;
  saveShortcuts(settings: ShortcutSettings): Promise<SettingsSnapshot>;
  saveExtensions(settings: ExtensionSettings): Promise<SettingsSnapshot>;
  saveServices(settings: ServiceSettings): Promise<SettingsSnapshot>;
}

async function callForSettings(method: string, params: unknown): Promise<SettingsSnapshot> {
  return SettingsSnapshotSchema.parse(await createChromeRpcClient().call(method, params));
}

export const chromeSettingsSource: SettingsSource = {
  countConversations: async () =>
    z
      .number()
      .int()
      .nonnegative()
      .parse(await createChromeRpcClient().call("settings.conversations.count", {})),
  load: () => callForSettings("settings.get", {}),
  loadContext: async () =>
    SettingsContextSchema.parse(await createChromeRpcClient().call("settings.context.get", {})),
  loadPermissionAvailability: async () => ({
    ...availablePermissions,
    enhancedControl:
      chrome.userScripts === undefined
        ? { available: false, reason: "当前浏览器未提供 Chrome User Scripts" }
        : { available: true },
    pageExtensions:
      chrome.userScripts === undefined
        ? { available: false, reason: "当前浏览器未提供 Chrome User Scripts" }
        : { available: true },
  }),
  testProvider: async (profile) =>
    ProviderConnectionResultSchema.parse(
      await createChromeRpcClient().call("settings.provider.test", { profile }),
    ),
  saveProvider: (profile) => callForSettings("settings.provider.save", { profile }),
  savePermissions: (settings) => callForSettings("settings.permissions.save", { settings }),
  saveAgent: (settings) => callForSettings("settings.agent.save", { settings }),
  saveCapabilities: (settings) => callForSettings("settings.capabilities.save", { settings }),
  saveShortcuts: (settings) => callForSettings("settings.shortcuts.save", { settings }),
  saveExtensions: (settings) => callForSettings("settings.extensions.save", { settings }),
  saveServices: (settings) => callForSettings("settings.services.save", { settings }),
};
