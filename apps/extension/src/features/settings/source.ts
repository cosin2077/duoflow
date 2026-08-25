import {
  type AgentBehaviorSettings,
  type CapabilitySettings,
  type EnhancedControlSettings,
  type ExtensionSettings,
  type ProviderProfile,
  type ServiceSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type ShortcutSettings,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import {
  type ProviderConnectionResult,
  ProviderConnectionResultSchema,
  type SettingsContext,
  SettingsContextSchema,
} from "./contracts";

export interface SettingsSource {
  load(): Promise<SettingsSnapshot>;
  loadContext(): Promise<SettingsContext>;
  testProvider(profile: ProviderProfile): Promise<ProviderConnectionResult>;
  saveProvider(profile: ProviderProfile): Promise<SettingsSnapshot>;
  saveEnhanced(settings: EnhancedControlSettings): Promise<SettingsSnapshot>;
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
  load: () => callForSettings("settings.get", {}),
  loadContext: async () =>
    SettingsContextSchema.parse(await createChromeRpcClient().call("settings.context.get", {})),
  testProvider: async (profile) =>
    ProviderConnectionResultSchema.parse(
      await createChromeRpcClient().call("settings.provider.test", { profile }),
    ),
  saveProvider: (profile) => callForSettings("settings.provider.save", { profile }),
  saveEnhanced: (settings) => callForSettings("settings.enhanced.save", { settings }),
  saveAgent: (settings) => callForSettings("settings.agent.save", { settings }),
  saveCapabilities: (settings) => callForSettings("settings.capabilities.save", { settings }),
  saveShortcuts: (settings) => callForSettings("settings.shortcuts.save", { settings }),
  saveExtensions: (settings) => callForSettings("settings.extensions.save", { settings }),
  saveServices: (settings) => callForSettings("settings.services.save", { settings }),
};
