import {
  MemoryEntrySchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type StarterTemplate,
} from "@duoflow/contracts";
import { z } from "zod";
import { type DuoFlowDatabase, GlobalStateRecordSchema } from "../../platform/storage/database";
import {
  mergeCapabilities,
  preserveLocalCapabilitySecrets,
  preserveLocalSearchSecrets,
  sameProviderOrigin,
  withoutCapabilitySecrets,
  withoutProviderSecrets,
  withoutSearchSecrets,
} from "../../platform/storage/provider-secrets";
import type { SettingsStore } from "../../platform/storage/settings";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import { PageAutomationRuleInputSchema } from "../agent/page-automation-schema";
import { SHARED_STORE_DATABASE_KEY } from "../agent/shared-store";
import type { ConfigSyncStorageArea } from "../server/config-sync";

const SKILL_GUIDE_KEY_PREFIX = "skill-guide:";

export const ConfigPortableSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("duoflow-config"),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    memories: z.array(MemoryEntrySchema).default([]),
    skillGuides: z.array(GlobalStateRecordSchema).default([]),
    sharedStore: GlobalStateRecordSchema.optional(),
    pageAutomations: z.array(PageAutomationRuleInputSchema).default([]),
  })
  .strict();

export type ConfigPortable = z.infer<typeof ConfigPortableSchema>;
export type ConfigImportMode = "merge" | "replace";

export interface ConfigImportSummary {
  mode: ConfigImportMode;
  profiles: number;
  memories: number;
  skills: number;
  automations?: number;
}

function defaultChromeLocalStorage(): ConfigSyncStorageArea | undefined {
  const local = (globalThis as { chrome?: { storage?: { local?: ConfigSyncStorageArea } } }).chrome
    ?.storage?.local;
  return local && typeof local.get === "function" && typeof local.set === "function"
    ? local
    : undefined;
}

function mergeById(existing: unknown[], incoming: unknown[]): unknown[] {
  const byId = new Map<string, unknown>();
  const anonymous: unknown[] = [];
  for (const item of [...existing, ...incoming]) {
    if (item && typeof item === "object" && "id" in item && typeof item.id === "string") {
      byId.set(item.id, item);
    } else {
      anonymous.push(item);
    }
  }
  return [...byId.values(), ...anonymous];
}

function mergeStarterTemplates(
  current: readonly StarterTemplate[],
  incoming: readonly StarterTemplate[],
): StarterTemplate[] {
  const byLabel = new Map<string, StarterTemplate>();
  for (const item of current) {
    byLabel.set(item.label.trim().toLowerCase(), item);
  }
  for (const item of incoming) {
    byLabel.set(item.label.trim().toLowerCase(), item);
  }
  return [...byLabel.values()].slice(0, 12);
}

function desensitizedSettings(settings: SettingsSnapshot): SettingsSnapshot {
  const defaultStorageProvider = settings.services.server.defaultStorageProvider;
  return SettingsSnapshotSchema.parse({
    ...settings,
    capabilities: withoutCapabilitySecrets(settings.capabilities),
    providers: withoutProviderSecrets(settings.providers),
    services: {
      ...settings.services,
      search: withoutSearchSecrets(settings.services.search, { includeEmptyApiKeys: true }),
      server: {
        url: settings.services.server.url,
        authMode: settings.services.server.authMode,
        username: "",
        password: "",
        token: "",
        ...(defaultStorageProvider === undefined ? {} : { defaultStorageProvider }),
      },
    },
  });
}

export async function createConfigExport(
  database: DuoFlowDatabase,
  settings: SettingsSnapshot,
  createdAt = Date.now(),
  options: { storageArea?: Pick<ConfigSyncStorageArea, "get"> } = {},
): Promise<ConfigPortable> {
  const storageArea = options.storageArea ?? defaultChromeLocalStorage();
  const [memories, allGlobalState, storedRuntime] = await Promise.all([
    database.memories.toArray(),
    database.globalState.toArray(),
    storageArea
      ? storageArea.get([PAGE_AUTOMATION_STORAGE_KEY]).catch(() => ({}) as Record<string, unknown>)
      : Promise.resolve({} as Record<string, unknown>),
  ]);
  const skillGuides = allGlobalState.filter((row) => row.key.startsWith(SKILL_GUIDE_KEY_PREFIX));
  const sharedStore = allGlobalState.find((row) => row.key === SHARED_STORE_DATABASE_KEY);
  const rawAutomations = storedRuntime[PAGE_AUTOMATION_STORAGE_KEY];
  const pageAutomations = Array.isArray(rawAutomations)
    ? rawAutomations.flatMap((item) => {
        const parsed = PageAutomationRuleInputSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return ConfigPortableSchema.parse({
    schemaVersion: 1,
    kind: "duoflow-config",
    createdAt,
    settings: desensitizedSettings(settings),
    memories,
    skillGuides,
    ...(sharedStore === undefined ? {} : { sharedStore }),
    pageAutomations,
  });
}

export function serializeConfigExport(payload: ConfigPortable): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(payload, null, 2));
}

