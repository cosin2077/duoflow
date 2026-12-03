import { ProviderProfileSchema, SettingsSnapshotSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { findProviderForSite, resolveSubAgentProviderProfile } from "./model";

const globalProfile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://global-provider.example/v1",
  apiKey: "global-secret",
  model: "global-model",
  translationModel: "global-translate",
  visionModel: "global-vision",
});

describe("site provider settings", () => {
  it("overrides only configured fields for the target HTTP hostname", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [globalProfile],
        activeProfileId: globalProfile.id,
        siteOverrides: {
          "docs.example.com": {
            model: "site-model",
            visionModel: "site-vision",
          },
        },
      },
    });

    expect(findProviderForSite(settings, "https://docs.example.com/guide")).toEqual({
      ...globalProfile,
      model: "site-model",
      visionModel: "site-vision",
    });
    expect(findProviderForSite(settings, "https://other.example.com/")).toEqual(globalProfile);
  });

  it("treats an empty site API key as an intentional local credential clear", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [globalProfile],
        activeProfileId: globalProfile.id,
        siteOverrides: { "docs.example.com": { apiKey: "" } },
      },
    });

    expect(findProviderForSite(settings, "https://docs.example.com/")).not.toHaveProperty("apiKey");
  });

  it("does not apply web-site overrides to protected browser pages", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [globalProfile],
        activeProfileId: globalProfile.id,
        siteOverrides: { "docs.example.com": { model: "site-model" } },
      },
    });

    expect(findProviderForSite(settings, "chrome://extensions")).toEqual(globalProfile);
  });

  it("keeps provider overrides isolated between ports on the same hostname", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [globalProfile],
        activeProfileId: globalProfile.id,
        siteOverrides: {
          "docs.example.com:8443": { model: "site-model-8443" },
          "docs.example.com:9443": { model: "site-model-9443" },
        },
      },
    });

    expect(findProviderForSite(settings, "https://docs.example.com:8443/guide")?.model).toBe(
      "site-model-8443",
    );
    expect(findProviderForSite(settings, "https://docs.example.com:9443/guide")?.model).toBe(
      "site-model-9443",
    );
    expect(findProviderForSite(settings, "https://docs.example.com/guide")?.model).toBe(
      "global-model",
    );
  });

  it("resolves sub-agent model by profile name, model ID override, or parent conversation override", () => {
    const claudeProfile = ProviderProfileSchema.parse({
      id: "claude-prof",
      name: "Claude Sonnet",
      kind: "anthropic",
      baseUrl: "https://anthropic.example/v1",
      apiKey: "claude-secret",
      model: "claude-sonnet-4-6",
      translationModel: "claude-sonnet-4-6",
      visionModel: "claude-sonnet-4-6",
    });
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [globalProfile, claudeProfile],
        activeProfileId: globalProfile.id,
        siteOverrides: {},
      },
    });

    // Matching a configured profile by name selects that profile's endpoint and credentials.
    expect(
      resolveSubAgentProviderProfile(settings, "https://docs.example.com", {
        requestedModel: "claude sonnet",
      }),
    ).toEqual(claudeProfile);

    // Matching by model ID on another profile also selects that profile.
    expect(
      resolveSubAgentProviderProfile(settings, "https://docs.example.com", {
        requestedModel: "claude-sonnet-4-6",
      }),
    ).toEqual(claudeProfile);

    // An arbitrary model ID overrides `model` on the active/site profile.
    expect(
      resolveSubAgentProviderProfile(settings, "https://docs.example.com", {
        requestedModel: "gpt-5.4-mini",
      }),
    ).toMatchObject({ id: "primary", baseUrl: globalProfile.baseUrl, model: "gpt-5.4-mini" });

    // Omitting requestedModel inherits the parent conversation's modelOverride.
    expect(
      resolveSubAgentProviderProfile(settings, "https://docs.example.com", {
        conversationModelOverride: "o3-mini",
      }),
    ).toMatchObject({ id: "primary", model: "o3-mini" });
  });
});
