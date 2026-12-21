import type { ProviderProfile } from "@duoflow/contracts";

export interface ProviderModelsResult {
  defaultModel?: string | undefined;
  models: string[];
  providerName?: string | undefined;
  source: "remote" | "configured";
  error?: string | undefined;
}

interface CacheEntry {
  expiresAt: number;
  models: string[];
}

const CACHE_TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 8_000;
const modelsCache = new Map<string, CacheEntry>();

function cacheKey(profile: ProviderProfile): string {
  return `${profile.id}:${profile.kind}:${profile.baseUrl}:${profile.apiKey ?? ""}`;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/u, "");
}

export function buildModelsEndpoint(profile: ProviderProfile): {
  url: string;
  headers: Record<string, string>;
} {
  const base = stripTrailingSlash(profile.baseUrl.trim());
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(profile.customHeaders ?? {}),
  };

  if (profile.kind === "anthropic") {
    const root = base.replace(/\/messages$/u, "");
    if (profile.apiKey) headers["x-api-key"] = profile.apiKey;
    if (!headers["anthropic-version"]) headers["anthropic-version"] = "2023-06-01";
    return { url: `${root}/models`, headers };
  }

  if (profile.kind === "gemini") {
    const root = base.replace(/\/models(?:\/.*)?$/u, "");
    if (profile.apiKey) headers["x-goog-api-key"] = profile.apiKey;
    return { url: `${root}/models`, headers };
  }

  // openai-compatible / openai-responses
  const root = base.replace(/\/(?:chat\/completions|responses)$/u, "");
  if (profile.apiKey && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${profile.apiKey}`;
  }
  return { url: `${root}/models`, headers };
}

export function parseModelsResponse(kind: ProviderProfile["kind"], payload: unknown): string[] {
  const rawItems: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
      ? Array.isArray((payload as { data?: unknown }).data)
        ? (payload as { data: unknown[] }).data
        : Array.isArray((payload as { models?: unknown }).models)
          ? (payload as { models: unknown[] }).models
          : []
      : [];

  const extracted: string[] = [];
  for (const item of rawItems) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) extracted.push(trimmed);
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    let id =
      typeof record.id === "string"
        ? record.id.trim()
        : typeof record.name === "string"
          ? record.name.trim()
          : "";
    if (!id) continue;
    if (kind === "gemini" && id.startsWith("models/")) {
      id = id.slice("models/".length);
    }
    if (id) extracted.push(id);
  }

  return Array.from(new Set(extracted));
}

export function clearProviderModelsCache(): void {
  modelsCache.clear();
}

const PROBE_MODEL_SENTINELS = new Set(["__duoflow_probe__", "probe-model"]);

function isRealModelId(value: string | undefined): value is string {
  const trimmed = value?.trim();
  return typeof trimmed === "string" && trimmed.length > 0 && !PROBE_MODEL_SENTINELS.has(trimmed);
}

export async function fetchProviderModels(
  activeProfile: ProviderProfile | undefined,
  allProfiles: readonly ProviderProfile[],
  options?: { refresh?: boolean; fetchImpl?: typeof fetch },
): Promise<ProviderModelsResult> {
  // When an effective profile is resolved (global or site-override), only fall back to
  // that profile's own configured model(s) so models from unrelated providers cannot be
  // offered and later rejected with HTTP 400 by the active endpoint.
  const configuredModels = Array.from(
    new Set(
      (activeProfile ? [activeProfile.model] : allProfiles.map((profile) => profile.model))
        .map((value) => value?.trim())
        .filter(isRealModelId),
    ),
  );
  const realActiveModel = isRealModelId(activeProfile?.model)
    ? activeProfile?.model.trim()
    : undefined;

  if (!activeProfile) {
    return {
      models: configuredModels,
      source: "configured",
    };
  }

  const key = cacheKey(activeProfile);
  const now = Date.now();
  if (!options?.refresh) {
    const cached = modelsCache.get(key);
    if (cached && cached.expiresAt > now) {
      return {
        ...(realActiveModel ? { defaultModel: realActiveModel } : {}),
        providerName: activeProfile.name,
        models: Array.from(
          new Set(
            [...(realActiveModel ? [realActiveModel] : []), ...cached.models].filter(isRealModelId),
          ),
        ),
        source: "remote",
      };
    }
  }

  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const { url, headers } = buildModelsEndpoint(activeProfile);
    const response = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload: unknown = await response.json();
    const remoteModels = parseModelsResponse(activeProfile.kind, payload).filter(isRealModelId);
    if (remoteModels.length === 0) {
      return {
        ...(realActiveModel ? { defaultModel: realActiveModel } : {}),
        providerName: activeProfile.name,
        models: configuredModels,
        source: "configured",
      };
    }
    modelsCache.set(key, {
      expiresAt: now + CACHE_TTL_MS,
      models: remoteModels,
    });
    return {
      ...(realActiveModel ? { defaultModel: realActiveModel } : {}),
      providerName: activeProfile.name,
      models: Array.from(
        new Set(
          [...(realActiveModel ? [realActiveModel] : []), ...remoteModels].filter(isRealModelId),
        ),
      ),
      source: "remote",
    };
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause ?? "");
    return {
      ...(realActiveModel ? { defaultModel: realActiveModel } : {}),
      providerName: activeProfile.name,
      models: configuredModels,
      source: "configured",
      error: detail || "Failed to fetch models",
    };
  } finally {
    clearTimeout(timer);
  }
}
