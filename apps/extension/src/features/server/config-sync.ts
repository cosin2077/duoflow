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

import type { DuoFlowDatabase } from "../../platform/storage/database";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import type { ServerClient } from "./client";
import type { ServerRouteSettings } from "./routes";

export const CONFIG_SYNC_KDF_ITERATIONS = 310_000;
const CONFIG_SYNC_DOMAIN_TAG = "duoflow-cloud-config-v1";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const ConfigSyncSummarySchema = z
  .object({
    providerCount: z.number().int().nonnegative(),
    memoryCount: z.number().int().nonnegative(),
    skillCount: z.number().int().nonnegative(),
    hookCount: z.number().int().nonnegative().default(0),
    automationCount: z.number().int().nonnegative().default(0),
    deviceName: z.string().max(120).optional(),
    extensionVersion: z.string().max(40).optional(),
  })
  .strict();

export type ConfigSyncSummary = z.infer<typeof ConfigSyncSummarySchema>;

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
    lifecycleHooks: z.array(z.unknown()).default([]),
    pageAutomations: z.array(z.unknown()).default([]),
  })
  .strict();

export type ConfigSyncPayload = z.infer<typeof ConfigSyncPayloadSchema>;

export const ConfigSyncStatusResultSchema = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }).strict(),
  z
    .object({
      found: z.literal(true),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
    })
    .strict(),
]);

export type ConfigSyncStatusResult = z.infer<typeof ConfigSyncStatusResultSchema>;

export const ConfigSyncPushResultSchema = z
  .object({
    ok: z.literal(true),
    updatedAt: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    summary: ConfigSyncSummarySchema,
  })
  .strict();

export type ConfigSyncPushResult = z.infer<typeof ConfigSyncPushResultSchema>;

export const ConfigSyncPullResultSchema = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }).strict(),
  z
    .object({
      found: z.literal(true),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
      settings: SettingsSnapshotSchema,
    })
    .strict(),
]);

export type ConfigSyncPullResult = z.infer<typeof ConfigSyncPullResultSchema>;

const ServerConfigSyncGetResponseSchema = z.discriminatedUnion("found", [
  z.object({ ok: z.literal(true), found: z.literal(false) }).strict(),
  z
    .object({
      ok: z.literal(true),
      found: z.literal(true),
      updatedAt: z.number().int().positive(),
      sizeBytes: z.number().int().nonnegative(),
      summary: ConfigSyncSummarySchema,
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
  readonly database: Pick<DuoFlowDatabase, "memories" | "skills" | "transaction">;
  readonly storageArea: ConfigSyncStorageArea;
  readonly extensionVersion?: string;
  readonly iterations?: number;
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
      },
    },
  });
}

