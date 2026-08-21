import {
  type CapabilitySettings,
  type EnhancedControlSettings,
  type ExtensionSettings,
  type ProviderProfile,
  type ServiceSettings,
  type ShortcutSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";

export interface SettingsSource {
  load(): Promise<SettingsSnapshot>;
  saveProvider(profile: ProviderProfile): Promise<SettingsSnapshot>;
  saveEnhanced(settings: EnhancedControlSettings): Promise<SettingsSnapshot>;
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
  saveProvider: (profile) => callForSettings("settings.provider.save", { profile }),
  saveEnhanced: (settings) => callForSettings("settings.enhanced.save", { settings }),
  saveCapabilities: (settings) => callForSettings("settings.capabilities.save", { settings }),
  saveShortcuts: (settings) => callForSettings("settings.shortcuts.save", { settings }),
  saveExtensions: (settings) => callForSettings("settings.extensions.save", { settings }),
  saveServices: (settings) => callForSettings("settings.services.save", { settings }),
};
