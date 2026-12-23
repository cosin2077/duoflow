import { PRODUCT_NAME } from "@duoflow/brand";
import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  domainError,
  ExtensionSettingsSchema,
  type ProviderProfile,
  type ProviderSiteConfiguration,
  ServiceSettingsSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  ShortcutSettingsSchema,
} from "@duoflow/contracts";
import { LOCALE_PREFERENCES } from "@duoflow/i18n";
import { z } from "zod";
import { AnySearchProvider, parseAnySearchKeys } from "../search/anysearch";
import {
  searchKey as rawSearchKeyForProvider,
  searchEndpoint,
  setSearchEndpoint,
  switchSearchProvider,
} from "../search/config";
import { recordHealth } from "../search/router";
import {
  ConfigurableWebSearch,
  WEB_SEARCH_PROVIDERS,
  type WebSearchProviderId,
} from "../search/web-search";
import { settingsSiteKey } from "../settings/model";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const AgentConfigActionSchema = z.enum(["get", "probe", "set", "rollback"]);
const AgentConfigScopeSchema = z.enum(["site", "global"]);
const ProbeTargetSchema = z.enum(["search"]);
const SearchProviderSchema = z.enum(WEB_SEARCH_PROVIDERS);
const KEY_FINGERPRINT_RE = /^k_[0-9a-f]{8}$/u;
const AgentConfigInputSchema = z
  .object({
    action: AgentConfigActionSchema,
    scope: AgentConfigScopeSchema.default("site"),
    target: ProbeTargetSchema.optional(),
    searchProvider: SearchProviderSchema.optional(),
    changes: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const SITE_KEYS = new Set([
  "model",
  "xlateModel",
  "visionModel",
  "customSystemPrompt",
  "holdToExplainEnabled",
]);
const SAFE_KEYS = new Set([
  "uiLocale",
  "fabEnabled",
  "selectionToolbarEnabled",
  "attachActivePageByDefault",
  "runningSendMode",
  "model",
  "xlateModel",
  "visionModel",
  "contextWindow",
  "maxOutputTokens",
  "compactTimeoutSec",
  "conversationExportFormat",
  "conversationExportIncludeExecution",
  "conversationExportIncludeAttachments",
  "maxTurns",
  "maxConversations",
  "historyDisplayMode",
  "settingsDensity",
  "executionMode",
  "defaultConversationExecutionMode",
  "fullAccessEnabled",
  "customSystemPrompt",
  "domToolsEnabled",
  "showUsageStats",
  "agentOperationPointerEnabled",
  "crossTabAutoRun",
  "autoSteering",
  "autoSteeringModel",
  "autoSteerModel",
  "autoSteeringMax",
  "autoSteerMax",
  "autoSteerOnComplete",
  "autoSteerPrompt",
  "reasoningBankEnabled",
  "desktopNotifications",
  "notificationSound",
  "autoTabGroup",
  "defaultStorageProvider",
  "archiveBackupProvider",
  "archiveAutoBackup",
  "holdToExplainEnabled",
  "hlColor",
  "noteColor",
  "hlEngine",
  "shotMode",
  "searchProvider",
  "searchEndpoint",
  "pruneAnySearchKeyFingerprints",
  "pruneAnySearchKeyIndices",
]);

const CONFIG_STRING_KEYS = new Set([
  "model",
  "xlateModel",
  "visionModel",
  "autoSteeringModel",
  "autoSteerModel",
  "autoSteerPrompt",
  "customSystemPrompt",
  "searchEndpoint",
]);
const CONFIG_STRING_ARRAY_KEYS = new Set(["pruneAnySearchKeyFingerprints"]);
const CONFIG_INT_ARRAY_KEYS = new Set(["pruneAnySearchKeyIndices"]);
const CONFIG_NUMBER_LIMITS: Record<string, [number, number]> = {
  contextWindow: [16384, 8000000],
  maxOutputTokens: [1, 1000000],
  compactTimeoutSec: [10, 3600],
  maxTurns: [1, 10000],
  maxConversations: [1, 100000],
  autoSteeringMax: [0, 20],
  autoSteerMax: [0, 20],
};
const CONFIG_ENUM_VALUES: Record<string, readonly string[]> = {
  uiLocale: LOCALE_PREFERENCES,
  runningSendMode: ["queue", "steer"],
  historyDisplayMode: ["context", "full"],
  conversationExportFormat: ["json", "markdown", "html"],
  settingsDensity: ["compact", "medium", "spacious"],
  executionMode: ["guarded", "read_only", "autonomous"],
  defaultConversationExecutionMode: ["inherit", "guarded", "read_only", "autonomous"],
  defaultStorageProvider: ["", "drive", "server"],
  archiveBackupProvider: ["", "drive", "server"],
  hlColor: ["yellow", "green", "blue", "pink"],
  noteColor: ["yellow", "green", "blue", "pink"],
  hlEngine: ["mark", "highlight"],
  shotMode: ["page", "screen"],
  searchProvider: WEB_SEARCH_PROVIDERS,
};
const configStringLimit = (key: string) =>
  key === "customSystemPrompt"
    ? 12000
    : key === "autoSteerPrompt"
      ? 4000
      : key === "searchEndpoint"
        ? 2000
        : 200;
const CONFIG_CHANGE_PARAMETERS = {
  type: "object",
  properties: Object.fromEntries(
    [...SAFE_KEYS].map((key) => [
      key,
      CONFIG_STRING_KEYS.has(key)
        ? { type: "string", maxLength: configStringLimit(key) }
        : CONFIG_STRING_ARRAY_KEYS.has(key)
          ? {
              type: "array",
              items: { type: "string", pattern: "^k_[0-9a-f]{8}$" },
              minItems: 1,
              maxItems: 100,
              description: "要剔除的 AnySearch Key 指纹列表（来自 action=get 或 action=probe）",
            }
          : CONFIG_INT_ARRAY_KEYS.has(key)
            ? {
                type: "array",
                items: { type: "integer", minimum: 1, maximum: 500 },
                minItems: 1,
                maxItems: 100,
                description:
                  "要剔除的 AnySearch Key 1-based 序号列表（来自 action=get 或 action=probe）",
              }
            : CONFIG_NUMBER_LIMITS[key]
              ? {
                  type: "integer",
                  minimum: CONFIG_NUMBER_LIMITS[key][0],
                  maximum: CONFIG_NUMBER_LIMITS[key][1],
                }
              : CONFIG_ENUM_VALUES[key]
                ? { type: "string", enum: [...CONFIG_ENUM_VALUES[key]] }
                : { type: "boolean" },
    ]),
  ),
  additionalProperties: false,
};

export interface AgentConfigSettingsAdapter {
  load(): Promise<SettingsSnapshot>;
  fetch?: typeof fetch;
  saveProvider(
    profile: ProviderProfile,
    siteConfiguration?: ProviderSiteConfiguration,
  ): Promise<SettingsSnapshot>;
  saveAgent(settings: SettingsSnapshot["agent"]): Promise<SettingsSnapshot>;
  saveCapabilities(settings: SettingsSnapshot["capabilities"]): Promise<SettingsSnapshot>;
  saveExtensions(settings: SettingsSnapshot["extensions"]): Promise<SettingsSnapshot>;
  saveServices(settings: SettingsSnapshot["services"]): Promise<SettingsSnapshot>;
  saveShortcuts?(settings: SettingsSnapshot["shortcuts"]): Promise<SettingsSnapshot>;
  updateSnapshot?(
    update: (current: SettingsSnapshot) => SettingsSnapshot | Promise<SettingsSnapshot>,
    beforeCommit?: () => Promise<void>,
  ): Promise<SettingsSnapshot>;
}

function siteKeyFor(site: string): string | undefined {
  return settingsSiteKey(site) ?? (site.trim() || undefined);
}

function keyFingerprint(rawKey: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < rawKey.length; i += 1) {
    hash ^= rawKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `k_${hash.toString(16).padStart(8, "0")}`;
}

function maskSearchKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length >= 12) return `${trimmed.slice(0, 3)}…${trimmed.slice(-4)}`;
  return "***";
}