export function parseConfigExport(raw: string): ConfigPortable {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("配置文件不是有效的 JSON");
  }
  const result = ConfigPortableSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error("配置文件格式不兼容，请确认选择的是 DuoFlow 配置导出文件");
  }
  return result.data;
}

function rawHasField(raw: string, field: string): boolean {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Boolean(parsed && typeof parsed === "object" && Object.hasOwn(parsed, field));
  } catch {
    return false;
  }
}

function mergeProviderProfiles(
  existing: SettingsSnapshot["providers"],
  incoming: SettingsSnapshot["providers"],
  mode: ConfigImportMode,
): SettingsSnapshot["providers"] {
  const existingById = new Map(existing.profiles.map((p) => [p.id, p]));
  const incomingWithPreservedSecrets = incoming.profiles.map((profile) => {
    const { apiKey: incomingKey, customHeaders: incomingHeaders, ...rest } = profile;
    const local = existingById.get(profile.id);
    const allowLocalSecrets = sameProviderOrigin(profile.baseUrl, local?.baseUrl);
    const preservedKey = (allowLocalSecrets ? local?.apiKey : undefined) ?? incomingKey;
    const preservedHeaders =
      (allowLocalSecrets ? local?.customHeaders : undefined) ?? incomingHeaders;
    return {
      ...rest,
      ...(preservedKey ? { apiKey: preservedKey } : {}),
      ...(preservedHeaders ? { customHeaders: preservedHeaders } : {}),
    };
  });

  const preserveSiteSecrets = (
    site: string,
    override: SettingsSnapshot["providers"]["siteOverrides"][string],
  ) => {
    const local = existing.siteOverrides[site];
    const allowLocalSecrets =
      override.baseUrl === undefined || sameProviderOrigin(override.baseUrl, local?.baseUrl);
    return {
      ...(allowLocalSecrets && local?.apiKey ? { apiKey: local.apiKey } : {}),
      ...(allowLocalSecrets && local?.customHeaders ? { customHeaders: local.customHeaders } : {}),
    };
  };

  if (mode === "replace") {
    return {
      ...incoming,
      profiles: incomingWithPreservedSecrets,
      siteOverrides: Object.fromEntries(
        Object.entries(incoming.siteOverrides).map(([site, override]) => [
          site,
          {
            ...override,
            ...preserveSiteSecrets(site, override),
          },
        ]),
      ),
    };
  }

  const mergedById = new Map(existing.profiles.map((p) => [p.id, p]));
  for (const profile of incomingWithPreservedSecrets) {
    mergedById.set(profile.id, profile);
  }
  const mergedSiteOverrides = { ...existing.siteOverrides };
  for (const [site, override] of Object.entries(incoming.siteOverrides)) {
    mergedSiteOverrides[site] = {
      ...mergedSiteOverrides[site],
      ...override,
      ...preserveSiteSecrets(site, override),
    };
  }
  return {
    ...existing,
    activeProfileId: existing.activeProfileId || incoming.activeProfileId,
    profiles: [...mergedById.values()],
    siteOverrides: mergedSiteOverrides,
  };
}

