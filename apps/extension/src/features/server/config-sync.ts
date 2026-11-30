import {
  type MemoryEntry,
  MemoryEntrySchema,
  type ServerSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type StoredSkill,
  StoredSkillSchema,
} from "@duoflow/contracts";
import { z } from "zod";

import {
  type DuoFlowDatabase,
  type GlobalStateRecord,
  GlobalStateRecordSchema,
} from "../../platform/storage/database";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import { SHARED_STORE_DATABASE_KEY } from "../agent/shared-store";
import type { ServerClient } from "./client";
import type { ServerRouteSettings } from "./routes";
import { ServerHttpError } from "./types";

export const CONFIG_SYNC_KDF_ITERATIONS = 310_000;
const CONFIG_SYNC_DOMAIN_TAG = "duoflow-cloud-config-v1";
const SKILL_GUIDE_KEY_PREFIX = "skill-guide:";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const ConfigSyncSummarySchema = z
  .object({
    providerCount: z.number().int().nonnegative(),
    memoryCount: z.number().int().nonnegative(),
    skillCount: z.number().int().nonnegative(),
    skillGuideCount: z.number().int().nonnegative().default(0),
    hookCount: z.number().int().nonnegative().default(0),
    automationCount: z.number().int().nonnegative().default(0),
    deviceName: z.string().max(120).optional(),
    extensionVersion: z.string().max(40).optional(),
  })
  .strict();

export type ConfigSyncSummary = z.infer<typeof ConfigSyncSummarySchema>;

export const ConfigSyncVersionIdSchema = z.union([
  z.string().regex(/^\d{1,16}(?:-[a-f0-9]{8})?$/),
  z.number().int().positive(),
]);

export const ConfigSyncHistoryItemSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    updatedAt: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    summary: ConfigSyncSummarySchema,
  })
  .strict();

export type ConfigSyncHistoryItem = z.infer<typeof ConfigSyncHistoryItemSchema>;

export const ConfigSyncEnvelopeSchema = z
  .object({
    version: z.literal(1),
    kdf: z.literal("PBKDF2-SHA256"),
    iterations: z.number().int().min(100_000).max(1_000_000),
    cipher: z.literal("AES-256-GCM"),
    salt: z.string().min(16).max(256),
    iv: z.string().min(12).max(128),
    ciphertext: z.string().min(16).max(1_800_000),
    updatedAt: z.number().int().positive(),
    summary: ConfigSyncSummarySchema,
  })
  .strict();

export type ConfigSyncEnvelope = z.infer<typeof ConfigSyncEnvelopeSchema>;

export const ConfigSyncPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("duoflow-cloud-config"),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    memories: z.array(MemoryEntrySchema).default([]),
    skills: z.array(StoredSkillSchema).default([]),
    globalState: z.array(GlobalStateRecordSchema).default([]),
    lifecycleHooks: z.array(z.unknown()).default([]),
    pageAutomations: z.array(z.unknown()).default([]),
  })
  .strict();

export type ConfigSyncPayload = z.infer<typeof ConfigSyncPayloadSchema>;

export const ConfigSyncStatusResultSchema = z.discriminatedUnion("found", [
  z
    .object({
      found: z.literal(false),
      history: z.array(ConfigSyncHistoryItemSchema).default([]),
      localSummary: ConfigSyncSummarySchema,
    })
    .strict(),
  z
    .object({
      found: z.literal(true),
      id: z.string().min(1).max(64).optional(),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
      history: z.array(ConfigSyncHistoryItemSchema).default([]),
      localSummary: ConfigSyncSummarySchema,
    })
    .strict(),
]);

export type ConfigSyncStatusResult = z.infer<typeof ConfigSyncStatusResultSchema>;

export const ConfigSyncPushResultSchema = z
  .object({
    ok: z.literal(true),
    id: z.string().min(1).max(64).optional(),
    updatedAt: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    summary: ConfigSyncSummarySchema,
    historyCount: z.number().int().nonnegative().default(0),
  })
  .strict();

export type ConfigSyncPushResult = z.infer<typeof ConfigSyncPushResultSchema>;

export const ConfigSyncDeleteResultSchema = z
  .object({
    ok: z.literal(true),
    deleted: z.boolean(),
  })
  .strict();

export type ConfigSyncDeleteResult = z.infer<typeof ConfigSyncDeleteResultSchema>;

export const ConfigSyncPullModeSchema = z.enum(["replace", "merge"]);
export type ConfigSyncPullMode = z.infer<typeof ConfigSyncPullModeSchema>;

