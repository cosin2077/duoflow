import {
  domainError,
  type MemoryEntry,
  MemoryEntrySchema,
  normalizeExcludedSitePattern,
  parseEvolvableArray,
  parseEvolvableRecord,
  type ServerSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type StarterTemplate,
} from "@duoflow/contracts";
import { z } from "zod";
import {
  type DuoFlowDatabase,
  type GlobalStateRecord,
  GlobalStateRecordSchema,
} from "../../platform/storage/database";
import { mergeCapabilities } from "../../platform/storage/provider-secrets";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { LifecycleHookInputSchema } from "../agent/lifecycle-hooks-schema";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import { PageAutomationRuleInputSchema } from "../agent/page-automation-schema";
import { SHARED_STORE_DATABASE_KEY } from "../agent/shared-store";
import { mergeSearchSettings } from "../search/config";
import type { ServerClient } from "./client";
import type { ServerRouteSettings } from "./routes";
import { ServerHttpError } from "./types";

export const CONFIG_SYNC_KDF_ITERATIONS = 310_000;
export const CONFIG_SYNC_SCHEMA_VERSION = 1;
const CONFIG_SYNC_DOMAIN_TAG = "duoflow-cloud-config-v1";
const SKILL_GUIDE_KEY_PREFIX = "skill-guide:";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const ConfigSyncSummarySchema = z.object({
  providerCount: z.number().int().nonnegative(),
  memoryCount: z.number().int().nonnegative(),
  skillGuideCount: z.number().int().nonnegative().default(0),
  hookCount: z.number().int().nonnegative().default(0),
  automationCount: z.number().int().nonnegative().default(0),
  deviceName: z.string().max(120).optional(),
  extensionVersion: z.string().max(40).optional(),
});

export type ConfigSyncSummary = z.infer<typeof ConfigSyncSummarySchema>;

export const ConfigSyncVersionIdSchema = z.string().regex(/^\d{1,16}-[a-f0-9]{8}$/);

export const ConfigSyncHistoryItemSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  updatedAt: z.number().int().positive(),
  sizeBytes: z.number().int().nonnegative(),
  summary: ConfigSyncSummarySchema,
});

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
    schemaVersion: z.literal(CONFIG_SYNC_SCHEMA_VERSION),
    kind: z.literal("duoflow-cloud-config"),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    memories: z.array(MemoryEntrySchema).default([]),
    globalState: z.array(GlobalStateRecordSchema).default([]),
    lifecycleHooks: z.array(LifecycleHookInputSchema).default([]),
    pageAutomations: z.array(PageAutomationRuleInputSchema).default([]),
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

export const ConfigSyncPushResultSchema = z.object({
  ok: z.literal(true),
  id: z.string().min(1).max(64).optional(),
  updatedAt: z.number().int().positive(),
  sizeBytes: z.number().int().nonnegative(),
  summary: ConfigSyncSummarySchema,
  historyCount: z.number().int().nonnegative().default(0),
});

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
  z.object({
    ok: z.literal(true),
    found: z.literal(false),
    history: z.array(ConfigSyncHistoryItemSchema).default([]),
  }),
  z.object({
    ok: z.literal(true),
    found: z.literal(true),
    id: z.string().min(1).max(64).optional(),
    updatedAt: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    summary: ConfigSyncSummarySchema,
    history: z.array(ConfigSyncHistoryItemSchema).default([]),
    envelope: ConfigSyncEnvelopeSchema.optional(),
  }),
]);

export interface ConfigSyncStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface ServerConfigSyncDeps {
  readonly client: ServerClient;
  readonly settings: ServerRouteSettings;
  readonly database: Pick<DuoFlowDatabase, "memories" | "globalState" | "transaction">;
  readonly storageArea: ConfigSyncStorageArea;
  readonly extensionVersion?: string;
  readonly iterations?: number;
}

export interface ConfigSyncPushOptions {
  readonly expectedUpdatedAt?: number | undefined;
}

