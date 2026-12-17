import type { ProviderProfile, VisionStreamSettings } from "@duoflow/contracts";
import { GEMINI_LIVE_1_MODEL } from "@opendive/stream/gemini";
import {
  type DuplexVisionConfigValidation,
  validateDuplexVisionConfig,
} from "@opendive/stream/sidecar";

export interface ResolvedDuplexVisionCredentials {
  origin: "standalone" | "profile" | "active-profile" | "none";
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  profileId?: string;
  profileName?: string;
}

/**
 * Resolve effective Google Gemini credentials for OpenDive's Duplex Video Stream Model
 * without requiring the user to switch their primary chat model.
 *
 * Resolution priority:
 * 1. Explicit `duplexModel.source === "profile"` -> referenced Gemini provider profile (or first Gemini profile with key)
 * 2. Explicit `duplexModel.source === "standalone"` -> dedicated Gemini API key & optional baseUrl
 * 3. Optional `fallbackProfile` (used by Lane-2 `live-runner` for backward compatibility when `duplexModel` is unset)
 */
export function resolveDuplexVisionCredentials(
  config: VisionStreamSettings,
  profiles?: readonly ProviderProfile[],
  fallbackProfile?: ProviderProfile,
): ResolvedDuplexVisionCredentials {
  const duplex = config.duplexModel;
  const preferredModel = duplex?.model?.trim() || GEMINI_LIVE_1_MODEL;

  if (duplex?.source === "profile") {
    const requestedId = duplex.profileId?.trim();
    const matched = requestedId
      ? profiles?.find((profile) => profile.id === requestedId)
      : profiles?.find((profile) => profile.kind === "gemini" && Boolean(profile.apiKey?.trim()));
    if (matched) {
      return {
        origin: "profile",
        provider: matched.kind,
        apiKey: matched.apiKey?.trim() ?? "",
        baseUrl: matched.baseUrl?.trim() ?? "",
        model: preferredModel,
        profileId: matched.id,
        profileName: matched.name,
      };
    }
    return {
      origin: "profile",
      provider: "gemini",
      apiKey: "",
      baseUrl: "",
      model: preferredModel,
      ...(requestedId ? { profileId: requestedId } : {}),
    };
  }

  if (duplex && duplex.apiKey.trim().length > 0) {
    return {
      origin: "standalone",
      provider: "gemini",
      apiKey: duplex.apiKey.trim(),
      baseUrl: duplex.baseUrl?.trim() ?? "",
      model: preferredModel,
    };
  }

  if (fallbackProfile && fallbackProfile.kind === "gemini" && fallbackProfile.apiKey?.trim()) {
    return {
      origin: "active-profile",
      provider: fallbackProfile.kind,
      apiKey: fallbackProfile.apiKey.trim(),
      baseUrl: fallbackProfile.baseUrl?.trim() ?? "",
      model: duplex?.model?.trim() || fallbackProfile.model,
      profileId: fallbackProfile.id,
      profileName: fallbackProfile.name,
    };
  }

  return {
    origin: "none",
    provider: "gemini",
    apiKey: "",
    baseUrl: duplex?.baseUrl?.trim() ?? "",
    model: preferredModel,
  };
}

export function validateDuoFlowDuplexVision(
  config: VisionStreamSettings,
  profiles?: readonly ProviderProfile[],
  options?: {
    fallbackProfile?: ProviderProfile;
    requiresTextQueries?: boolean;
  },
): {
  resolved: ResolvedDuplexVisionCredentials;
  validation: DuplexVisionConfigValidation;
} {
  const resolved = resolveDuplexVisionCredentials(config, profiles, options?.fallbackProfile);
  const validation = validateDuplexVisionConfig({
    provider: resolved.provider,
    apiKey: resolved.apiKey,
    model: resolved.model,
    requiresTextQueries: options?.requiresTextQueries ?? true,
  });
  return { resolved, validation };
}
