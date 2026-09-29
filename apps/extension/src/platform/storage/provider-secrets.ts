import {
  ProviderProfileSchema,
  type ProviderSettings,
  ProviderSettingsSchema,
  ProviderSiteOverrideSchema,
} from "@web-assist/contracts";

export function withoutProviderSecrets(settings: ProviderSettings): ProviderSettings {
  const siteOverrides = Object.fromEntries(
    Object.entries(settings.siteOverrides).flatMap(([siteKey, override]) => {
      const { apiKey: _, customHeaders: __, ...portable } = override;
      return Object.keys(portable).length === 0
        ? []
        : [[siteKey, ProviderSiteOverrideSchema.parse(portable)]];
    }),
  );
  return ProviderSettingsSchema.parse({
    ...settings,
    profiles: settings.profiles.map(({ apiKey: _, customHeaders: __, ...profile }) =>
      ProviderProfileSchema.parse(profile),
    ),
    siteOverrides,
  });
}

export function preserveLocalProviderSecrets(
  incoming: ProviderSettings,
  current: ProviderSettings,
): ProviderSettings {
  const portable = withoutProviderSecrets(incoming);
  const siteKeys = new Set([
    ...Object.keys(portable.siteOverrides),
    ...Object.entries(current.siteOverrides).flatMap(([siteKey, override]) =>
      override.apiKey === undefined && override.customHeaders === undefined ? [] : [siteKey],
    ),
  ]);
  const siteOverrides = Object.fromEntries(
    [...siteKeys].flatMap((siteKey) => {
      const localApiKey = current.siteOverrides[siteKey]?.apiKey;
      const localHeaders = current.siteOverrides[siteKey]?.customHeaders;
      const restored = ProviderSiteOverrideSchema.parse({
        ...portable.siteOverrides[siteKey],
        ...(localApiKey === undefined ? {} : { apiKey: localApiKey }),
        ...(localHeaders === undefined ? {} : { customHeaders: localHeaders }),
      });
      return Object.keys(restored).length === 0 ? [] : [[siteKey, restored]];
    }),
  );
  return ProviderSettingsSchema.parse({
    ...portable,
    profiles: portable.profiles.map((profile) => {
      const local = current.profiles.find(({ id }) => id === profile.id);
      return ProviderProfileSchema.parse({
        ...profile,
        ...(local?.apiKey === undefined ? {} : { apiKey: local.apiKey }),
        ...(local?.customHeaders === undefined ? {} : { customHeaders: local.customHeaders }),
      });
    }),
    siteOverrides,
  });
}