export const ConfigSyncPullResultSchema = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }).strict(),
  z
    .object({
      found: z.literal(true),
      id: z.string().min(1).max(64).optional(),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
      history: z.array(ConfigSyncHistoryItemSchema).default([]),
      settings: SettingsSnapshotSchema,
    })
    .strict(),
]);

export type ConfigSyncPullResult = z.infer<typeof ConfigSyncPullResultSchema>;

const ServerConfigSyncGetResponseSchema = z.discriminatedUnion("found", [
  z
    .object({
      ok: z.literal(true),
      found: z.literal(false),
      history: z.array(ConfigSyncHistoryItemSchema).default([]),
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      found: z.literal(true),
      id: z.string().min(1).max(64).optional(),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
      history: z.array(ConfigSyncHistoryItemSchema).default([]),
      envelope: ConfigSyncEnvelopeSchema.optional(),
    })
    .strict(),
]);

export interface ConfigSyncStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface ServerConfigSyncDeps {
  readonly client: ServerClient;
  readonly settings: ServerRouteSettings;
  readonly database: Pick<DuoFlowDatabase, "memories" | "skills" | "globalState" | "transaction">;
  readonly storageArea: ConfigSyncStorageArea;
  readonly extensionVersion?: string;
  readonly iterations?: number;
}

export interface ConfigSyncPushOptions {
  readonly expectedUpdatedAt?: number | undefined;
}

export interface ConfigSyncPullOptions {
  readonly mode?: ConfigSyncPullMode | undefined;
  readonly version?: string | number | undefined;
}

export interface ConfigSyncDeleteOptions {
  readonly version?: string | number | undefined;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isSyncedGlobalStateKey(key: string): boolean {
  return key.startsWith(SKILL_GUIDE_KEY_PREFIX) || key === SHARED_STORE_DATABASE_KEY;
}

export function canonicalServerOrigin(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error("Server 地址未配置");
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    throw new Error("Server 地址格式无效");
  }
}

export function serverCredentialSecret(server: ServerSettings): string {
  if (server.authMode === "token") {
    const token = server.token.trim();
    if (!token) throw new Error("请先配置 Server Token 再使用加密云同步");
    return token;
  }
  const combined = `${server.username}:${server.password}`;
  if (!server.username.trim() && !server.password) {
    throw new Error("请先配置 Server 用户名与密码再使用加密云同步");
  }
  return combined;
}

async function deriveAesKey(
  secret: string,
  origin: string,
  saltHex: string,
  iterations: number,
  usage: KeyUsage[],
): Promise<CryptoKey> {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const saltBytes = textEncoder.encode(`${CONFIG_SYNC_DOMAIN_TAG}:${origin}:${saltHex}`);
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usage,
  );
}

export async function encryptConfigSyncPayload(
  payload: ConfigSyncPayload,
  server: ServerSettings,
  summary: ConfigSyncSummary,
  options: { iterations?: number; updatedAt?: number } = {},
): Promise<ConfigSyncEnvelope> {
  const origin = canonicalServerOrigin(server.url);
  const secret = serverCredentialSecret(server);
  const iterations = options.iterations ?? CONFIG_SYNC_KDF_ITERATIONS;
  const salt = randomHex(16);
  const ivBytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(ivBytes);
  const key = await deriveAesKey(secret, origin, salt, iterations, ["encrypt"]);
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: ivBytes,
      additionalData: textEncoder.encode(CONFIG_SYNC_DOMAIN_TAG),
    },
    key,
    plaintext,
  );
  return ConfigSyncEnvelopeSchema.parse({
    version: 1,
    kdf: "PBKDF2-SHA256",
    iterations,
    cipher: "AES-256-GCM",
    salt,
    iv: bytesToBase64(ivBytes),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    updatedAt: options.updatedAt ?? Date.now(),
    summary,
  });
}

export async function decryptConfigSyncEnvelope(
  envelope: ConfigSyncEnvelope,
  server: ServerSettings,
): Promise<ConfigSyncPayload> {
  const origin = canonicalServerOrigin(server.url);
  const secret = serverCredentialSecret(server);
  const key = await deriveAesKey(secret, origin, envelope.salt, envelope.iterations, ["decrypt"]);
  let decrypted: ArrayBuffer;
  try {
    decrypted = await globalThis.crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: base64ToBytes(envelope.iv) as BufferSource,
        additionalData: textEncoder.encode(CONFIG_SYNC_DOMAIN_TAG),
      },
      key,
      base64ToBytes(envelope.ciphertext) as BufferSource,
    );
  } catch {
    throw new Error("解密失败：当前 Server Token 或域名与云端配置加密时使用的凭据不一致");
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(textDecoder.decode(decrypted));
  } catch {
    throw new Error("云端配置解密后格式无效");
  }
  const parsed = ConfigSyncPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error("云端配置数据结构不兼容");
  }
  return parsed.data;
}