function safeOrigin(rawUrl: string | undefined): string {
  if (!rawUrl?.trim()) return "";
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

function sanitizeEndpoint(rawUrl: string | undefined): string {
  if (!rawUrl?.trim()) return "";
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return "";
  }
}

function anySearchKeyMetadata(search: SettingsSnapshot["services"]["search"]) {
  const parsed = parseAnySearchKeys(rawSearchKeyForProvider(search, "anysearch"));
  return {
    keys: parsed.keys,
    duplicateCount: parsed.duplicateCount,
    items: parsed.keys.map((key, idx) => ({
      index: idx + 1,
      fingerprint: keyFingerprint(key),
      masked: maskSearchKey(key),
    })),
  };
}

function buildServicesSummary(snapshot: SettingsSnapshot) {
  const { search, server, companion, archive } = snapshot.services;
  const anysearch = anySearchKeyMetadata(search);
  return {
    search: {
      provider: search.provider,
      endpoint: sanitizeEndpoint(searchEndpoint(search, search.provider)),
      fallbackProviders: search.fallbackEnabled ? (search.fallbackProviders ?? []) : [],
      providers: {
        anysearch: {
          configured: anysearch.keys.length > 0,
          keyCount: anysearch.keys.length,
          duplicateCount: anysearch.duplicateCount,
          keys: anysearch.items,
        },
        tavily: { configured: Boolean(rawSearchKeyForProvider(search, "tavily").trim()) },
        brave: { configured: Boolean(rawSearchKeyForProvider(search, "brave").trim()) },
        deepseek: { configured: Boolean(rawSearchKeyForProvider(search, "deepseek").trim()) },
        searxng: {
          configured: Boolean(searchEndpoint(search, "searxng")),
          hasApiKey: Boolean(rawSearchKeyForProvider(search, "searxng").trim()),
        },
      },
    },
    providers: {
      activeProfileId: snapshot.providers.activeProfileId,
      profiles: snapshot.providers.profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        kind: profile.kind,
        model: profile.model,
        baseUrlHost: safeOrigin(profile.baseUrl),
        hasApiKey: Boolean(profile.apiKey?.trim()),
      })),
    },
    server: {
      configured: Boolean(server.url.trim()),
      ...(safeOrigin(server.url) ? { host: safeOrigin(server.url) } : {}),
      authMode: server.authMode,
      defaultStorageProvider: server.defaultStorageProvider ?? "",
    },
    companion: {
      hostName: companion.hostName,
      enabled: snapshot.permissions.companion.enabled,
    },
    archive: {
      backupProvider: archive.backupProvider,
      autoBackup: archive.autoBackup,
    },
  };
}

function combineProbeSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!parent) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([parent, timeoutSignal]);
  }
  const controller = new AbortController();
  const abortFrom = (source: AbortSignal) => {
    if (!controller.signal.aborted) controller.abort(source.reason);
  };
  if (parent.aborted) {
    abortFrom(parent);
    return controller.signal;
  }
  parent.addEventListener("abort", () => abortFrom(parent), { once: true });
  timeoutSignal.addEventListener("abort", () => abortFrom(timeoutSignal), { once: true });
  return controller.signal;
}

