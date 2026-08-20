import {
  AnthropicProvider,
  GeminiProvider,
  type ModelProvider,
  OpenAiCompatibleProvider,
} from "@web-assist/agent-core";
import {
  domainError,
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSettings,
  ProviderSettingsSchema,
} from "@web-assist/contracts";

export function requireActiveProviderProfile(input: ProviderSettings): ProviderProfile {
  const settings = ProviderSettingsSchema.parse(input);
  if (!settings.activeProfileId) {
    throw domainError("INVALID_CONFIGURATION", "No active provider is configured");
  }
  const profile = settings.profiles.find(({ id }) => id === settings.activeProfileId);
  if (!profile) throw domainError("INVALID_CONFIGURATION", "The active provider does not exist");
  return profile;
}

export function createModelProvider(input: ProviderProfile): ModelProvider {
  const profile = ProviderProfileSchema.parse(input);
  switch (profile.kind) {
    case "openai-compatible":
      return new OpenAiCompatibleProvider(profile);
    case "anthropic":
      return new AnthropicProvider(profile);
    case "gemini":
      return new GeminiProvider(profile);
  }
}
