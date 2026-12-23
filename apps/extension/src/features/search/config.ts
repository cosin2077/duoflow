import type { ServiceSettings } from "@duoflow/contracts";
export type SearchSettings = ServiceSettings["search"];
export type ProviderId = SearchSettings["provider"];

export function searchKey(search: SearchSettings, id: ProviderId = search.provider) {
  return (
    (id === search.provider && search.apiKey.trim() ? search.apiKey : search.apiKeys?.[id]) ?? ""
  );
}

export function searchEndpoint(search: SearchSettings, id: ProviderId = search.provider) {
  return (search.endpoints?.[id] ?? (id === search.provider ? search.endpoint : "")).trim();
}

export function updateSearchApiKey(search: SearchSettings, apiKey: string): SearchSettings {
  return { ...search, apiKey, apiKeys: { ...search.apiKeys, [search.provider]: apiKey } };
}

export function setSearchEndpoint(search: SearchSettings, endpoint: string): SearchSettings {
  return { ...search, endpoint, endpoints: { ...search.endpoints, [search.provider]: endpoint } };
}

export function switchSearchProvider(search: SearchSettings, provider: ProviderId): SearchSettings {
  const current = search.provider;
  return {
    ...search,
    provider,
    apiKey: searchKey(search, provider),
    endpoint: searchEndpoint(search, provider),
    apiKeys: { ...search.apiKeys, [current]: searchKey(search) },
    endpoints: { ...search.endpoints, [current]: searchEndpoint(search) },
  };
}

export function mergeSearchSettings(
  current: SearchSettings,
  incoming: SearchSettings,
): SearchSettings {
  const apiKeys = { ...current.apiKeys };
  const endpoints = { ...current.endpoints };
  // Merge each credential with its own address. A keyless import must never
  // redirect a locally saved credential to a different host.
  apiKeys[current.provider] = searchKey(current);
  endpoints[current.provider] = searchEndpoint(current);
  for (const id of new Set<ProviderId>([
    incoming.provider,
    ...(Object.keys(incoming.apiKeys ?? {}) as ProviderId[]),
    ...(Object.keys(incoming.endpoints ?? {}) as ProviderId[]),
  ])) {
    const incomingKey = searchKey(incoming, id);
    if (incomingKey.trim()) {
      apiKeys[id] = incomingKey;
      endpoints[id] = searchEndpoint(incoming, id);
    } else if (!apiKeys[id] && searchEndpoint(incoming, id)) {
      endpoints[id] = searchEndpoint(incoming, id);
    }
  }
  for (const id of Object.keys(apiKeys) as ProviderId[]) if (!apiKeys[id]) delete apiKeys[id];
  for (const id of Object.keys(endpoints) as ProviderId[]) if (!endpoints[id]) delete endpoints[id];
  const provider = incoming.provider;
  const result = {
    ...current,
    ...incoming,
    apiKey: apiKeys[provider] ?? "",
    endpoint: endpoints[provider] ?? "",
  };
  if (current.apiKeys || incoming.apiKeys || current.provider !== provider)
    result.apiKeys = apiKeys;
  if (current.endpoints || incoming.endpoints || current.provider !== provider)
    result.endpoints = endpoints;
  return result;
}