function extractErrorDetails(error: unknown): {
  httpStatus?: number;
  failureKind?: string;
  message: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  if (error && typeof error === "object" && "details" in error) {
    const details = (error as { details?: unknown }).details;
    if (details && typeof details === "object") {
      const record = details as Record<string, unknown>;
      const httpStatus = typeof record.httpStatus === "number" ? record.httpStatus : undefined;
      const rawKind =
        typeof record.lastFailure === "string"
          ? record.lastFailure
          : typeof record.failureKind === "string"
            ? record.failureKind
            : undefined;
      return {
        ...(httpStatus === undefined ? {} : { httpStatus }),
        ...(rawKind ? { failureKind: rawKind } : {}),
        message,
      };
    }
  }
  return { message };
}

async function probeSearchService(
  snapshot: SettingsSnapshot,
  requestedProvider: WebSearchProviderId | undefined,
  fetchImpl: typeof fetch | undefined,
  signal: AbortSignal | undefined,
): Promise<Record<string, unknown>> {
  const search = snapshot.services.search;
  const provider: WebSearchProviderId = requestedProvider ?? search.provider;
  const effectiveFetch = fetchImpl ?? ((input, init) => fetch(input, init));

  if (provider === "anysearch") {
    const meta = anySearchKeyMetadata(search);
    if (meta.keys.length === 0) {
      const started = performance.now();
      try {
        const res = await new AnySearchProvider({ fetch: effectiveFetch }).test(
          combineProbeSignal(signal, 12_000),
        );
        return {
          ok: true,
          action: "probe",
          target: "search",
          provider: "anysearch",
          mode: "mcp-anonymous",
          totalKeys: 0,
          healthy: true,
          latencyMs: res.latencyMs,
        };
      } catch (error) {
        if (signal?.aborted) throw error;
        const info = extractErrorDetails(error);
        return {
          ok: true,
          action: "probe",
          target: "search",
          provider: "anysearch",
          mode: "mcp-anonymous",
          totalKeys: 0,
          healthy: false,
          latencyMs: Math.round(performance.now() - started),
          ...info,
        };
      }
    }

    const CONCURRENCY = 4;
    const results: Array<{
      index: number;
      fingerprint: string;
      masked: string;
      ok: boolean;
      latencyMs: number;
      httpStatus?: number;
      failureKind?: string;
      error?: string;
    }> = new Array(meta.keys.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < meta.keys.length) {
        signal?.throwIfAborted();
        const idx = cursor;
        cursor += 1;
        const key = meta.keys[idx];
        const item = meta.items[idx];
        if (!key || !item) continue;
        const started = performance.now();
        try {
          const tested = await new AnySearchProvider({ apiKey: key, fetch: effectiveFetch }).test(
            combineProbeSignal(signal, 12_000),
          );
          results[idx] = {
            index: item.index,
            fingerprint: item.fingerprint,
            masked: item.masked,
            ok: true,
            latencyMs: tested.latencyMs,
          };
        } catch (error) {
          if (signal?.aborted) throw error;
          const info = extractErrorDetails(error);
          const timedOut =
            error instanceof DOMException &&
            (error.name === "TimeoutError" || error.name === "AbortError");
          results[idx] = {
            index: item.index,
            fingerprint: item.fingerprint,
            masked: item.masked,
            ok: false,
            latencyMs: Math.round(performance.now() - started),
            ...(info.httpStatus === undefined ? {} : { httpStatus: info.httpStatus }),
            failureKind: timedOut ? "timeout" : (info.failureKind ?? "provider-error"),
            error: timedOut ? "探活超时（12s）" : info.message,
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, meta.keys.length) }, worker));

    const healthyCount = results.filter((item) => item.ok).length;
    const unhealthy = results.filter((item) => !item.ok);
    const invalidKeys = unhealthy.filter((item) => item.failureKind === "invalid-key");
    const rateLimited = unhealthy.filter((item) => item.failureKind === "rate-limit");
    return {
      ok: true,
      action: "probe",
      target: "search",
      provider: "anysearch",
      mode: "api-keys",
      totalKeys: results.length,
      healthyCount,
      unhealthyCount: unhealthy.length,
      invalidKeyCount: invalidKeys.length,
      rateLimitedCount: rateLimited.length,
      keys: results,
      suggestedPruneFingerprints: invalidKeys.map((item) => item.fingerprint),
      allFailedFingerprints: unhealthy.map((item) => item.fingerprint),
      ...(unhealthy.length > 0
        ? {
            hint: "如需剔除不可用的 Key，请调用 manage_agent_config({ action: 'set', scope: 'global', changes: { pruneAnySearchKeyFingerprints: [...] } })，写入需用户审批且支持 rollback 恢复。",
          }
        : {}),
    };
  }

  const apiKey = rawSearchKeyForProvider(search, provider);
  const endpoint = searchEndpoint(search, provider);
  const started = performance.now();
  try {
    const tested = await new ConfigurableWebSearch(
      { provider, apiKey, endpoint },
      effectiveFetch,
    ).test(combineProbeSignal(signal, 12_000));
    return {
      ok: true,
      action: "probe",
      target: "search",
      provider,
      endpoint: sanitizeEndpoint(endpoint),
      healthy: true,
      latencyMs: tested.latencyMs,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    const info = extractErrorDetails(error);
    return {
      ok: true,
      action: "probe",
      target: "search",
      provider,
      endpoint: sanitizeEndpoint(endpoint),
      healthy: false,
      latencyMs: Math.round(performance.now() - started),
      ...info,
    };
  }
}