export interface ConfigSyncPullOptions {
  readonly mode?: ConfigSyncPullMode | undefined;
  readonly version?: string | undefined;
}

export interface ConfigSyncDeleteOptions {
  readonly version?: string | undefined;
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

export async function encryptConfigSyncPayloadWithSecret(
  payload: ConfigSyncPayload,
  secret: string,
  domainContext: string,
  summary: ConfigSyncSummary,
  options: { iterations?: number; updatedAt?: number } = {},
): Promise<ConfigSyncEnvelope> {
  const iterations = options.iterations ?? CONFIG_SYNC_KDF_ITERATIONS;
  const salt = randomHex(16);
  const ivBytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(ivBytes);
  const key = await deriveAesKey(secret, domainContext, salt, iterations, ["encrypt"]);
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

export async function encryptConfigSyncPayload(
  payload: ConfigSyncPayload,
  server: ServerSettings,
  summary: ConfigSyncSummary,
  options: { iterations?: number; updatedAt?: number } = {},
): Promise<ConfigSyncEnvelope> {
  const origin = canonicalServerOrigin(server.url);
  const secret = serverCredentialSecret(server);
  return encryptConfigSyncPayloadWithSecret(payload, secret, origin, summary, options);
}

type ConfigSyncPayloadMigration = (payload: Record<string, unknown>) => Record<string, unknown>;

/**
 * Forward schema migration registry keyed by source `schemaVersion`.
 * When `CONFIG_SYNC_SCHEMA_VERSION` is bumped in a future release, register
 * a step here (e.g. `1: (v1) => ({ ...v1, schemaVersion: 2 })`) so backups
 * upgrade sequentially without polluting live schemas with retired fields.
 */
const CONFIG_SYNC_MIGRATIONS: Readonly<Record<number, ConfigSyncPayloadMigration>> = {};

function summarizeZodIssuePaths(error: z.ZodError): string {
  const paths = Array.from(
    new Set(
      error.issues
        .map((issue) => issue.path.map((segment) => String(segment)).join(".") || issue.code)
        .filter(Boolean),
    ),
  ).slice(0, 5);
  return paths.join(", ");
}

export function evolveConfigSyncPayload(
  raw: unknown,
  migrations: Readonly<Record<number, ConfigSyncPayloadMigration>> = CONFIG_SYNC_MIGRATIONS,
): ConfigSyncPayload {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw domainError("INVALID_MESSAGE", "云端配置数据结构不兼容");
  }
  const source = raw as Record<string, unknown>;
  if (source.kind !== "duoflow-cloud-config") {
    throw domainError("INVALID_MESSAGE", "云端配置数据结构不兼容（kind）");
  }
  const rawVersion = source.schemaVersion;
  if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion) || rawVersion < 1) {
    throw domainError("INVALID_MESSAGE", "云端配置数据结构不兼容（schemaVersion）");
  }
  if (rawVersion > CONFIG_SYNC_SCHEMA_VERSION) {
    throw domainError(
      "INVALID_MESSAGE",
      `云端备份版本（v${rawVersion}）高于当前扩展支持的版本（v${CONFIG_SYNC_SCHEMA_VERSION}），请先升级扩展后再还原`,
    );
  }

  let migrated: Record<string, unknown> = { ...source };
  let version = rawVersion;
  while (version < CONFIG_SYNC_SCHEMA_VERSION) {
    const migrate = migrations[version];
    if (!migrate) {
      throw domainError(
        "INVALID_MESSAGE",
        `云端备份版本（v${version}）缺少向 v${CONFIG_SYNC_SCHEMA_VERSION} 的迁移步骤`,
      );
    }
    migrated = migrate(migrated);
    version += 1;
  }

  const evolvedSettings = parseEvolvableRecord(SettingsSnapshotSchema, migrated.settings, {
    pruneInvalidFields: true,
  });
  if (!evolvedSettings.success) {
    const paths = summarizeZodIssuePaths(evolvedSettings.error);
    throw domainError(
      "INVALID_MESSAGE",
      paths ? `云端配置数据结构不兼容（settings: ${paths}）` : "云端配置数据结构不兼容",
    );
  }

  const normalized: Record<string, unknown> = {
    ...migrated,
    schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
    settings: evolvedSettings.data,
    memories: parseEvolvableArray(MemoryEntrySchema, migrated.memories).items,
    globalState: parseEvolvableArray(GlobalStateRecordSchema, migrated.globalState).items,
    lifecycleHooks: parseEvolvableArray(LifecycleHookInputSchema, migrated.lifecycleHooks).items,
    pageAutomations: parseEvolvableArray(PageAutomationRuleInputSchema, migrated.pageAutomations)
      .items,
  };

  const parsed = parseEvolvableRecord(ConfigSyncPayloadSchema, normalized);
  if (!parsed.success) {
    const paths = summarizeZodIssuePaths(parsed.error);
    throw domainError(
      "INVALID_MESSAGE",
      paths ? `云端配置数据结构不兼容（${paths}）` : "云端配置数据结构不兼容",
    );
  }
  return parsed.data;
}

