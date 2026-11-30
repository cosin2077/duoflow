import {
  type MemoryEntry,
  MemoryEntrySchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type StoredSkill,
  StoredSkillSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import { withoutProviderSecrets } from "../../platform/storage/provider-secrets";
import type { SettingsStore } from "../../platform/storage/settings";

export const ConfigPortableSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("duoflow-config"),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    memories: z.array(MemoryEntrySchema).default([]),
    skills: z.array(StoredSkillSchema).default([]),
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
        ...settings.services.search,
        apiKey: "",
      },
      server: {
        ...settings.services.server,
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
  const [memories, skills] = await Promise.all([
    database.memories.toArray(),
    database.skills.toArray(),
  ]);
  return ConfigPortableSchema.parse({
    schemaVersion: 1,
    kind: "duoflow-config",
    createdAt,
    settings: desensitizedSettings(settings),
    memories,
    skills,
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
  const existingSecrets = new Map(
    existing.profiles.filter((p) => Boolean(p.apiKey)).map((p) => [p.id, p.apiKey as string]),
  );
  const incomingWithPreservedSecrets = incoming.profiles.map((profile) => {
    const { apiKey: incomingKey, ...rest } = profile;
    const preservedKey = existingSecrets.get(profile.id) ?? incomingKey;
    return preservedKey ? { ...rest, apiKey: preservedKey } : rest;
  });

  if (mode === "replace") {
    return {
      ...incoming,
      profiles: incomingWithPreservedSecrets,
      siteOverrides: Object.fromEntries(
        Object.entries(incoming.siteOverrides).map(([site, override]) => [
          site,
          {
            ...override,
            ...(existing.siteOverrides[site]?.apiKey
              ? { apiKey: existing.siteOverrides[site].apiKey }
              : {}),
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
      ...(existing.siteOverrides[site]?.apiKey
        ? { apiKey: existing.siteOverrides[site].apiKey }
        : {}),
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
              apiKey: current.services.search.apiKey,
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
            systemPromptOverrides: {
              ...current.extensions.systemPromptOverrides,
              ...incoming.settings.extensions.systemPromptOverrides,
            },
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

  await database.transaction("rw", database.memories, database.skills, async () => {
    if (mode === "replace") {
      await database.memories.clear();
      await database.skills.clear();
    }
    if (incoming.memories.length > 0) {
      await database.memories.bulkPut(incoming.memories);
    }
    if (incoming.skills.length > 0) {
      await database.skills.bulkPut(incoming.skills);
    }
  });

  return {
    mode,
    profiles: incoming.settings.providers.profiles.length,
    memories: incoming.memories.length,
    skills: incoming.skills.length,
  };
}