function patchSearchService(
  currentSearch: SettingsSnapshot["services"]["search"],
  changes: Record<string, unknown>,
  rawRestoreAnySearchKey?: string,
): SettingsSnapshot["services"]["search"] {
  let next: SettingsSnapshot["services"]["search"] = {
    ...currentSearch,
    ...(currentSearch.apiKeys ? { apiKeys: { ...currentSearch.apiKeys } } : {}),
  };

  if (typeof changes.searchProvider === "string") {
    const targetProvider = SearchProviderSchema.parse(changes.searchProvider);
    next = switchSearchProvider(next, targetProvider);
  }

  if (typeof changes.searchEndpoint === "string") {
    next = setSearchEndpoint(next, changes.searchEndpoint.trim());
  }

  if (rawRestoreAnySearchKey !== undefined) {
    const apiKeys: NonNullable<SettingsSnapshot["services"]["search"]["apiKeys"]> = {
      ...(next.apiKeys ?? {}),
      anysearch: rawRestoreAnySearchKey,
    };
    next = {
      ...next,
      ...(next.provider === "anysearch" ? { apiKey: rawRestoreAnySearchKey } : {}),
      apiKeys,
    };
  } else if ("pruneAnySearchKeyFingerprints" in changes || "pruneAnySearchKeyIndices" in changes) {
    const meta = anySearchKeyMetadata(next);
    if (meta.keys.length === 0) {
      throw domainError("INVALID_CONFIGURATION", "当前未配置任何 AnySearch API Key，无法剔除");
    }
    const fpSet = new Set(
      Array.isArray(changes.pruneAnySearchKeyFingerprints)
        ? (changes.pruneAnySearchKeyFingerprints as string[])
        : [],
    );
    const idxSet = new Set(
      Array.isArray(changes.pruneAnySearchKeyIndices)
        ? (changes.pruneAnySearchKeyIndices as number[])
        : [],
    );
    const knownFps = new Set(meta.items.map((item) => item.fingerprint));
    const unknownFps = [...fpSet].filter((fp) => !knownFps.has(fp));
    if (unknownFps.length > 0) {
      throw domainError(
        "INVALID_CONFIGURATION",
        `未找到对应的 AnySearch Key 指纹：${unknownFps.join(", ")}`,
      );
    }
    const invalidIndices = [...idxSet].filter((idx) => idx < 1 || idx > meta.keys.length);
    if (invalidIndices.length > 0) {
      throw domainError(
        "INVALID_CONFIGURATION",
        `AnySearch Key 序号越界（当前共 ${meta.keys.length} 个）：${invalidIndices.join(", ")}`,
      );
    }
    const kept: string[] = [];
    let removedCount = 0;
    for (let i = 0; i < meta.keys.length; i += 1) {
      const key = meta.keys[i];
      const item = meta.items[i];
      if (!key || !item) continue;
      if (fpSet.has(item.fingerprint) || idxSet.has(item.index)) {
        removedCount += 1;
      } else {
        kept.push(key);
      }
    }
    if (removedCount === 0) {
      throw domainError("INVALID_CONFIGURATION", "未匹配到需要剔除的 AnySearch API Key");
    }
    const serialized = kept.join("\n");
    const apiKeys: NonNullable<SettingsSnapshot["services"]["search"]["apiKeys"]> = {
      ...(next.apiKeys ?? {}),
      anysearch: serialized,
    };
    next = {
      ...next,
      ...(next.provider === "anysearch" ? { apiKey: serialized } : {}),
      apiKeys,
    };
  }

  return next;
}

function valueForScope(snapshot: SettingsSnapshot, scope: "site" | "global", site: string) {
  const siteKey = siteKeyFor(site);
  const active = snapshot.providers.profiles.find(
    (profile) => profile.id === snapshot.providers.activeProfileId,
  );
  const override =
    scope === "site" && siteKey ? snapshot.providers.siteOverrides[siteKey] : undefined;
  const provider = active
    ? {
        model: override?.model ?? active.model,
        xlateModel: override?.translationModel ?? active.translationModel,
        visionModel: override?.visionModel ?? active.visionModel,
        contextWindow: active.contextWindow,
        maxOutputTokens: active.maxOutputTokens ?? 60_000,
        maxTurns: active.maxTurns,
      }
    : {};
  const anysearchMeta = anySearchKeyMetadata(snapshot.services.search);
  const values =
    scope === "site"
      ? {
          ...provider,
          customSystemPrompt: siteKey ? (snapshot.extensions.sitePrompts[siteKey] ?? "") : "",
          ...(siteKey === undefined ? {} : (snapshot.extensions.siteAgentOverrides[siteKey] ?? {})),
        }
      : {
          ...provider,
          ...snapshot.agent,
          autoSteerModel: snapshot.agent.autoSteeringModel,
          autoSteerMax: snapshot.agent.autoSteeringMax,
          domToolsEnabled: snapshot.capabilities.domToolsEnabled,
          showUsageStats: snapshot.capabilities.showUsageStats,
          agentOperationPointerEnabled: snapshot.capabilities.agentOperationPointerEnabled,
          customSystemPrompt: snapshot.extensions.systemPrompt,
          defaultStorageProvider: snapshot.services.server.defaultStorageProvider ?? "",
          archiveBackupProvider: snapshot.services.archive.backupProvider,
          archiveAutoBackup: snapshot.services.archive.autoBackup,
          holdToExplainEnabled: snapshot.agent.holdToExplainEnabled,
          hlColor: snapshot.shortcuts.highlightColor,
          noteColor: snapshot.shortcuts.noteColor,
          hlEngine: snapshot.shortcuts.highlightEngine,
          shotMode: snapshot.shortcuts.screenshotMode,
          searchProvider: snapshot.services.search.provider,
          searchEndpoint: sanitizeEndpoint(snapshot.services.search.endpoint),
          anysearchKeyCount: anysearchMeta.keys.length,
          anysearchKeys: anysearchMeta.items,
        };
  return { values, providerConfigured: active !== undefined };
}

