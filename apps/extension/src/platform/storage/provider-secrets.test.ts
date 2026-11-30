import { ProviderProfileSchema, ProviderSettingsSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { preserveLocalProviderSecrets, withoutProviderSecrets } from "./provider-secrets";

describe("provider secret portability", () => {
  it("keeps global and site LLM header values local while preserving them on restore", () => {
    const current = ProviderSettingsSchema.parse({
      profiles: [
        ProviderProfileSchema.parse({
          id: "primary",
          name: "Main",
          kind: "openai-compatible",
          baseUrl: "https://provider.example/v1",
          model: "main",
          customHeaders: { "x-provider-token": "global-header-secret" },
        }),
      ],
      activeProfileId: "primary",
      siteOverrides: {
        "docs.example.test": {
          customHeaders: { "x-site-token": "site-header-secret" },
        },
      },
    });
    const portable = withoutProviderSecrets(current);

    expect(portable.profiles[0]).not.toHaveProperty("customHeaders");
    expect(portable.siteOverrides).toEqual({});
    expect(JSON.stringify(portable)).not.toContain("global-header-secret");
    expect(JSON.stringify(portable)).not.toContain("site-header-secret");
    expect(preserveLocalProviderSecrets(portable, current)).toEqual(current);
  });

  it("drops local apiKey and customHeaders when a profile changes origin", () => {
    const current = ProviderSettingsSchema.parse({
      profiles: [
        ProviderProfileSchema.parse({
          id: "primary",
          name: "Main",
          kind: "openai-compatible",
          baseUrl: "https://provider-a.example/v1",
          model: "main",
          apiKey: "sk-provider-a",
          customHeaders: { "x-secret": "hdr-a" },
        }),
      ],
      activeProfileId: "primary",
    });
    const incoming = ProviderSettingsSchema.parse({
      profiles: [
        ProviderProfileSchema.parse({
          id: "primary",
          name: "Main",
          kind: "openai-compatible",
          baseUrl: "https://provider-b.example/v1",
          model: "main",
        }),
      ],
      activeProfileId: "primary",
    });

    const restored = preserveLocalProviderSecrets(incoming, current);
    expect(restored.profiles[0]?.apiKey).toBeUndefined();
    expect(restored.profiles[0]?.customHeaders).toBeUndefined();
  });
});
