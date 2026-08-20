import {
  type EnhancedControlSettings,
  type ProviderProfile,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";

export interface SettingsSource {
  load(): Promise<SettingsSnapshot>;
  saveProvider(profile: ProviderProfile): Promise<SettingsSnapshot>;
  saveEnhanced(settings: EnhancedControlSettings): Promise<SettingsSnapshot>;
}

async function callForSettings(method: string, params: unknown): Promise<SettingsSnapshot> {
  return SettingsSnapshotSchema.parse(await createChromeRpcClient().call(method, params));
}

export const chromeSettingsSource: SettingsSource = {
  load: () => callForSettings("settings.get", {}),
  saveProvider: (profile) => callForSettings("settings.provider.save", { profile }),
  saveEnhanced: (settings) => callForSettings("settings.enhanced.save", { settings }),
};