function validateChanges(scope: "site" | "global", changes: unknown): Record<string, unknown> {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw domainError("INVALID_CONFIGURATION", "set 必须传入 changes 对象");
  }
  const entries = Object.entries(changes);
  if (entries.length === 0) throw domainError("INVALID_CONFIGURATION", "changes 不能为空");
  if (entries.length > 32) throw domainError("INVALID_CONFIGURATION", "单次最多修改 32 个配置项");
  const result: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const [key, value] of entries) {
    if (!SAFE_KEYS.has(key)) {
      errors.push(`${key} 不在 Agent 可修改配置白名单中`);
      continue;
    }
    if (scope === "site" && !SITE_KEYS.has(key)) {
      errors.push(`${key} 只能修改全局配置，不能设置为本站覆盖`);
      continue;
    }
    if (CONFIG_STRING_KEYS.has(key)) {
      if (
        typeof value !== "string" ||
        value.length > configStringLimit(key) ||
        [...value].some((character) => {
          const code = character.codePointAt(0);
          if (
            (key === "customSystemPrompt" || key === "autoSteerPrompt") &&
            [9, 10, 13].includes(code ?? -1)
          )
            return false;
          return code !== undefined && (code <= 0x1f || code === 0x7f);
        })
      ) {
        errors.push(`${key} 必须是有效字符串`);
        continue;
      }
      if (key === "model" && !value.trim()) {
        errors.push("model 不能为空");
        continue;
      }
      if (key === "searchEndpoint" && value.trim()) {
        try {
          const parsed = new URL(value.trim());
          if (
            (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
            parsed.username ||
            parsed.password
          ) {
            errors.push("searchEndpoint 必须是不含凭据的 http/https 地址");
            continue;
          }
        } catch {
          errors.push("searchEndpoint 必须是有效的 http/https URL");
          continue;
        }
      }
    } else if (CONFIG_STRING_ARRAY_KEYS.has(key)) {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > 100 ||
        !value.every((item) => typeof item === "string" && KEY_FINGERPRINT_RE.test(item))
      ) {
        errors.push(`${key} 必须为非空指纹数组（格式如 k_1a2b3c4d）`);
        continue;
      }
    } else if (CONFIG_INT_ARRAY_KEYS.has(key)) {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > 100 ||
        !value.every((item) => Number.isSafeInteger(item) && item >= 1 && item <= 500)
      ) {
        errors.push(`${key} 必须为正整数序号数组`);
        continue;
      }
    } else if (CONFIG_NUMBER_LIMITS[key]) {
      const range = CONFIG_NUMBER_LIMITS[key];
      if (!Number.isSafeInteger(value) || value < range[0] || value > range[1]) {
        errors.push(`${key} 超出允许范围`);
        continue;
      }
    } else if (CONFIG_ENUM_VALUES[key]) {
      if (typeof value !== "string" || !CONFIG_ENUM_VALUES[key].includes(value)) {
        errors.push(`${key} 的值无效`);
        continue;
      }
    } else if (typeof value !== "boolean") {
      errors.push(`${key} 必须是 boolean`);
      continue;
    }
    result[key] = value;
  }
  if (errors.length) throw domainError("INVALID_CONFIGURATION", errors.join("；"));
  if (
    "autoSteerMax" in result &&
    "autoSteeringMax" in result &&
    result.autoSteerMax !== result.autoSteeringMax
  )
    throw domainError("INVALID_CONFIGURATION", "autoSteerMax与autoSteeringMax不能提供冲突值");
  return result;
}

