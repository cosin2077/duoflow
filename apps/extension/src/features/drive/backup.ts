import {
  type AgentStorageAdapter,
  domainError,
  type SettingsSnapshot,
} from "@web-assist/contracts";
import { z } from "zod";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { SettingsStore } from "../../platform/storage/settings";
import type { AgentStorageService } from "../agent/agent-storage";
import { createDriveAgentStorageAdapter } from "../agent/drive-adapter";
import type { FileSystemService } from "../agent/file-system";
import { type ArchiveSummary, summarizeArchive } from "../backup/archive";
import type { ArchiveAdapter } from "../backup/archive-transfer";
import {
  downloadArchive,
  listArchiveSnapshots,
  serializeArchiveUpload,
  uploadArchiveAgainstLatest,
} from "../backup/archive-transfer";
import { createDriveArchiveAdapter } from "../backup/drive-archive";
import {
  createPortableBackup,
  exportEncryptedBackup,
  exportEncryptedBackupWithKey,
} from "../backup/export";
import {
  archiveBytes,
  createExtensionArchive,
  type ExtensionArchiveBundle,
  type ExtensionArchiveRuntimeState,
  restoreExtensionArchive,
} from "../backup/extension-archive";
import { importEncryptedBackup, restorePortableBackupAndSettings } from "../backup/import";
import {
  base64ToBytes,
  bytesToBase64,
  deriveBackupWrapKey,
  importBackupWrapKey,
} from "../backup/types";
import {
  DriveAuthRecordSchema,
  DriveAuthService,
  DrivePendingAuthRecordSchema,
  type DrivePendingAuthStore,
  type DriveTokenStore,
  revokeGoogleToken,
} from "./auth";
import { DriveClient } from "./client";
import type { DriveConnectionStatus } from "./contracts";

export const DRIVE_AUTH_STORAGE_KEY = "drive.auth.v1";
/**
 * Automatic backup used to keep the plaintext passphrase in
 * chrome.storage.session, i.e. the secret lived in the same trust domain as the
 * ciphertext it protects. Only a PBKDF2-derived wrap key is stored now: it can
 * encrypt the automatic backup but cannot be read back as the user's passphrase.
 */
const DRIVE_PASSPHRASE_STORAGE_KEY = "drive.passphrase.v2";
const LEGACY_DRIVE_PASSPHRASE_STORAGE_KEY = "drive.passphrase.v1";
const DRIVE_PASSPHRASE_KDF_ITERATIONS = 310_000;
const DRIVE_PASSPHRASE_SALT_BYTES = 16;
const DRIVE_PENDING_AUTH_STORAGE_KEY = "drive.auth.pending.v1";

interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

const StoredPassphraseKeySchema = z
  .object({
    salt: z.string().min(1),
    iterations: z.number().int().min(1_000).max(2_000_000),
    key: z.string().min(1),
  })
  .strict();

async function storePassphraseKey(storage: StorageArea, passphrase: string): Promise<void> {
  const parsed = z.string().min(8).max(1_024).parse(passphrase);
  const salt = crypto.getRandomValues(new Uint8Array(DRIVE_PASSPHRASE_SALT_BYTES));
  const raw = await deriveBackupWrapKey(parsed, salt, DRIVE_PASSPHRASE_KDF_ITERATIONS);
  await storage.set({
    [DRIVE_PASSPHRASE_STORAGE_KEY]: {
      salt: bytesToBase64(salt),
      iterations: DRIVE_PASSPHRASE_KDF_ITERATIONS,
      key: bytesToBase64(raw),
    },
  });
}

