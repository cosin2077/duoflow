import {
  type CapabilitySettings,
  CapabilitySettingsSchema,
  ProviderProfileSchema,
  type ProviderSettings,
  ProviderSettingsSchema,
  ProviderSiteOverrideSchema,
  type ServiceSettings,
  ServiceSettingsSchema,
} from "@duoflow/contracts";
import { searchEndpoint, searchKey } from "../../features/search/config";

type SearchSettings = ServiceSettings["search"];
type SearchProviderId = SearchSettings["provider"];

export function providerBaseOrigin(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    return new URL(baseUrl.trim()).origin.toLowerCase();
  } catch {
    return undefined;
  }
}

export function sameProviderOrigin(a: string | undefined, b: string | undefined): boolean {
  const originA = providerBaseOrigin(a);
  const originB = providerBaseOrigin(b);
  return originA !== undefined && originA === originB;
}

function sameOptionalEndpointOrigin(a: string | undefined, b: string | undefined): boolean {
  const trimmedA = a?.trim() ?? "";
  const trimmedB = b?.trim() ?? "";
  if (!trimmedA && !trimmedB) return true;
  return sameProviderOrigin(trimmedA, trimmedB);
}

export function withoutCapabilitySecrets(capabilities: CapabilitySettings): CapabilitySettings {
  if (!capabilities.visionStream?.duplexModel) return capabilities;
  return CapabilitySettingsSchema.parse({
    ...capabilities,
    visionStream: {
      ...capabilities.visionStream,
      duplexModel: {
        ...capabilities.visionStream.duplexModel,
        apiKey: "",
      },
    },
  });
}

export function preserveLocalCapabilitySecrets(
  incoming: CapabilitySettings,
  current: CapabilitySettings,
): CapabilitySettings {
  const sanitized = withoutCapabilitySecrets(incoming);
  const incomingDuplex = sanitized.visionStream?.duplexModel;
  const currentDuplex = current.visionStream?.duplexModel;
  if (!incomingDuplex) return sanitized;
  const allowLocalSecret =
    Boolean(currentDuplex?.apiKey) &&
    sameOptionalEndpointOrigin(incomingDuplex.baseUrl, currentDuplex?.baseUrl);
  return CapabilitySettingsSchema.parse({
    ...sanitized,
    visionStream: {
      ...sanitized.visionStream,
      duplexModel: {
        ...incomingDuplex,
        apiKey: allowLocalSecret ? (currentDuplex?.apiKey ?? "") : "",
      },
    },
  });
}

export function mergeCapabilities(
  current: CapabilitySettings,
  incoming: CapabilitySettings,
  options: { preserveLocalSecretsOnly?: boolean } = {},
): CapabilitySettings {
  const currentVision = current.visionStream;
  const incomingVision = incoming.visionStream;
  if (!currentVision && !incomingVision) {
    return CapabilitySettingsSchema.parse({ ...current, ...incoming });
  }
  if (!incomingVision) {
    return CapabilitySettingsSchema.parse({
      ...current,
      ...incoming,
      visionStream: currentVision,
    });
  }
  const currentDuplex = currentVision?.duplexModel;
  const incomingDuplex = incomingVision.duplexModel;
  let mergedDuplex = currentDuplex;
  if (incomingDuplex) {
    const incomingApiKey = options.preserveLocalSecretsOnly ? "" : incomingDuplex.apiKey;
    const allowLocalSecret =
      Boolean(currentDuplex?.apiKey) &&
      sameOptionalEndpointOrigin(incomingDuplex.baseUrl, currentDuplex?.baseUrl);
    mergedDuplex = {
      ...currentDuplex,
      ...incomingDuplex,
      apiKey: incomingApiKey || (allowLocalSecret ? (currentDuplex?.apiKey ?? "") : ""),
    };
  }
  return CapabilitySettingsSchema.parse({
    ...current,
    ...incoming,
    visionStream: {
      ...currentVision,
      ...incomingVision,
      ...(mergedDuplex === undefined ? {} : { duplexModel: mergedDuplex }),
    },
  });
}