async function applyChanges(
  adapter: AgentConfigSettingsAdapter,
  snapshot: SettingsSnapshot,
  scope: "site" | "global",
  site: string,
  changes: Record<string, unknown>,
  beforeCommit: () => Promise<void>,
  rawRestoreAnySearchKey?: string,
): Promise<SettingsSnapshot> {
  const siteKey = siteKeyFor(site);
  if (scope === "site" && siteKey === undefined) {
    throw domainError("INVALID_CONFIGURATION", "当前页面没有可用的 HTTP/HTTPS 站点 key");
  }
  if (adapter.updateSnapshot) {
    return adapter.updateSnapshot((current) => {
      const provider = current.providers.profiles.find(
        (profile) => profile.id === current.providers.activeProfileId,
      );
      if (
        ["model", "xlateModel", "visionModel", "contextWindow", "maxOutputTokens", "maxTurns"].some(
          (key) => key in changes,
        ) &&
        !provider
      ) {
        throw domainError("INVALID_CONFIGURATION", "尚未配置活动 Provider，无法修改模型配置");
      }
      const profiles = current.providers.profiles.map((candidate) => {
        if (!provider || candidate.id !== provider.id || scope !== "global") return candidate;
        return {
          ...candidate,
          ...(changes.model === undefined ? {} : { model: changes.model as string }),
          ...(changes.xlateModel === undefined
            ? {}
            : { translationModel: changes.xlateModel as string }),
          ...(changes.visionModel === undefined
            ? {}
            : { visionModel: changes.visionModel as string }),
          ...(changes.contextWindow === undefined
            ? {}
            : { contextWindow: changes.contextWindow as number }),
          ...(changes.maxOutputTokens === undefined
            ? {}
            : { maxOutputTokens: changes.maxOutputTokens as number }),
          ...(changes.maxTurns === undefined ? {} : { maxTurns: changes.maxTurns as number }),
        };
      });
      const siteOverrides = { ...current.providers.siteOverrides };
      if (scope === "site" && siteKey !== undefined && provider) {
        const override = {
          ...(siteOverrides[siteKey] ?? {}),
          ...(changes.model === undefined ? {} : { model: changes.model as string }),
          ...(changes.xlateModel === undefined
            ? {}
            : { translationModel: changes.xlateModel as string }),
          ...(changes.visionModel === undefined
            ? {}
            : { visionModel: changes.visionModel as string }),
        };
        if (Object.keys(override).length === 0) delete siteOverrides[siteKey];
        else siteOverrides[siteKey] = override;
      }
      const agentPatch: Record<string, unknown> = {};
      for (const key of scope === "global" ? Object.keys(AgentBehaviorSettingsSchema.shape) : []) {
        if (key in changes) agentPatch[key] = changes[key];
      }
      if ("autoSteerModel" in changes) agentPatch.autoSteeringModel = changes.autoSteerModel;
      if ("autoSteerMax" in changes) agentPatch.autoSteeringMax = changes.autoSteerMax;
      const capabilityPatch: Record<string, unknown> = {};
      for (const key of ["domToolsEnabled", "showUsageStats", "agentOperationPointerEnabled"])
        if (key in changes) capabilityPatch[key] = changes[key];
      const shortcutPatch = {
        ...(changes.hlColor === undefined ? {} : { highlightColor: changes.hlColor }),
        ...(changes.noteColor === undefined ? {} : { noteColor: changes.noteColor }),
        ...(changes.hlEngine === undefined ? {} : { highlightEngine: changes.hlEngine }),
        ...(changes.shotMode === undefined ? {} : { screenshotMode: changes.shotMode }),
      };
      return SettingsSnapshotSchema.parse({
        ...current,
        providers: { ...current.providers, profiles, siteOverrides },
        agent: AgentBehaviorSettingsSchema.parse({ ...current.agent, ...agentPatch }),
        capabilities: CapabilitySettingsSchema.parse({
          ...current.capabilities,
          ...capabilityPatch,
        }),
        shortcuts: ShortcutSettingsSchema.parse({ ...current.shortcuts, ...shortcutPatch }),
        extensions: ExtensionSettingsSchema.parse({
          ...current.extensions,
          ...(scope === "site" && siteKey !== undefined && "customSystemPrompt" in changes
            ? {
                sitePrompts: {
                  ...current.extensions.sitePrompts,
                  [siteKey]: changes.customSystemPrompt,
                },
              }
            : {}),
          ...(scope === "site" && siteKey !== undefined && "holdToExplainEnabled" in changes
            ? {
                siteAgentOverrides: {
                  ...current.extensions.siteAgentOverrides,
                  [siteKey]: {
                    ...(current.extensions.siteAgentOverrides[siteKey] ?? {}),
                    ...(changes.holdToExplainEnabled === undefined
                      ? {}
                      : { holdToExplainEnabled: changes.holdToExplainEnabled }),
                  },
                },
              }
            : {}),
          ...(scope === "global" && "customSystemPrompt" in changes
            ? { systemPrompt: changes.customSystemPrompt }
            : {}),
        }),
        services: ServiceSettingsSchema.parse({
          ...current.services,
          search:
            scope === "global" &&
            ("searchProvider" in changes ||
              "searchEndpoint" in changes ||
              "pruneAnySearchKeyFingerprints" in changes ||
              "pruneAnySearchKeyIndices" in changes ||
              rawRestoreAnySearchKey !== undefined)
              ? patchSearchService(current.services.search, changes, rawRestoreAnySearchKey)
              : current.services.search,
          server: {
            ...current.services.server,
            ...(changes.defaultStorageProvider === undefined
              ? {}
              : { defaultStorageProvider: changes.defaultStorageProvider }),
          },
          archive: {
            ...current.services.archive,
            ...(changes.archiveBackupProvider === undefined
              ? {}
              : { backupProvider: changes.archiveBackupProvider }),
            ...(changes.archiveAutoBackup === undefined
              ? {}
              : { autoBackup: changes.archiveAutoBackup }),
          },
        }),
      });
    }, beforeCommit);
  }
  await beforeCommit();
  let next = snapshot;
  const providerKeys = new Set([
    "model",
    "xlateModel",
    "visionModel",
    "contextWindow",
    "maxOutputTokens",
    "maxTurns",
  ]);
  const provider = snapshot.providers.profiles.find(
    (profile) => profile.id === snapshot.providers.activeProfileId,
  );
  if ([...providerKeys].some((key) => key in changes)) {
    if (!provider)
      throw domainError("INVALID_CONFIGURATION", "尚未配置活动 Provider，无法修改模型配置");
    if (scope === "site") {
      const current = snapshot.providers.siteOverrides[siteKey ?? site] ?? {};
      const override = {
        ...current,
        ...(changes.model === undefined ? {} : { model: changes.model as string }),
        ...(changes.xlateModel === undefined
          ? {}
          : { translationModel: changes.xlateModel as string }),
        ...(changes.visionModel === undefined
          ? {}
          : { visionModel: changes.visionModel as string }),
      };
      next = await adapter.saveProvider(provider, { siteKey: siteKey ?? site, override });
    } else {
      next = await adapter.saveProvider({
        ...provider,
        ...(changes.model === undefined ? {} : { model: changes.model as string }),
        ...(changes.xlateModel === undefined
          ? {}
          : { translationModel: changes.xlateModel as string }),
        ...(changes.visionModel === undefined
          ? {}
          : { visionModel: changes.visionModel as string }),
        ...(changes.contextWindow === undefined
          ? {}
          : { contextWindow: changes.contextWindow as number }),
        ...(changes.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: changes.maxOutputTokens as number }),
        ...(changes.maxTurns === undefined ? {} : { maxTurns: changes.maxTurns as number }),
      });
    }
  }
  if (scope === "site") {
    if ("customSystemPrompt" in changes) {
      next = await adapter.saveExtensions(
        ExtensionSettingsSchema.parse({
          ...next.extensions,
          sitePrompts: {
            ...next.extensions.sitePrompts,
            [siteKey ?? site]: changes.customSystemPrompt,
          },
        }),
      );
    }
    if ("holdToExplainEnabled" in changes) {
      next = await adapter.saveExtensions(
        ExtensionSettingsSchema.parse({
          ...next.extensions,
          siteAgentOverrides: {
            ...next.extensions.siteAgentOverrides,
            [siteKey ?? site]: {
              ...(next.extensions.siteAgentOverrides[siteKey ?? site] ?? {}),
              ...(changes.holdToExplainEnabled === undefined
                ? {}
                : { holdToExplainEnabled: changes.holdToExplainEnabled }),
            },
          },
        }),
      );
    }
    return next;
  }
  const agentKeys = new Set(Object.keys(AgentBehaviorSettingsSchema.shape));
  const agentPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes))
    if (agentKeys.has(key)) agentPatch[key] = value;
  if ("autoSteerModel" in changes) agentPatch.autoSteeringModel = changes.autoSteerModel;
  if ("autoSteerMax" in changes) agentPatch.autoSteeringMax = changes.autoSteerMax;
  if (Object.keys(agentPatch).length) {
    next = await adapter.saveAgent(
      AgentBehaviorSettingsSchema.parse({ ...next.agent, ...agentPatch }),
    );
  }
  const capabilityPatch: Record<string, unknown> = {};
  for (const key of ["domToolsEnabled", "showUsageStats", "agentOperationPointerEnabled"])
    if (key in changes) capabilityPatch[key] = changes[key];
  if (Object.keys(capabilityPatch).length) {
    next = await adapter.saveCapabilities(
      CapabilitySettingsSchema.parse({ ...next.capabilities, ...capabilityPatch }),
    );
  }
  if (
    adapter.saveShortcuts &&
    ["hlColor", "noteColor", "hlEngine", "shotMode"].some((key) => key in changes)
  ) {
    next = await adapter.saveShortcuts(
      ShortcutSettingsSchema.parse({
        ...next.shortcuts,
        ...(changes.hlColor === undefined ? {} : { highlightColor: changes.hlColor }),
        ...(changes.noteColor === undefined ? {} : { noteColor: changes.noteColor }),
        ...(changes.hlEngine === undefined ? {} : { highlightEngine: changes.hlEngine }),
        ...(changes.shotMode === undefined ? {} : { screenshotMode: changes.shotMode }),
      }),
    );
  }
  if ("customSystemPrompt" in changes) {
    next = await adapter.saveExtensions(
      ExtensionSettingsSchema.parse({
        ...next.extensions,
        systemPrompt: changes.customSystemPrompt,
      }),
    );
  }
  if ("defaultStorageProvider" in changes) {
    next = await adapter.saveServices(
      ServiceSettingsSchema.parse({
        ...next.services,
        server: { ...next.services.server, defaultStorageProvider: changes.defaultStorageProvider },
      }),
    );
  }
  if ("archiveBackupProvider" in changes || "archiveAutoBackup" in changes) {
    next = await adapter.saveServices(
      ServiceSettingsSchema.parse({
        ...next.services,
        archive: {
          ...next.services.archive,
          ...(changes.archiveBackupProvider === undefined
            ? {}
            : { backupProvider: changes.archiveBackupProvider }),
          ...(changes.archiveAutoBackup === undefined
            ? {}
            : { autoBackup: changes.archiveAutoBackup }),
        },
      }),
    );
  }
  if (
    "searchProvider" in changes ||
    "searchEndpoint" in changes ||
    "pruneAnySearchKeyFingerprints" in changes ||
    "pruneAnySearchKeyIndices" in changes ||
    rawRestoreAnySearchKey !== undefined
  ) {
    next = await adapter.saveServices(
      ServiceSettingsSchema.parse({
        ...next.services,
        search: patchSearchService(next.services.search, changes, rawRestoreAnySearchKey),
      }),
    );
  }
  return SettingsSnapshotSchema.parse(next);
}

