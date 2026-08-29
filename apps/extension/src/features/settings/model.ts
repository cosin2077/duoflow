import type { ProviderProfile, SettingsSnapshot } from "@web-assist/contracts";
import { WEB_ASSIST_VERSION } from "../../version";

export function findActiveProvider(settings: SettingsSnapshot): ProviderProfile | undefined {
  return settings.providers.profiles.find(
    (profile) => profile.id === settings.providers.activeProfileId,
  );
}

export function extensionVersion(): string {
  if (typeof chrome === "undefined" || !chrome.runtime?.getManifest) return WEB_ASSIST_VERSION;
  return chrome.runtime.getManifest().version;
}
