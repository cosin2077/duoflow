import {
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSiteOverride,
  ProviderSiteOverrideSchema,
  type SettingsSnapshot,
} from "@duoflow/contracts";
import { sameProviderOrigin } from "../../platform/storage/provider-secrets";
import { DUOFLOW_VERSION } from "../../version";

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
  const originChanged =
    override.baseUrl !== undefined && !sameProviderOrigin(override.baseUrl, profile.baseUrl);
  const candidate: Record<string, unknown> = {
    ...profile,
    ...(originChanged ? { apiKey: undefined, customHeaders: undefined } : {}),
    ...override,
  };
  if (candidate.apiKey === undefined || override.apiKey === "") delete candidate.apiKey;
  if (candidate.customHeaders === undefined) delete candidate.customHeaders;
  return ProviderProfileSchema.parse(candidate);
}

/**
 * Resolves the effective provider profile for a sub-agent run:
 * 1. If `requestedModel` matches a configured profile by id, name (case-insensitive),
 *    or default model (case-insensitive), use that profile (with its own baseUrl/apiKey/kind).
 * 2. Otherwise, if `requestedModel` is provided, override `model` on the site/active base profile.
 * 3. Otherwise, inherit `conversationModelOverride` if set on the parent conversation.
 */
export function resolveSubAgentProviderProfile(
  settings: SettingsSnapshot,
  site: string,
  options?: { requestedModel?: string; conversationModelOverride?: string },
): ProviderProfile | undefined {
  const baseProfile = findProviderForSite(settings, site);
  const requested = options?.requestedModel?.trim();
  if (requested) {
    const lower = requested.toLowerCase();
    const matchedProfile =
      settings.providers.profiles.find((profile) => profile.id === requested) ??
      settings.providers.profiles.find((profile) => profile.name.trim().toLowerCase() === lower) ??
      settings.providers.profiles.find((profile) => profile.model.trim().toLowerCase() === lower);
    if (matchedProfile) return matchedProfile;
    if (!baseProfile) return undefined;
    return ProviderProfileSchema.parse({ ...baseProfile, model: requested });
  }
  if (!baseProfile) return undefined;
  const inheritedModel = options?.conversationModelOverride?.trim();
  if (inheritedModel) {
    return ProviderProfileSchema.parse({ ...baseProfile, model: inheritedModel });
  }
  return baseProfile;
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
    nextOverride[key] = effectiveProfile[key] ?? (key === "customHeaders" ? {} : "");
  }
  return {
    profile: ProviderProfileSchema.parse(profile),
    override: ProviderSiteOverrideSchema.parse(nextOverride),
  };
}

export function extensionVersion(): string {
  if (typeof chrome === "undefined" || !chrome.runtime?.getManifest) return DUOFLOW_VERSION;
  return chrome.runtime.getManifest().version;
}
