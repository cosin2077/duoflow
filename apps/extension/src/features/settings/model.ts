import {
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSiteOverride,
  ProviderSiteOverrideSchema,
  type SettingsSnapshot,
} from "@web-assist/contracts";
import { WEB_ASSIST_VERSION } from "../../version";

export function findActiveProvider(settings: SettingsSnapshot): ProviderProfile | undefined {
  return settings.providers.profiles.find(
    (profile) => profile.id === settings.providers.activeProfileId,
  );
}

export function settingsSiteKey(site: string): string | undefined {
  try {
    const url = new URL(site);
    return url.protocol === "http:" || url.protocol === "https:" ? url.host : undefined;
  } catch {
    return undefined;
  }
}

export function findProviderForSite(
  settings: SettingsSnapshot,
  site: string,
  profileId = settings.providers.activeProfileId,
): ProviderProfile | undefined {
  const profile = settings.providers.profiles.find(({ id }) => id === profileId);
  const siteKey = settingsSiteKey(site);
  const override = siteKey === undefined ? undefined : settings.providers.siteOverrides[siteKey];
  if (profile === undefined || override === undefined) return profile;
  const candidate: Record<string, unknown> = { ...profile, ...override };
  if (override.apiKey === "") delete candidate.apiKey;
  return ProviderProfileSchema.parse(candidate);
}

export function splitProviderForSite(
  globalProfile: ProviderProfile,
  effectiveProfile: ProviderProfile,
  override: ProviderSiteOverride | undefined,
): { profile: ProviderProfile; override?: ProviderSiteOverride } {
  if (override === undefined || Object.keys(override).length === 0) {
    return { profile: effectiveProfile };
  }
  const profile: Record<string, unknown> = { ...effectiveProfile };
  const nextOverride: Record<string, unknown> = {};
  for (const key of Object.keys(override) as Array<keyof ProviderSiteOverride>) {
    const globalValue = globalProfile[key];
    if (globalValue === undefined) delete profile[key];
    else profile[key] = globalValue;
    nextOverride[key] =
      effectiveProfile[key] ?? (key === "customHeaders" ? {} : "");
  }
  return {
    profile: ProviderProfileSchema.parse(profile),
    override: ProviderSiteOverrideSchema.parse(nextOverride),
  };
}

export function extensionVersion(): string {
  if (typeof chrome === "undefined" || !chrome.runtime?.getManifest) return WEB_ASSIST_VERSION;
  return chrome.runtime.getManifest().version;
}