function scrubServerConnection(settings: SettingsSnapshot): SettingsSnapshot {
  const defaultStorageProvider = settings.services.server.defaultStorageProvider;
  return SettingsSnapshotSchema.parse({
    ...settings,
    services: {
      ...settings.services,
      server: {
        url: "",
        authMode: "token",
        username: "",
        password: "",
        token: "",
        ...(defaultStorageProvider === undefined ? {} : { defaultStorageProvider }),
      },
    },
  });
}

function arrayOrEmpty(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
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

function mergeMemoryRecords(existing: MemoryEntry[], incoming: MemoryEntry[]): MemoryEntry[] {
  const byId = new Map<string, MemoryEntry>();
  for (const entry of existing) byId.set(entry.id, entry);
  for (const entry of incoming) byId.set(entry.id, entry);
  return [...byId.values()];
}

function mergeSiteMemoryRecords(
  existing: Record<string, MemoryEntry[]>,
  incoming: Record<string, MemoryEntry[]>,
): Record<string, MemoryEntry[]> {
  const sites = new Set([...Object.keys(existing), ...Object.keys(incoming)]);
  return Object.fromEntries(
    [...sites].map((site) => [
      site,
      mergeMemoryRecords(existing[site] ?? [], incoming[site] ?? []),
    ]),
  );
}

function mergePermissionDomain<T extends { enabled: boolean }>(current: T, incoming: T): T {
  return current.enabled ? current : incoming.enabled ? incoming : current;
}

function buildRestoredSettings(
  current: SettingsSnapshot,
  incoming: SettingsSnapshot,
  mode: ConfigSyncPullMode,
): SettingsSnapshot {
  const preservedClientName = current.permissions.remoteControl.clientName?.trim();
  const mergedServer: ServerSettings = {
    ...current.services.server,
    ...(incoming.services.server.defaultStorageProvider === undefined
      ? {}
      : { defaultStorageProvider: incoming.services.server.defaultStorageProvider }),
  };

  if (mode === "replace") {
    return SettingsSnapshotSchema.parse({
      ...incoming,
      permissions: {
        ...incoming.permissions,
        remoteControl: {
          ...incoming.permissions.remoteControl,
          ...(preservedClientName ? { clientName: preservedClientName } : {}),
        },
      },
      services: {
        ...incoming.services,
        // Always keep the active device's Server URL & credentials intact.
        server: mergedServer,
      },
    });
  }

  const mergedProfiles = new Map(current.providers.profiles.map((p) => [p.id, p]));
  for (const profile of incoming.providers.profiles) {
    mergedProfiles.set(profile.id, profile);
  }
  const mergedSiteOverrides = { ...current.providers.siteOverrides };
  for (const [site, override] of Object.entries(incoming.providers.siteOverrides)) {
    mergedSiteOverrides[site] = {
      ...mergedSiteOverrides[site],
      ...override,
    };
  }
  const mergedSearchApiKeys =
    current.services.search.apiKeys || incoming.services.search.apiKeys
      ? {
          ...current.services.search.apiKeys,
          ...Object.fromEntries(
            Object.entries(incoming.services.search.apiKeys ?? {}).filter(([, value]) =>
              Boolean(value),
            ),
          ),
        }
      : undefined;

  const mergedRemoteControl = mergePermissionDomain(
    current.permissions.remoteControl,
    incoming.permissions.remoteControl,
  );

  return SettingsSnapshotSchema.parse({
    ...current,
    agent: { ...current.agent, ...incoming.agent },
    capabilities: { ...current.capabilities, ...incoming.capabilities },
    shortcuts: {
      ...current.shortcuts,
      ...incoming.shortcuts,
      hostSelectionBySite: {
        ...current.shortcuts.hostSelectionBySite,
        ...incoming.shortcuts.hostSelectionBySite,
      },
    },
    pageLayout: { ...current.pageLayout, ...incoming.pageLayout },
    providers: {
      ...current.providers,
      activeProfileId: current.providers.activeProfileId || incoming.providers.activeProfileId,
      profiles: [...mergedProfiles.values()],
      siteOverrides: mergedSiteOverrides,
    },
    services: {
      ...current.services,
      search: {
        ...current.services.search,
        ...incoming.services.search,
        apiKey: incoming.services.search.apiKey || current.services.search.apiKey,
        endpoint: incoming.services.search.endpoint || current.services.search.endpoint,
        ...(mergedSearchApiKeys === undefined ? {} : { apiKeys: mergedSearchApiKeys }),
      },
      companion: {
        ...current.services.companion,
        ...incoming.services.companion,
      },
      drive: {
        ...current.services.drive,
        ...incoming.services.drive,
        clientId: incoming.services.drive.clientId || current.services.drive.clientId,
      },
      archive: {
        ...current.services.archive,
        ...incoming.services.archive,
        backupProvider:
          incoming.services.archive.backupProvider || current.services.archive.backupProvider,
      },
      server: mergedServer,
    },
    extensions: {
      ...current.extensions,
      systemPrompt: incoming.extensions.systemPrompt || current.extensions.systemPrompt,
      globalMemory: incoming.extensions.globalMemory || current.extensions.globalMemory,
      globalToolsRaw: incoming.extensions.globalToolsRaw || current.extensions.globalToolsRaw,
      systemPromptOverrides: {
        ...current.extensions.systemPromptOverrides,
        ...incoming.extensions.systemPromptOverrides,
      },
      sitePrompts: {
        ...current.extensions.sitePrompts,
        ...incoming.extensions.sitePrompts,
      },
      siteToolsRaw: {
        ...current.extensions.siteToolsRaw,
        ...incoming.extensions.siteToolsRaw,
      },
      siteMemory: {
        ...current.extensions.siteMemory,
        ...incoming.extensions.siteMemory,
      },
      globalMemoryRecords: mergeMemoryRecords(
        current.extensions.globalMemoryRecords,
        incoming.extensions.globalMemoryRecords,
      ),
      siteMemoryRecords: mergeSiteMemoryRecords(
        current.extensions.siteMemoryRecords,
        incoming.extensions.siteMemoryRecords,
      ),
      siteAgentOverrides: {
        ...current.extensions.siteAgentOverrides,
        ...incoming.extensions.siteAgentOverrides,
      },
    },
    permissions: {
      remoteControl: {
        ...mergedRemoteControl,
        ...(preservedClientName ? { clientName: preservedClientName } : {}),
      },
      browserControl: mergePermissionDomain(
        current.permissions.browserControl,
        incoming.permissions.browserControl,
      ),
      pageSource: mergePermissionDomain(
        current.permissions.pageSource,
        incoming.permissions.pageSource,
      ),
      enhancedControl: mergePermissionDomain(
        current.permissions.enhancedControl,
        incoming.permissions.enhancedControl,
      ),
      pageExtensions: mergePermissionDomain(
        current.permissions.pageExtensions,
        incoming.permissions.pageExtensions,
      ),
      companion: mergePermissionDomain(
        current.permissions.companion,
        incoming.permissions.companion,
      ),
    },
  });
}

export class ServerConfigSyncService {
  private readonly client: ServerClient;
  private readonly settings: ServerRouteSettings;
  private readonly database: Pick<
    DuoFlowDatabase,
    "memories" | "skills" | "globalState" | "transaction"
  >;
  private readonly storageArea: ConfigSyncStorageArea;
  private readonly extensionVersion: string | undefined;
  private readonly iterations: number;

  constructor(deps: ServerConfigSyncDeps) {
    this.client = deps.client;
    this.settings = deps.settings;
    this.database = deps.database;
    this.storageArea = deps.storageArea;
    this.extensionVersion = deps.extensionVersion;
    this.iterations = deps.iterations ?? CONFIG_SYNC_KDF_ITERATIONS;
  }

  private async collectLocalState(snapshot: SettingsSnapshot): Promise<{
    memories: MemoryEntry[];
    skills: StoredSkill[];
    globalState: GlobalStateRecord[];
    lifecycleHooks: unknown[];
    pageAutomations: unknown[];
    summary: ConfigSyncSummary;
  }> {
    const [memories, skills, allGlobalState, storedRuntime] = await Promise.all([
      this.database.memories.toArray(),
      this.database.skills.toArray(),
      this.database.globalState.toArray(),
      this.storageArea.get([LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]),
    ]);
    const globalState = allGlobalState.filter((row) => isSyncedGlobalStateKey(row.key));
    const skillGuideCount = globalState.filter((row) =>
      row.key.startsWith(SKILL_GUIDE_KEY_PREFIX),
    ).length;
    const lifecycleHooks = arrayOrEmpty(storedRuntime[LIFECYCLE_HOOK_STORAGE_KEY]);
    const pageAutomations = arrayOrEmpty(storedRuntime[PAGE_AUTOMATION_STORAGE_KEY]);
    const deviceName = snapshot.permissions.remoteControl.clientName?.trim();
    const summary = ConfigSyncSummarySchema.parse({
      providerCount: snapshot.providers.profiles.length,
      memoryCount: memories.length,
      skillCount: skills.length,
      skillGuideCount,
      hookCount: lifecycleHooks.length,
      automationCount: pageAutomations.length,
      ...(deviceName ? { deviceName } : {}),
      ...(this.extensionVersion ? { extensionVersion: this.extensionVersion } : {}),
    });
    return { memories, skills, globalState, lifecycleHooks, pageAutomations, summary };
  }

  async status(): Promise<ConfigSyncStatusResult> {
    const snapshot = await this.settings.getSnapshot();
    const [raw, local] = await Promise.all([
      this.client.getJson(snapshot.services.server, "/config-sync?metaOnly=1"),
      this.collectLocalState(snapshot),
    ]);
    const parsed = ServerConfigSyncGetResponseSchema.parse(raw);
    if (!parsed.found) {
      return { found: false, history: parsed.history, localSummary: local.summary };
    }
    return {
      found: true,
      ...(parsed.id === undefined ? {} : { id: parsed.id }),
      updatedAt: parsed.updatedAt,
      sizeBytes: parsed.sizeBytes,
      summary: parsed.summary,
      history: parsed.history,
      localSummary: local.summary,
    };
  }

  async push(options: ConfigSyncPushOptions = {}): Promise<ConfigSyncPushResult> {
    const snapshot = await this.settings.getSnapshot();
    const local = await this.collectLocalState(snapshot);
    const now = Date.now();
    const payload = ConfigSyncPayloadSchema.parse({
      schemaVersion: 1,
      kind: "duoflow-cloud-config",
      createdAt: now,
      settings: scrubServerConnection(snapshot),
      memories: local.memories,
      skills: local.skills,
      globalState: local.globalState,
      lifecycleHooks: local.lifecycleHooks,
      pageAutomations: local.pageAutomations,
    });
    const envelope = await encryptConfigSyncPayload(
      payload,
      snapshot.services.server,
      local.summary,
      {
        iterations: this.iterations,
        updatedAt: now,
      },
    );
    const endpoint =
      options.expectedUpdatedAt !== undefined
        ? `/config-sync?expectedUpdatedAt=${encodeURIComponent(String(options.expectedUpdatedAt))}`
        : "/config-sync";
    try {
      const raw = await this.client.requestJson(
        snapshot.services.server,
        endpoint,
        "PUT",
        envelope,
        undefined,
        { timeoutMs: 20_000 },
      );
      return ConfigSyncPushResultSchema.parse(raw);
    } catch (error) {
      if (error instanceof ServerHttpError && error.status === 409) {
        throw new Error("云端配置已被其他设备更新，请先刷新状态或还原后再上传");
      }
      throw error;
    }
  }

  async pull(options: ConfigSyncPullOptions = {}): Promise<ConfigSyncPullResult> {
    const mode: ConfigSyncPullMode = options.mode ?? "replace";
    const current = await this.settings.getSnapshot();
    const endpoint =
      options.version !== undefined
        ? `/config-sync?version=${encodeURIComponent(String(options.version))}`
        : "/config-sync";
    const raw = await this.client.getJson(current.services.server, endpoint, undefined, {
      timeoutMs: 20_000,
    });
    const parsed = ServerConfigSyncGetResponseSchema.parse(raw);
    if (!parsed.found) return { found: false };
    if (!parsed.envelope) throw new Error("云端配置响应缺少加密载荷");

    const payload = await decryptConfigSyncEnvelope(parsed.envelope, current.services.server);
    const nextSettings = buildRestoredSettings(current, payload.settings, mode);

    const [prevMemories, prevSkills, allPrevGlobalState, prevRuntime] = await Promise.all([
      this.database.memories.toArray(),
      this.database.skills.toArray(),
      this.database.globalState.toArray(),
      this.storageArea.get([LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]),
    ]);
    const prevGlobalState = allPrevGlobalState.filter((row) => isSyncedGlobalStateKey(row.key));

    const nextHooks =
      mode === "merge"
        ? mergeById(arrayOrEmpty(prevRuntime[LIFECYCLE_HOOK_STORAGE_KEY]), payload.lifecycleHooks)
        : payload.lifecycleHooks;
    const nextAutomations =
      mode === "merge"
        ? mergeById(arrayOrEmpty(prevRuntime[PAGE_AUTOMATION_STORAGE_KEY]), payload.pageAutomations)
        : payload.pageAutomations;

    let persistedSettings: SettingsSnapshot;
    try {
      persistedSettings = await this.settings.replaceSnapshot(nextSettings, {
        includeIncomingSecretsAndPermissions: true,
      });
      await this.database.transaction(
        "rw",
        this.database.memories,
        this.database.skills,
        this.database.globalState,
        async () => {
          if (mode === "replace") {
            await this.database.memories.clear();
            await this.database.skills.clear();
            if (prevGlobalState.length > 0) {
              await this.database.globalState.bulkDelete(prevGlobalState.map((row) => row.key));
            }
          }
          if (payload.memories.length > 0) {
            await this.database.memories.bulkPut(payload.memories as MemoryEntry[]);
          }
          if (payload.skills.length > 0) {
            await this.database.skills.bulkPut(payload.skills as StoredSkill[]);
          }
          const syncedRows = payload.globalState.filter((row) => isSyncedGlobalStateKey(row.key));
          if (syncedRows.length > 0) {
            await this.database.globalState.bulkPut(syncedRows as GlobalStateRecord[]);
          }
        },
      );
      await this.restoreStorageList(LIFECYCLE_HOOK_STORAGE_KEY, nextHooks);
      await this.restoreStorageList(PAGE_AUTOMATION_STORAGE_KEY, nextAutomations);
    } catch (error) {
      await this.rollback(current, prevMemories, prevSkills, prevGlobalState, prevRuntime).catch(
        () => undefined,
      );
      throw error;
    }

    return {
      found: true,
      ...(parsed.id === undefined ? {} : { id: parsed.id }),
      updatedAt: parsed.updatedAt,
      sizeBytes: parsed.sizeBytes,
      summary: parsed.summary,
      history: parsed.history,
      settings: persistedSettings,
    };
  }

  async delete(options: ConfigSyncDeleteOptions = {}): Promise<ConfigSyncDeleteResult> {
    const current = await this.settings.getSnapshot();
    const endpoint =
      options.version !== undefined
        ? `/config-sync?version=${encodeURIComponent(String(options.version))}`
        : "/config-sync";
    const raw = await this.client.requestJson(
      current.services.server,
      endpoint,
      "DELETE",
      undefined,
      undefined,
      { timeoutMs: 20_000 },
    );
    return ConfigSyncDeleteResultSchema.parse(raw);
  }

  private async restoreStorageList(key: string, items: unknown[]): Promise<void> {
    if (items.length > 0) {
      await this.storageArea.set({ [key]: items });
    } else {
      await this.storageArea.remove(key);
    }
  }

  private async rollback(
    prevSettings: SettingsSnapshot,
    prevMemories: MemoryEntry[],
    prevSkills: StoredSkill[],
    prevGlobalState: GlobalStateRecord[],
    prevRuntime: Record<string, unknown>,
  ): Promise<void> {
    await this.settings.replaceSnapshot(prevSettings, {
      includeIncomingSecretsAndPermissions: true,
    });
    await this.database.transaction(
      "rw",
      this.database.memories,
      this.database.skills,
      this.database.globalState,
      async () => {
        await this.database.memories.clear();
        await this.database.skills.clear();
        const currentSyncedKeys = (await this.database.globalState.toArray())
          .filter((row) => isSyncedGlobalStateKey(row.key))
          .map((row) => row.key);
        if (currentSyncedKeys.length > 0) {
          await this.database.globalState.bulkDelete(currentSyncedKeys);
        }
        if (prevMemories.length > 0) await this.database.memories.bulkPut(prevMemories);
        if (prevSkills.length > 0) await this.database.skills.bulkPut(prevSkills);
        if (prevGlobalState.length > 0) await this.database.globalState.bulkPut(prevGlobalState);
      },
    );
    for (const key of [LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]) {
      if (prevRuntime[key] !== undefined) {
        await this.storageArea.set({ [key]: prevRuntime[key] });
      } else {
        await this.storageArea.remove(key);
      }
    }
  }
}
