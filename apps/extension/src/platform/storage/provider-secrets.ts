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
  options: { includeIncomingSiteApiKeys?: boolean } = {},
): ProviderSettings {
  const portable = withoutProviderSecrets(incoming);
  const incomingSiteApiKeys = options.includeIncomingSiteApiKeys
    ? Object.fromEntries(
        Object.entries(incoming.siteOverrides).flatMap(([siteKey, override]) =>
          Object.hasOwn(override, "apiKey") ? [[siteKey, override.apiKey]] : [],
        ),
      )
    : {};
  const siteKeys = new Set([
    ...Object.keys(portable.siteOverrides),
    ...Object.keys(incomingSiteApiKeys),
    ...Object.entries(current.siteOverrides).flatMap(([siteKey, override]) =>
      override.apiKey === undefined && override.customHeaders === undefined ? [] : [siteKey],
    ),
  ]);
  const siteOverrides = Object.fromEntries(
    [...siteKeys].flatMap((siteKey) => {
      const localApiKey = current.siteOverrides[siteKey]?.apiKey;
      const incomingApiKey = options.includeIncomingSiteApiKeys
        ? incomingSiteApiKeys[siteKey]
        : undefined;
      const localHeaders = current.siteOverrides[siteKey]?.customHeaders;
      const restored = ProviderSiteOverrideSchema.parse({
        ...portable.siteOverrides[siteKey],
        ...(incomingApiKey === undefined && localApiKey === undefined
          ? {}
          : { apiKey: incomingApiKey ?? localApiKey }),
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
