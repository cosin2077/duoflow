import {
  MemoryEntrySchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import { type DuoFlowDatabase, GlobalStateRecordSchema } from "../../platform/storage/database";
import {
  sameProviderOrigin,
  withoutProviderSecrets,
} from "../../platform/storage/provider-secrets";
import type { SettingsStore } from "../../platform/storage/settings";

const SKILL_GUIDE_KEY_PREFIX = "skill-guide:";

export const ConfigPortableSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("duoflow-config"),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    memories: z.array(MemoryEntrySchema).default([]),
    skillGuides: z.array(GlobalStateRecordSchema).default([]),
  })
  .strict();

export type ConfigPortable = z.infer<typeof ConfigPortableSchema>;
export type ConfigImportMode = "merge" | "replace";

export interface ConfigImportSummary {
  mode: ConfigImportMode;
  profiles: number;
  memories: number;
  skills: number;
}

function desensitizedSettings(settings: SettingsSnapshot): SettingsSnapshot {
  return SettingsSnapshotSchema.parse({
    ...settings,
    providers: withoutProviderSecrets(settings.providers),
    services: {
      ...settings.services,
      search: {
        provider: settings.services.search.provider,
        apiKey: "",
        endpoint: settings.services.search.endpoint,
        apiKeys: {},
      },
      server: {
        url: settings.services.server.url,
        authMode: settings.services.server.authMode,
        username: "",
        password: "",
        token: "",
      },
    },
  });
}

export async function createConfigExport(
  database: DuoFlowDatabase,
  settings: SettingsSnapshot,
  createdAt = Date.now(),
): Promise<ConfigPortable> {
  const [memories, allGlobalState] = await Promise.all([
    database.memories.toArray(),
    database.globalState.toArray(),
  ]);
  const skillGuides = allGlobalState.filter((row) => row.key.startsWith(SKILL_GUIDE_KEY_PREFIX));
  return ConfigPortableSchema.parse({
    schemaVersion: 1,
    kind: "duoflow-config",
    createdAt,
    settings: desensitizedSettings(settings),
    memories,
    skillGuides,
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
): Promise<ConfigImportSummary> {
  const incoming = parseConfigExport(raw);
  const current = await settingsStore.getSnapshot();

  const nextSettings = SettingsSnapshotSchema.parse(
    mode === "replace"
      ? {
          ...incoming.settings,
          providers: mergeProviderProfiles(
            current.providers,
            incoming.settings.providers,
            "replace",
          ),
          services: {
            ...incoming.settings.services,
            search: {
              ...incoming.settings.services.search,
              apiKey:
                current.services.search.apiKeys?.[incoming.settings.services.search.provider] ??
                (incoming.settings.services.search.provider === current.services.search.provider
                  ? current.services.search.apiKey
                  : ""),
              apiKeys: current.services.search.apiKeys ?? {},
            },
            server: {
              ...incoming.settings.services.server,
              username: current.services.server.username,
              password: current.services.server.password,
              token: current.services.server.token,
            },
          },
          permissions: current.permissions,
        }
      : {
          ...current,
          agent: { ...current.agent, ...incoming.settings.agent },
          capabilities: { ...current.capabilities, ...incoming.settings.capabilities },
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
            companion: {
              ...current.services.companion,
              ...incoming.settings.services.companion,
            },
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
            globalToolsRaw:
              incoming.settings.extensions.globalToolsRaw || current.extensions.globalToolsRaw,
            sitePrompts: {
              ...current.extensions.sitePrompts,
              ...incoming.settings.extensions.sitePrompts,
            },
            siteToolsRaw: {
              ...current.extensions.siteToolsRaw,
              ...incoming.settings.extensions.siteToolsRaw,
            },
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
  });

  return {
    mode,
    profiles: incoming.settings.providers.profiles.length,
    memories: incoming.memories.length,
    skills: incomingSkillGuides.length,
  };
}