async function loadStoredPassphraseKey(
  storage: StorageArea,
): Promise<{ key: CryptoKey; salt: Uint8Array<ArrayBuffer>; iterations: number } | undefined> {
  let value = (await storage.get(DRIVE_PASSPHRASE_STORAGE_KEY))[DRIVE_PASSPHRASE_STORAGE_KEY];
  let migrated = false;
  if (value === undefined) {
    const legacy = (await storage.get(LEGACY_DRIVE_PASSPHRASE_STORAGE_KEY))[
      LEGACY_DRIVE_PASSPHRASE_STORAGE_KEY
    ];
    if (legacy === undefined) return undefined;
    await storePassphraseKey(storage, z.string().min(8).max(1_024).parse(legacy));
    // Read back and import before removing the only usable copy of the secret.
    value = (await storage.get(DRIVE_PASSPHRASE_STORAGE_KEY))[DRIVE_PASSPHRASE_STORAGE_KEY];
    migrated = true;
  }
  const parsed = StoredPassphraseKeySchema.parse(value);
  const stored = {
    key: await importBackupWrapKey(base64ToBytes(parsed.key)),
    salt: base64ToBytes(parsed.salt),
    iterations: parsed.iterations,
  };
  if (migrated) await storage.remove(LEGACY_DRIVE_PASSPHRASE_STORAGE_KEY);
  return stored;
}

export interface DriveBackupDependencies {
  loadSettings(): Promise<SettingsSnapshot>;
  connectAuth(clientId: string): Promise<void>;
  startManualAuth(clientId: string): Promise<void>;
  completeManualAuth(code: string): Promise<void>;
  isConnected(clientId: string): Promise<boolean>;
  disconnectAuth(): Promise<{ remoteRevoked: boolean } | undefined>;
  abortRequests?(): void;
  testConnection(clientId: string): Promise<{ account?: string }>;
  createEncryptedBackup(passphrase: string): Promise<Uint8Array>;
  restoreEncryptedBackup(data: Uint8Array, passphrase: string): Promise<void>;
  upload(clientId: string, data: Uint8Array): Promise<{ id: string; name: string; bytes: number }>;
  download(clientId: string): Promise<Uint8Array>;
  loadPassphrase(): Promise<string | undefined>;
  /** Persists a derived wrap key so automatic backups can run without the plaintext. */
  savePassphrase(passphrase: string): Promise<void>;
  clearPassphrase(): Promise<void>;
  /** Encrypts with the stored wrap key; used by runAutomaticBackup. */
  createEncryptedBackupWithStoredKey?(): Promise<Uint8Array>;
  createArchive?(): Promise<ExtensionArchiveBundle>;
  restoreArchive?(bundle: ExtensionArchiveBundle): Promise<{ skipped: string[] }>;
  archiveAdapter?(clientId: string): ArchiveAdapter;
  agentStorageAdapter?(clientId: string): AgentStorageAdapter;
  getAgentStorage?(): AgentStorageService | undefined;
  getArchiveRuntimeState?(): ExtensionArchiveRuntimeState;
}

export class DriveBackupService {
  constructor(private readonly dependencies: DriveBackupDependencies) {}

  async status(): Promise<DriveConnectionStatus> {
    const clientId = (await this.dependencies.loadSettings()).services.drive.clientId;
    if (!clientId) return { state: "not-configured" };
    return (await this.dependencies.isConnected(clientId))
      ? { state: "connected" }
      : { state: "disconnected" };
  }

  async connect(clientId: string): Promise<DriveConnectionStatus> {
    await this.dependencies.connectAuth(clientId);
    const result = await this.dependencies.testConnection(clientId);
    return { state: "connected", ...(result.account ? { account: result.account } : {}) };
  }

  async startManual(clientId: string): Promise<{ started: true }> {
    await this.dependencies.startManualAuth(clientId);
    return { started: true };
  }

  async completeManual(code: string): Promise<DriveConnectionStatus> {
    await this.dependencies.completeManualAuth(code);
    const { clientId } = await this.requireConfiguration();
    const result = await this.dependencies.testConnection(clientId);
    return { state: "connected", ...(result.account ? { account: result.account } : {}) };
  }