export async function decryptConfigSyncEnvelopeWithSecret(
  envelope: ConfigSyncEnvelope,
  secret: string,
  domainContext: string,
  mismatchMessage = "解密失败：同步口令或凭据与云端加密配置不一致",
): Promise<ConfigSyncPayload> {
  const key = await deriveAesKey(secret, domainContext, envelope.salt, envelope.iterations, [
    "decrypt",
  ]);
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
    throw domainError("PERMISSION_DENIED", mismatchMessage);
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(textDecoder.decode(decrypted));
  } catch {
    throw domainError("INVALID_MESSAGE", "云端配置解密后格式无效");
  }
  return evolveConfigSyncPayload(parsedJson);
}

export async function decryptConfigSyncEnvelope(
  envelope: ConfigSyncEnvelope,
  server: ServerSettings,
): Promise<ConfigSyncPayload> {
  const origin = canonicalServerOrigin(server.url);
  const secret = serverCredentialSecret(server);
  return decryptConfigSyncEnvelopeWithSecret(
    envelope,
    secret,
    origin,
    "解密失败：当前 Server Token 或域名与云端配置加密时使用的凭据不一致",
  );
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

function mergePermissionDomain<T extends { enabled: boolean }>(current: T, incoming: T): T {
  return current.enabled ? current : incoming.enabled ? incoming : current;
}

function hasServerConnection(server: ServerSettings): boolean {
  return Boolean(
    server.url.trim() || server.token.trim() || server.password || server.username.trim(),
  );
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

function mergeExcludedSitePatterns(
  current: readonly string[],
  incoming: readonly string[],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of [...current, ...incoming]) {
    const normalized = normalizeExcludedSitePattern(raw);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(raw);
    if (result.length >= 200) break;
  }
  return result;
}

function buildRestoredSettings(
  current: SettingsSnapshot,
  incoming: SettingsSnapshot,
  mode: ConfigSyncPullMode,
  options: { includeServerConnection?: boolean } = {},
): SettingsSnapshot {
  const preservedClientName = current.permissions.remoteControl.clientName?.trim();
  const incomingHasServer = hasServerConnection(incoming.services.server);
  const currentHasServer = hasServerConnection(current.services.server);
  const mergedServer: ServerSettings =
    options.includeServerConnection &&
    incomingHasServer &&
    (mode === "replace" || !currentHasServer)
      ? {
          ...incoming.services.server,
          ...(incoming.services.server.defaultStorageProvider === undefined &&
          current.services.server.defaultStorageProvider !== undefined
            ? { defaultStorageProvider: current.services.server.defaultStorageProvider }
            : {}),
        }
      : {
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
        // Keep the active device's Server URL & credentials for Server sync;
        // GitHub sync restores them when the incoming snapshot carries them.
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
  const mergedRemoteControl = mergePermissionDomain(
    current.permissions.remoteControl,
    incoming.permissions.remoteControl,
  );

  return SettingsSnapshotSchema.parse({
    ...current,
    agent: {
      ...current.agent,
      ...incoming.agent,
      starterTemplates: mergeStarterTemplates(
        current.agent.starterTemplates,
        incoming.agent.starterTemplates,
      ),
      excludedSitePatterns: mergeExcludedSitePatterns(
        current.agent.excludedSitePatterns,
        incoming.agent.excludedSitePatterns,
      ),
    },
    capabilities: mergeCapabilities(current.capabilities, incoming.capabilities),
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
      search: mergeSearchSettings(current.services.search, incoming.services.search),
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

export interface LocalConfigSyncState {
  readonly memories: MemoryEntry[];
  readonly globalState: GlobalStateRecord[];
  readonly lifecycleHooks: ConfigSyncPayload["lifecycleHooks"];
  readonly pageAutomations: ConfigSyncPayload["pageAutomations"];
  readonly summary: ConfigSyncSummary;
}

export async function collectLocalConfigSyncState(
  snapshot: SettingsSnapshot,
  deps: {
    readonly database: Pick<DuoFlowDatabase, "memories" | "globalState">;
    readonly storageArea: ConfigSyncStorageArea;
    readonly extensionVersion?: string | undefined;
  },
): Promise<LocalConfigSyncState> {
  const [memories, allGlobalState, storedRuntime] = await Promise.all([
    deps.database.memories.toArray(),
    deps.database.globalState.toArray(),
    deps.storageArea.get([LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]),
  ]);
  const globalState = allGlobalState.filter((row) => isSyncedGlobalStateKey(row.key));
  const skillGuideCount = globalState.filter((row) =>
    row.key.startsWith(SKILL_GUIDE_KEY_PREFIX),
  ).length;
  const lifecycleHooks = arrayOrEmpty(storedRuntime[LIFECYCLE_HOOK_STORAGE_KEY]).flatMap((item) => {
    const parsed = LifecycleHookInputSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  const pageAutomations = arrayOrEmpty(storedRuntime[PAGE_AUTOMATION_STORAGE_KEY]).flatMap(
    (item) => {
      const parsed = PageAutomationRuleInputSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    },
  );
  const deviceName = snapshot.permissions.remoteControl.clientName?.trim();
  const summary = ConfigSyncSummarySchema.parse({
    providerCount: snapshot.providers.profiles.length,
    memoryCount: memories.length,
    skillGuideCount,
    hookCount: lifecycleHooks.length,
    automationCount: pageAutomations.length,
    ...(deviceName ? { deviceName } : {}),
    ...(deps.extensionVersion ? { extensionVersion: deps.extensionVersion } : {}),
  });
  return { memories, globalState, lifecycleHooks, pageAutomations, summary };
}

export function buildConfigSyncPayload(
  snapshot: SettingsSnapshot,
  local: LocalConfigSyncState,
  createdAt = Date.now(),
  options: { includeServerConnection?: boolean } = {},
): ConfigSyncPayload {
  return ConfigSyncPayloadSchema.parse({
    schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
    kind: "duoflow-cloud-config",
    createdAt,
    settings: options.includeServerConnection ? snapshot : scrubServerConnection(snapshot),
    memories: local.memories,
    globalState: local.globalState,
    lifecycleHooks: local.lifecycleHooks,
    pageAutomations: local.pageAutomations,
  });
}

async function restoreSyncedStorageList(
  storageArea: ConfigSyncStorageArea,
  key: string,
  items: unknown[],
): Promise<void> {
  if (items.length > 0) {
    await storageArea.set({ [key]: items });
  } else {
    await storageArea.remove(key);
  }
}

async function rollbackRestoredConfigSync(
  deps: {
    readonly settings: ServerRouteSettings;
    readonly database: Pick<DuoFlowDatabase, "memories" | "globalState" | "transaction">;
    readonly storageArea: ConfigSyncStorageArea;
  },
  prevSettings: SettingsSnapshot,
  prevMemories: MemoryEntry[],
  prevGlobalState: GlobalStateRecord[],
  prevRuntime: Record<string, unknown>,
): Promise<void> {
  await deps.settings.replaceSnapshot(prevSettings, {
    includeIncomingSecretsAndPermissions: true,
  });
  await deps.database.transaction(
    "rw",
    deps.database.memories,
    deps.database.globalState,
    async () => {
      await deps.database.memories.clear();
      const currentSyncedKeys = (await deps.database.globalState.toArray())
        .filter((row) => isSyncedGlobalStateKey(row.key))
        .map((row) => row.key);
      if (currentSyncedKeys.length > 0) {
        await deps.database.globalState.bulkDelete(currentSyncedKeys);
      }
      if (prevMemories.length > 0) await deps.database.memories.bulkPut(prevMemories);
      if (prevGlobalState.length > 0) await deps.database.globalState.bulkPut(prevGlobalState);
    },
  );
  for (const key of [LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]) {
    if (prevRuntime[key] !== undefined) {
      await deps.storageArea.set({ [key]: prevRuntime[key] });
    } else {
      await deps.storageArea.remove(key);
    }
  }
}

export async function applyRestoredConfigSyncPayload(
  current: SettingsSnapshot,
  payload: ConfigSyncPayload,
  mode: ConfigSyncPullMode,
  deps: {
    readonly settings: ServerRouteSettings;
    readonly database: Pick<DuoFlowDatabase, "memories" | "globalState" | "transaction">;
    readonly storageArea: ConfigSyncStorageArea;
  },
  options: { includeServerConnection?: boolean } = {},
): Promise<SettingsSnapshot> {
  const nextSettings = buildRestoredSettings(current, payload.settings, mode, options);
  const [prevMemories, allPrevGlobalState, prevRuntime] = await Promise.all([
    deps.database.memories.toArray(),
    deps.database.globalState.toArray(),
    deps.storageArea.get([LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]),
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

  try {
    const persistedSettings = await deps.settings.replaceSnapshot(nextSettings, {
      includeIncomingSecretsAndPermissions: true,
    });
    await deps.database.transaction(
      "rw",
      deps.database.memories,
      deps.database.globalState,
      async () => {
        if (mode === "replace") {
          await deps.database.memories.clear();
          if (prevGlobalState.length > 0) {
            await deps.database.globalState.bulkDelete(prevGlobalState.map((row) => row.key));
          }
        }
        if (payload.memories.length > 0) {
          await deps.database.memories.bulkPut(payload.memories as MemoryEntry[]);
        }
        const syncedRows = payload.globalState.filter((row) => isSyncedGlobalStateKey(row.key));
        if (syncedRows.length > 0) {
          await deps.database.globalState.bulkPut(syncedRows as GlobalStateRecord[]);
        }
      },
    );
    await restoreSyncedStorageList(deps.storageArea, LIFECYCLE_HOOK_STORAGE_KEY, nextHooks);
    await restoreSyncedStorageList(deps.storageArea, PAGE_AUTOMATION_STORAGE_KEY, nextAutomations);
    return persistedSettings;
  } catch (error) {
    await rollbackRestoredConfigSync(
      deps,
      current,
      prevMemories,
      prevGlobalState,
      prevRuntime,
    ).catch(() => undefined);
    throw error;
  }
}

export class ServerConfigSyncService {
  private readonly client: ServerClient;
  private readonly settings: ServerRouteSettings;
  private readonly database: Pick<DuoFlowDatabase, "memories" | "globalState" | "transaction">;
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

  private async collectLocalState(snapshot: SettingsSnapshot): Promise<LocalConfigSyncState> {
    return collectLocalConfigSyncState(snapshot, {
      database: this.database,
      storageArea: this.storageArea,
      extensionVersion: this.extensionVersion,
    });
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
    const payload = buildConfigSyncPayload(snapshot, local, now);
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
    const persistedSettings = await applyRestoredConfigSyncPayload(current, payload, mode, {
      settings: this.settings,
      database: this.database,
      storageArea: this.storageArea,
    });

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
}