export async function importConfigSnapshot(
  database: DuoFlowDatabase,
  settingsStore: SettingsStore,
  raw: string,
  mode: ConfigImportMode = "merge",
  options: { storageArea?: ConfigSyncStorageArea } = {},
): Promise<ConfigImportSummary> {
  const incoming = parseConfigExport(raw);
  const current = await settingsStore.getSnapshot();
  const hasExplicitAutomations = rawHasField(raw, "pageAutomations");
  const storageArea = options.storageArea ?? defaultChromeLocalStorage();

  const safeIncomingAgent = {
    ...incoming.settings.agent,
    executionMode: current.agent.executionMode,
    fullAccessEnabled: current.agent.fullAccessEnabled,
    defaultConversationExecutionMode: current.agent.defaultConversationExecutionMode,
    excludedSitePatterns: current.agent.excludedSitePatterns,
    crossTabAutoRun: current.agent.crossTabAutoRun,
    autoSteering: current.agent.autoSteering,
    autoSteerOnComplete: current.agent.autoSteerOnComplete,
  };

  const mergedSearch = preserveLocalSearchSecrets(
    incoming.settings.services.search,
    current.services.search,
  );
  const mergedServer = {
    ...current.services.server,
    ...(incoming.settings.services.server.defaultStorageProvider === undefined
      ? {}
      : { defaultStorageProvider: incoming.settings.services.server.defaultStorageProvider }),
  };

  const nextSettings = SettingsSnapshotSchema.parse(
    mode === "replace"
      ? {
          ...incoming.settings,
          agent: safeIncomingAgent,
          capabilities: preserveLocalCapabilitySecrets(
            incoming.settings.capabilities,
            current.capabilities,
          ),
          providers: mergeProviderProfiles(
            current.providers,
            incoming.settings.providers,
            "replace",
          ),
          services: {
            ...incoming.settings.services,
            search: mergedSearch,
            server: mergedServer,
            companion: current.services.companion,
          },
          extensions: {
            ...incoming.settings.extensions,
            globalToolsRaw: current.extensions.globalToolsRaw,
            siteToolsRaw: current.extensions.siteToolsRaw,
          },
          permissions: current.permissions,
        }
      : {
          ...current,
          agent: {
            ...current.agent,
            ...safeIncomingAgent,
            starterTemplates: mergeStarterTemplates(
              current.agent.starterTemplates,
              safeIncomingAgent.starterTemplates,
            ),
          },
          capabilities: mergeCapabilities(current.capabilities, incoming.settings.capabilities, {
            preserveLocalSecretsOnly: true,
          }),
          shortcuts: {
            ...current.shortcuts,
            ...incoming.settings.shortcuts,
            hostSelectionBySite: {
              ...current.shortcuts.hostSelectionBySite,
              ...incoming.settings.shortcuts.hostSelectionBySite,
            },
          },
          pageLayout: { ...current.pageLayout, ...incoming.settings.pageLayout },
          providers: mergeProviderProfiles(current.providers, incoming.settings.providers, "merge"),
          services: {
            ...current.services,
            search: mergedSearch,
            server: mergedServer,
            companion: current.services.companion,
            drive: {
              ...current.services.drive,
              ...incoming.settings.services.drive,
              clientId:
                incoming.settings.services.drive.clientId || current.services.drive.clientId,
            },
            archive: {
              ...current.services.archive,
              ...incoming.settings.services.archive,
              backupProvider:
                incoming.settings.services.archive.backupProvider ||
                current.services.archive.backupProvider,
            },
          },
          extensions: {
            ...current.extensions,
            systemPrompt:
              incoming.settings.extensions.systemPrompt || current.extensions.systemPrompt,
            globalMemory:
              incoming.settings.extensions.globalMemory || current.extensions.globalMemory,
            globalToolsRaw: current.extensions.globalToolsRaw,
            sitePrompts: {
              ...current.extensions.sitePrompts,
              ...incoming.settings.extensions.sitePrompts,
            },
            siteToolsRaw: current.extensions.siteToolsRaw,
            siteMemory: {
              ...current.extensions.siteMemory,
              ...incoming.settings.extensions.siteMemory,
            },
            siteAgentOverrides: {
              ...current.extensions.siteAgentOverrides,
              ...incoming.settings.extensions.siteAgentOverrides,
            },
          },
        },
  );

  await settingsStore.replaceSnapshot(nextSettings);

  const incomingSkillGuides = incoming.skillGuides.filter((row) =>
    row.key.startsWith(SKILL_GUIDE_KEY_PREFIX),
  );
  const incomingSharedStore =
    incoming.sharedStore?.key === SHARED_STORE_DATABASE_KEY ? incoming.sharedStore : undefined;
  await database.transaction("rw", database.memories, database.globalState, async () => {
    if (mode === "replace") {
      await database.memories.clear();
      const existingGuideKeys = (await database.globalState.toArray())
        .filter((row) => row.key.startsWith(SKILL_GUIDE_KEY_PREFIX))
        .map((row) => row.key);
      if (existingGuideKeys.length > 0) {
        await database.globalState.bulkDelete(existingGuideKeys);
      }
    }
    if (incoming.memories.length > 0) {
      await database.memories.bulkPut(incoming.memories);
    }
    if (incomingSkillGuides.length > 0) {
      await database.globalState.bulkPut(incomingSkillGuides);
    }
    if (incomingSharedStore !== undefined) {
      await database.globalState.put(incomingSharedStore);
    }
  });

  if (
    storageArea &&
    (incoming.pageAutomations.length > 0 || (mode === "replace" && hasExplicitAutomations))
  ) {
    const existingRaw = (await storageArea.get([PAGE_AUTOMATION_STORAGE_KEY]))[
      PAGE_AUTOMATION_STORAGE_KEY
    ];
    const existingList = Array.isArray(existingRaw) ? existingRaw : [];
    const nextAutomations =
      mode === "merge"
        ? mergeById(existingList, incoming.pageAutomations)
        : incoming.pageAutomations;
    if (nextAutomations.length > 0) {
      await storageArea.set({ [PAGE_AUTOMATION_STORAGE_KEY]: nextAutomations });
    } else {
      await storageArea.remove(PAGE_AUTOMATION_STORAGE_KEY);
    }
  }

  return {
    mode,
    profiles: incoming.settings.providers.profiles.length,
    memories: incoming.memories.length,
    skills: incomingSkillGuides.length,
    ...(incoming.pageAutomations.length > 0
      ? { automations: incoming.pageAutomations.length }
      : {}),
  };
}