  async test(): Promise<DriveConnectionStatus> {
    const { clientId } = await this.requireConfiguration();
    const result = await this.dependencies.testConnection(clientId);
    return { state: "connected", ...(result.account ? { account: result.account } : {}) };
  }

  /**
   * Local cleanup always happens; the remote revocation is reported separately so
   * the UI can tell "已清除本地授权" apart from "已在 Google 端撤销".
   */
  async disconnect(): Promise<{ disconnected: true; remoteRevoked: boolean }> {
    this.dependencies.abortRequests?.();
    const [auth] = await Promise.all([
      this.dependencies.disconnectAuth(),
      this.dependencies.clearPassphrase(),
    ]);
    return { disconnected: true, remoteRevoked: auth?.remoteRevoked ?? false };
  }

  async backup(passphrase: string): Promise<{ fileId: string; bytes: number }> {
    const { clientId, autoBackup } = await this.requireConfiguration();
    await this.requireConnected(clientId);
    const encrypted = await this.dependencies.createEncryptedBackup(passphrase);
    const uploaded = await this.dependencies.upload(clientId, encrypted);
    // Only the derived wrap key is remembered, never the passphrase itself.
    if (autoBackup) await this.dependencies.savePassphrase(passphrase);
    return { fileId: uploaded.id, bytes: uploaded.bytes };
  }

  async restore(passphrase: string): Promise<{ restored: true }> {
    const { clientId, autoBackup } = await this.requireConfiguration();
    await this.requireConnected(clientId);
    const encrypted = await this.dependencies.download(clientId);
    await this.dependencies.restoreEncryptedBackup(encrypted, passphrase);
    if (autoBackup) await this.dependencies.savePassphrase(passphrase);
    return { restored: true };
  }

  async runAutomaticBackup(): Promise<
    | { backedUp: false; reason: "disabled" | "disconnected" | "missing-passphrase" }
    | { backedUp: true; fileId: string; bytes: number }
  > {
    const drive = (await this.dependencies.loadSettings()).services.drive;
    if (!drive.autoBackup || !drive.clientId) return { backedUp: false, reason: "disabled" };
    if (!(await this.dependencies.isConnected(drive.clientId))) {
      return { backedUp: false, reason: "disconnected" };
    }
    const storedKey = this.dependencies.createEncryptedBackupWithStoredKey;
    let encrypted: Uint8Array;
    if (storedKey !== undefined) {
      encrypted = await storedKey();
    } else {
      const passphrase = await this.dependencies.loadPassphrase();
      if (!passphrase) return { backedUp: false, reason: "missing-passphrase" };
      encrypted = await this.dependencies.createEncryptedBackup(passphrase);
    }
    const uploaded = await this.dependencies.upload(drive.clientId, encrypted);
    return { backedUp: true, fileId: uploaded.id, bytes: uploaded.bytes };
  }

  async archiveBackup(): Promise<{ id: string; sites: number; bytes: number }> {
    const { clientId } = await this.requireConfiguration();
    await this.requireConnected(clientId);
    if (!this.dependencies.createArchive || !this.dependencies.archiveAdapter) {
      throw domainError("INVALID_CONFIGURATION", "Archive backup is unavailable");
    }
    const createArchive = this.dependencies.createArchive;
    const createArchiveAdapter = this.dependencies.archiveAdapter;
    return serializeArchiveUpload(`drive:${clientId}`, async () => {
      const { bundle, manifest } = await uploadArchiveAgainstLatest(
        createArchiveAdapter(clientId),
        createArchive,
      );
      return { id: manifest.id, sites: manifest.sites.length, bytes: archiveBytes(bundle) };
    });
  }

  async archiveList(): Promise<ArchiveSummary[]> {
    const { clientId } = await this.requireConfiguration();
    await this.requireConnected(clientId);
    if (!this.dependencies.archiveAdapter) {
      throw domainError("INVALID_CONFIGURATION", "Archive history is unavailable");
    }
    const manifests = await listArchiveSnapshots(this.dependencies.archiveAdapter(clientId));
    return manifests.map(summarizeArchive);
  }