function arrayOrEmpty(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export class ServerConfigSyncService {
  private readonly client: ServerClient;
  private readonly settings: ServerRouteSettings;
  private readonly database: Pick<DuoFlowDatabase, "memories" | "skills" | "transaction">;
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

  async status(): Promise<ConfigSyncStatusResult> {
    const snapshot = await this.settings.getSnapshot();
    const raw = await this.client.getJson(snapshot.services.server, "/config-sync?metaOnly=1");
    const parsed = ServerConfigSyncGetResponseSchema.parse(raw);
    if (!parsed.found) return { found: false };
    return {
      found: true,
      updatedAt: parsed.updatedAt,
      sizeBytes: parsed.sizeBytes,
      summary: parsed.summary,
    };
  }

  async push(): Promise<ConfigSyncPushResult> {
    const snapshot = await this.settings.getSnapshot();
    const [memories, skills, storedRuntime] = await Promise.all([
      this.database.memories.toArray(),
      this.database.skills.toArray(),
      this.storageArea.get([LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]),
    ]);
    const lifecycleHooks = arrayOrEmpty(storedRuntime[LIFECYCLE_HOOK_STORAGE_KEY]);
    const pageAutomations = arrayOrEmpty(storedRuntime[PAGE_AUTOMATION_STORAGE_KEY]);
    const now = Date.now();
    const payload = ConfigSyncPayloadSchema.parse({
      schemaVersion: 1,
      kind: "duoflow-cloud-config",
      createdAt: now,
      settings: scrubServerConnection(snapshot),
      memories,
      skills,
      lifecycleHooks,
      pageAutomations,
    });
    const deviceName = snapshot.permissions.remoteControl.clientName?.trim();
    const summary = ConfigSyncSummarySchema.parse({
      providerCount: snapshot.providers.profiles.length,
      memoryCount: memories.length,
      skillCount: skills.length,
      hookCount: lifecycleHooks.length,
      automationCount: pageAutomations.length,
      ...(deviceName ? { deviceName } : {}),
      ...(this.extensionVersion ? { extensionVersion: this.extensionVersion } : {}),
    });
    const envelope = await encryptConfigSyncPayload(payload, snapshot.services.server, summary, {
      iterations: this.iterations,
      updatedAt: now,
    });
    const raw = await this.client.requestJson(
      snapshot.services.server,
      "/config-sync",
      "PUT",
      envelope,
      undefined,
      { timeoutMs: 20_000 },
    );
    return ConfigSyncPushResultSchema.parse(raw);
  }

  async pull(): Promise<ConfigSyncPullResult> {
    const current = await this.settings.getSnapshot();
    const raw = await this.client.getJson(current.services.server, "/config-sync", undefined, {
      timeoutMs: 20_000,
    });
    const parsed = ServerConfigSyncGetResponseSchema.parse(raw);
    if (!parsed.found) return { found: false };
    if (!parsed.envelope) throw new Error("云端配置响应缺少加密载荷");

    const payload = await decryptConfigSyncEnvelope(parsed.envelope, current.services.server);
    const nextSettings = SettingsSnapshotSchema.parse({
      ...payload.settings,
      services: {
        ...payload.settings.services,
        // Always keep the active device's Server URL & credentials intact.
        server: current.services.server,
      },
    });

    const [prevMemories, prevSkills, prevRuntime] = await Promise.all([
      this.database.memories.toArray(),
      this.database.skills.toArray(),
      this.storageArea.get([LIFECYCLE_HOOK_STORAGE_KEY, PAGE_AUTOMATION_STORAGE_KEY]),
    ]);

    try {
      await this.settings.replaceSnapshot(nextSettings);
      await this.database.transaction(
        "rw",
        this.database.memories,
        this.database.skills,
        async () => {
          await this.database.memories.clear();
          await this.database.skills.clear();
          if (payload.memories.length > 0) {
            await this.database.memories.bulkPut(payload.memories as MemoryEntry[]);
          }
          if (payload.skills.length > 0) {
            await this.database.skills.bulkPut(payload.skills as StoredSkill[]);
          }
        },
      );
      await this.restoreStorageList(LIFECYCLE_HOOK_STORAGE_KEY, payload.lifecycleHooks);
      await this.restoreStorageList(PAGE_AUTOMATION_STORAGE_KEY, payload.pageAutomations);
    } catch (error) {
      await this.rollback(current, prevMemories, prevSkills, prevRuntime).catch(() => undefined);
      throw error;
    }

    return {
      found: true,
      updatedAt: parsed.updatedAt,
      sizeBytes: parsed.sizeBytes,
      summary: parsed.summary,
      settings: nextSettings,
    };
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
    prevRuntime: Record<string, unknown>,
  ): Promise<void> {
    await this.settings.replaceSnapshot(prevSettings);
    await this.database.transaction(
      "rw",
      this.database.memories,
      this.database.skills,
      async () => {
        await this.database.memories.clear();
        await this.database.skills.clear();
        if (prevMemories.length > 0) await this.database.memories.bulkPut(prevMemories);
        if (prevSkills.length > 0) await this.database.skills.bulkPut(prevSkills);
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