export function registerAgentConfigTool(
  registry: ToolRegistry,
  adapter: AgentConfigSettingsAdapter | undefined,
): ToolRegistry {
  let lastBackup:
    | {
        scope: "site" | "global";
        site: string;
        previousChanges: Record<string, unknown>;
        previousRawAnySearchApiKey?: string;
        savedAt: number;
      }
    | undefined;
  const capability = {
    scope: "local" as const,
    effect: "reversible-write" as const,
    risk: "high" as const,
    executor: "background" as const,
    replay: "reconcile" as const,
    permissions: [] as string[],
  };
  return registry.register(
    defineTool(
      "manage_agent_config",
      `读取、探活、修改或回滚 ${PRODUCT_NAME} 的运行与服务配置（含搜索服务 AnySearch/Tavily/Brave/SearXNG 状态自省、逐个 AnySearch API Key 可用性检测与失效 Key 剔除、模型与行为参数）。action=get 读取脱敏配置与服务概览；action=probe 探活搜索源及全部 AnySearch Key；action=set/rollback 写入或回滚（不暴露明文密钥，需用户审批；子 Agent 仅可 get/probe）。`,
      objectParameters(
        {
          action: { type: "string", enum: ["get", "probe", "set", "rollback"] },
          scope: { type: "string", enum: ["site", "global"], default: "site" },
          target: {
            type: "string",
            enum: ["search"],
            description: "仅 action=probe 可选：探活目标（默认 search）",
          },
          searchProvider: {
            type: "string",
            enum: [...WEB_SEARCH_PROVIDERS],
            description: "仅 action=probe 可选：指定要探活的搜索源（默认当前激活搜索源）",
          },
          changes: CONFIG_CHANGE_PARAMETERS,
        },
        ["action"],
      ),
      {
        ...capability,
        runtime: { outputTrust: "trusted-status", timeoutMs: 60_000, surfaces: ["agent"] },
      },
    ),
    async (call, context: ToolExecutionContext) => {
      if (!adapter) throw new Error("配置管理服务不可用");
      const input = AgentConfigInputSchema.parse(call.arguments);
      const isWriteAction = input.action === "set" || input.action === "rollback";
      if (isWriteAction && context.source === "subagent") {
        throw domainError("PERMISSION_DENIED", `子 Agent 不能修改 ${PRODUCT_NAME} 配置`);
      }
      if (isWriteAction && context.approvalGranted !== true) {
        throw domainError("APPROVAL_REQUIRED", "配置修改必须经过用户明确审批");
      }
      const snapshot = await adapter.load();
      if (input.action === "get") {
        return {
          observation: JSON.stringify({
            ok: true,
            action: "get",
            scope: input.scope,
            canRollback: lastBackup !== undefined,
            ...valueForScope(snapshot, input.scope, context.site),
            services: buildServicesSummary(snapshot),
          }),
        };
      }
      if (input.action === "probe") {
        const result = await probeSearchService(
          snapshot,
          input.searchProvider,
          adapter.fetch,
          context.signal,
        );
        const id = input.searchProvider ?? snapshot.services.search.provider;
        if (result.healthy === true || Number(result.healthyCount) > 0)
          await recordHealth(
            snapshot.services.search,
            id,
            Date.now() - Number(result.latencyMs ?? 0),
          );
        return { observation: JSON.stringify(result) };
      }
      const beforeCommit = async () => {
        context.signal?.throwIfAborted();
        if (context.readOnly) throw domainError("PERMISSION_DENIED", "只读模式不能修改配置");
        const verify = context.verifyWriteLease ?? context.verifyLease;
        if (verify && !(await verify()))
          throw domainError("PERMISSION_DENIED", "当前配置修改租约已失效");
        context.signal?.throwIfAborted();
      };
      if (input.action === "rollback") {
        if (
          !lastBackup ||
          (Object.keys(lastBackup.previousChanges).length === 0 &&
            lastBackup.previousRawAnySearchApiKey === undefined)
        ) {
          throw domainError("INVALID_CONFIGURATION", "没有可回滚的 Agent 配置修改记录");
        }
        const backup = lastBackup;
        const currentValues = valueForScope(snapshot, backup.scope, backup.site).values as Record<
          string,
          unknown
        >;
        await beforeCommit();
        const restored = await applyChanges(
          adapter,
          snapshot,
          backup.scope,
          backup.site,
          backup.previousChanges,
          beforeCommit,
          backup.previousRawAnySearchApiKey,
        );
        lastBackup = undefined;
        const restoredValues = valueForScope(restored, backup.scope, backup.site).values as Record<
          string,
          unknown
        >;
        const restoredKeys = [
          ...Object.keys(backup.previousChanges),
          ...(backup.previousRawAnySearchApiKey !== undefined ? ["anysearchKeys"] : []),
        ];
        const diff = restoredKeys.map((key) => ({
          key,
          before: currentValues[key],
          after: restoredValues[key],
        }));
        return {
          observation: JSON.stringify({
            ok: true,
            action: "rollback",
            scope: backup.scope,
            restoredKeys,
            diff,
            values: restoredValues,
            message: "已回滚上一次 Agent 配置修改",
          }),
        };
      }
      const changes = validateChanges(input.scope, input.changes);
      const beforeValues = valueForScope(snapshot, input.scope, context.site).values as Record<
        string,
        unknown
      >;
      const prunesAnySearch =
        "pruneAnySearchKeyFingerprints" in changes || "pruneAnySearchKeyIndices" in changes;
      const previousChanges: Record<string, unknown> = {};
      for (const key of Object.keys(changes)) {
        if (key === "pruneAnySearchKeyFingerprints" || key === "pruneAnySearchKeyIndices") {
          continue;
        }
        if (beforeValues[key] !== undefined) {
          previousChanges[key] = beforeValues[key];
        }
      }
      const previousRawAnySearchApiKey = prunesAnySearch
        ? rawSearchKeyForProvider(snapshot.services.search, "anysearch")
        : undefined;
      await beforeCommit();
      const next = await applyChanges(
        adapter,
        snapshot,
        input.scope,
        context.site,
        changes,
        beforeCommit,
      );
      if (Object.keys(previousChanges).length > 0 || previousRawAnySearchApiKey !== undefined) {
        lastBackup = {
          scope: input.scope,
          site: context.site,
          previousChanges,
          ...(previousRawAnySearchApiKey === undefined ? {} : { previousRawAnySearchApiKey }),
          savedAt: Date.now(),
        };
      }
      const afterValues = valueForScope(next, input.scope, context.site).values as Record<
        string,
        unknown
      >;
      const diffKeys = [
        ...Object.keys(changes).filter(
          (key) => key !== "pruneAnySearchKeyFingerprints" && key !== "pruneAnySearchKeyIndices",
        ),
        ...(prunesAnySearch ? ["anysearchKeyCount", "anysearchKeys"] : []),
      ];
      const diff = diffKeys.map((key) => ({
        key,
        before: beforeValues[key],
        after: afterValues[key],
      }));
      return {
        observation: JSON.stringify({
          ok: true,
          action: "set",
          scope: input.scope,
          changedKeys: Object.keys(changes),
          diff,
          canRollback: lastBackup !== undefined,
          values: afterValues,
          message: "配置已保存，后续 Agent 请求将使用新配置",
        }),
      };
    },
    (call) =>
      call.arguments.action === "get" || call.arguments.action === "probe"
        ? { ...capability, effect: "read", risk: "low" }
        : capability,
    (call) => {
      const args = call.arguments;
      return (
        typeof args === "object" &&
        args !== null &&
        !Array.isArray(args) &&
        (args.action === "set" || args.action === "rollback")
      );
    },
    (call) => {
      const input = AgentConfigInputSchema.parse(call.arguments);
      if (input.action === "set") validateChanges(input.scope, input.changes);
    },
  );
}