  async archiveRestore(
    id: string,
    sourceId?: string,
  ): Promise<{ restored: true; skipped: string[] }> {
    const { clientId } = await this.requireConfiguration();
    await this.requireConnected(clientId);
    if (!this.dependencies.archiveAdapter || !this.dependencies.restoreArchive) {
      throw domainError("INVALID_CONFIGURATION", "Archive restore is unavailable");
    }
    const bundle = await downloadArchive(this.dependencies.archiveAdapter(clientId), id, {
      ...(sourceId === undefined ? {} : { sourceId }),
    });
    const result = await this.dependencies.restoreArchive(bundle);
    return { restored: true, skipped: result?.skipped ?? [] };
  }

  async createAgentStorageAdapter(): Promise<AgentStorageAdapter> {
    const { clientId } = await this.requireConfiguration();
    await this.requireConnected(clientId);
    const adapter = this.dependencies.agentStorageAdapter?.(clientId);
    if (!adapter)
      throw domainError("INVALID_CONFIGURATION", "Agent Storage Drive provider is unavailable");
    return adapter;
  }

  private async requireConfiguration(): Promise<SettingsSnapshot["services"]["drive"]> {
    const drive = (await this.dependencies.loadSettings()).services.drive;
    if (!drive.clientId) {
      throw domainError("INVALID_CONFIGURATION", "Google Client ID is not configured");
    }
    return drive;
  }

  private async requireConnected(clientId: string): Promise<void> {
    if (!(await this.dependencies.isConnected(clientId))) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive is not connected");
    }
  }
}

function tokenStore(storage: StorageArea): DriveTokenStore {
  return {
    async load() {
      const value = (await storage.get(DRIVE_AUTH_STORAGE_KEY))[DRIVE_AUTH_STORAGE_KEY];
      return value === undefined ? undefined : DriveAuthRecordSchema.parse(value);
    },
    async save(record) {
      await storage.set({ [DRIVE_AUTH_STORAGE_KEY]: DriveAuthRecordSchema.parse(record) });
    },
    async clear() {
      await storage.remove(DRIVE_AUTH_STORAGE_KEY);
    },
  };
}

function pendingAuthStore(storage: StorageArea): DrivePendingAuthStore {
  return {
    async load() {
      const value = (await storage.get(DRIVE_PENDING_AUTH_STORAGE_KEY))[
        DRIVE_PENDING_AUTH_STORAGE_KEY
      ];
      return value === undefined ? undefined : DrivePendingAuthRecordSchema.parse(value);
    },
    async save(record) {
      await storage.set({
        [DRIVE_PENDING_AUTH_STORAGE_KEY]: DrivePendingAuthRecordSchema.parse(record),
      });
    },
    async clear() {
      await storage.remove(DRIVE_PENDING_AUTH_STORAGE_KEY);
    },
  };
}

