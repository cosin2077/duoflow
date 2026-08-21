import type { ProviderProfile, SettingsSnapshot } from "@web-assist/contracts";

export function findActiveProvider(settings: SettingsSnapshot): ProviderProfile | undefined {
  return settings.providers.profiles.find(
    (profile) => profile.id === settings.providers.activeProfileId,
  );
}

export function extensionVersion(): string {
  if (typeof chrome === "undefined" || !chrome.runtime?.getManifest) return "0.1.0";
  return chrome.runtime.getManifest().version;
}