export function withoutSearchSecrets(
  search: SearchSettings,
  options: { includeEmptyApiKeys?: boolean } = {},
): SearchSettings {
  return ServiceSettingsSchema.shape.search.parse({
    provider: search.provider,
    apiKey: "",
    endpoint: search.endpoint,
    ...(search.fallbackEnabled === undefined ? {} : { fallbackEnabled: search.fallbackEnabled }),
    ...(search.fallbackProviders === undefined
      ? {}
      : { fallbackProviders: [...search.fallbackProviders] }),
    ...(search.endpoints === undefined ? {} : { endpoints: { ...search.endpoints } }),
    ...(options.includeEmptyApiKeys ? { apiKeys: {} } : {}),
  });
}

export function preserveLocalSearchSecrets(
  incoming: SearchSettings,
  current: SearchSettings,
): SearchSettings {
  const sanitized = withoutSearchSecrets(incoming);
  const apiKeys: Partial<Record<SearchProviderId, string | undefined>> = { ...current.apiKeys };
  const endpoints: Partial<Record<SearchProviderId, string | undefined>> = { ...current.endpoints };
  const currentActiveKey = searchKey(current);
  const currentActiveEndpoint = searchEndpoint(current);
  if (currentActiveKey) apiKeys[current.provider] = currentActiveKey;
  if (currentActiveEndpoint) endpoints[current.provider] = currentActiveEndpoint;

  // Allow non-secret custom endpoints from incoming ONLY for providers that do
  // not hold a local API key, so an untrusted/keyless import can never redirect
  // a locally saved credential to another host.
  for (const id of new Set<SearchProviderId>([
    sanitized.provider,
    ...(Object.keys(sanitized.endpoints ?? {}) as SearchProviderId[]),
  ])) {
    const incomingEndpoint = searchEndpoint(sanitized, id);
    if (!apiKeys[id]?.trim() && incomingEndpoint) {
      endpoints[id] = incomingEndpoint;
    }
  }
  for (const id of Object.keys(apiKeys) as SearchProviderId[]) {
    if (!apiKeys[id]?.trim()) delete apiKeys[id];
  }
  for (const id of Object.keys(endpoints) as SearchProviderId[]) {
    if (!endpoints[id]?.trim()) delete endpoints[id];
  }

  const provider = sanitized.provider;
  const fallbackEnabled =
    sanitized.fallbackEnabled !== undefined ? sanitized.fallbackEnabled : current.fallbackEnabled;
  const fallbackProviders =
    sanitized.fallbackProviders !== undefined
      ? sanitized.fallbackProviders
      : current.fallbackProviders;

  return ServiceSettingsSchema.shape.search.parse({
    provider,
    apiKey: apiKeys[provider] ?? "",
    endpoint: endpoints[provider] ?? "",
    ...(fallbackEnabled === undefined ? {} : { fallbackEnabled }),
    ...(fallbackProviders === undefined ? {} : { fallbackProviders }),
    ...(Object.keys(apiKeys).length > 0 ? { apiKeys } : {}),
    ...(Object.keys(endpoints).length > 0 ? { endpoints } : {}),
  });
}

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
      const incomingOverride = portable.siteOverrides[siteKey];
      const currentOverride = current.siteOverrides[siteKey];
      const allowLocalSecrets =
        incomingOverride?.baseUrl === undefined ||
        sameProviderOrigin(incomingOverride.baseUrl, currentOverride?.baseUrl);
      const localApiKey = allowLocalSecrets ? currentOverride?.apiKey : undefined;
      const incomingApiKey = options.includeIncomingSiteApiKeys
        ? incomingSiteApiKeys[siteKey]
        : undefined;
      const localHeaders = allowLocalSecrets ? currentOverride?.customHeaders : undefined;
      const restored = ProviderSiteOverrideSchema.parse({
        ...incomingOverride,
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
      const allowLocalSecrets = sameProviderOrigin(profile.baseUrl, local?.baseUrl);
      return ProviderProfileSchema.parse({
        ...profile,
        ...(allowLocalSecrets && local?.apiKey !== undefined ? { apiKey: local.apiKey } : {}),
        ...(allowLocalSecrets && local?.customHeaders !== undefined
          ? { customHeaders: local.customHeaders }
          : {}),
      });
    }),
    siteOverrides,
  });
}