export function createChromeDriveBackupService(
  database: WebAssistDatabase,
  settings: SettingsStore,
  persistentStorage: StorageArea = chrome.storage.local,
  sessionStorage: StorageArea = chrome.storage.session,
  request: typeof fetch = (input, init) => fetch(input, init),
  options: {
    getAgentStorage?: () => AgentStorageService | undefined;
    getFileSystem?: () => FileSystemService | undefined;
    getArchiveRuntimeState?: () => ExtensionArchiveRuntimeState;
  } = {},
): DriveBackupService {
  const auth = new DriveAuthService(
    tokenStore(persistentStorage),
    pendingAuthStore(sessionStorage),
    {
      now: Date.now,
      randomBytes(length) {
        return crypto.getRandomValues(new Uint8Array(length));
      },
      redirectUrl: () => chrome.identity.getRedirectURL("google-drive"),
      async launch(url) {
        const redirected = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
        if (!redirected)
          throw domainError("PERMISSION_DENIED", "Google Drive authorization closed");
        return redirected;
      },
      async open(url) {
        await chrome.tabs.create({ url, active: true });
      },
      request,
      revoke: (token) => revokeGoogleToken(token, request),
    },
  );
  const client = new DriveClient(auth, request);
  const getAgentStorage = options.getAgentStorage;
  const getFileSystem = options.getFileSystem;
  const getArchiveRuntimeState = options.getArchiveRuntimeState;
  return new DriveBackupService({
    loadSettings: () => settings.getSnapshot(),
    connectAuth: async (clientId) => {
      await auth.connect(clientId);
    },
    startManualAuth: (clientId) => auth.startManual(clientId),
    completeManualAuth: async (code) => {
      await auth.completeManual(code);
    },
    isConnected: (clientId) => auth.isConnected(clientId),
    disconnectAuth: () => auth.disconnect(),
    abortRequests: () => client.abortPendingRequests(),
    testConnection: (clientId) => client.testConnection(clientId),
    async createEncryptedBackup(passphrase) {
      const payload = await createPortableBackup(
        database,
        await settings.getSnapshot(),
        Date.now(),
        {
          includeSiteApiKeys: true,
        },
      );
      return exportEncryptedBackup(payload, passphrase);
    },
    async restoreEncryptedBackup(data, passphrase) {
      const backup = await importEncryptedBackup(data, passphrase);
      await restorePortableBackupAndSettings(database, settings, backup, {
        includeIncomingSiteApiKeys: true,
      });
    },
    upload: (clientId, data) => client.upload(clientId, data),
    download: (clientId) => client.download(clientId),
    async loadPassphrase() {
      // Only a derived wrap key is ever stored, so the plaintext is unavailable
      // by construction. Callers fall back to createEncryptedBackupWithStoredKey.
      return undefined;
    },
    async savePassphrase(passphrase) {
      await storePassphraseKey(sessionStorage, passphrase);
      await sessionStorage.remove(LEGACY_DRIVE_PASSPHRASE_STORAGE_KEY);
    },
    async clearPassphrase() {
      await sessionStorage.remove(DRIVE_PASSPHRASE_STORAGE_KEY);
      await sessionStorage.remove(LEGACY_DRIVE_PASSPHRASE_STORAGE_KEY);
    },
    async createEncryptedBackupWithStoredKey() {
      const stored = await loadStoredPassphraseKey(sessionStorage);
      if (stored === undefined) {
        throw domainError("INVALID_CONFIGURATION", "自动备份口令已失效，请手动备份一次");
      }
      const payload = await createPortableBackup(
        database,
        await settings.getSnapshot(),
        Date.now(),
        { includeSiteApiKeys: true },
      );
      return exportEncryptedBackupWithKey(payload, stored.key, stored);
    },
    async createArchive() {
      const agentStorage = getAgentStorage?.();
      const fileSystem = getFileSystem?.();
      const runtimeState = getArchiveRuntimeState?.();
      return createExtensionArchive(database, await settings.getSnapshot(), undefined, Date.now(), {
        ...(agentStorage === undefined ? {} : { agentStorage }),
        ...(fileSystem === undefined ? {} : { fileSystem }),
        ...(runtimeState === undefined ? {} : { runtimeState }),
      });
    },
    async restoreArchive(bundle) {
      const agentStorage = getAgentStorage?.();
      const fileSystem = getFileSystem?.();
      const runtimeState = getArchiveRuntimeState?.();
      return restoreExtensionArchive(database, settings, bundle, {
        ...(agentStorage === undefined ? {} : { agentStorage }),
        ...(fileSystem === undefined ? {} : { fileSystem }),
        ...(runtimeState === undefined ? {} : { runtimeState }),
      });
    },
    archiveAdapter: (clientId) => createDriveArchiveAdapter(client, clientId),
    agentStorageAdapter: (clientId) => createDriveAgentStorageAdapter(client, clientId),
  });
}
