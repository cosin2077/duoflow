import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { createArchivePart } from "../backup/archive";

import { DriveBackupService } from "./backup";

function settings(autoBackup = false) {
  return SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    services: {
      companion: { hostName: "com.web_assist.companion" },
      drive: { clientId: "client-id", autoBackup },
    },
  });
}

function dependencies(autoBackup = false) {
  const encrypted = new Uint8Array([1, 2, 3]);
  return {
    loadSettings: vi.fn(async () => settings(autoBackup)),
    connectAuth: vi.fn(async () => undefined),
    startManualAuth: vi.fn(async () => undefined),
    completeManualAuth: vi.fn(async () => undefined),
    isConnected: vi.fn(async () => true),
    disconnectAuth: vi.fn(async () => undefined),
    testConnection: vi.fn(async () => ({ account: "user@example.test" })),
    createEncryptedBackup: vi.fn(async () => encrypted),
    restoreEncryptedBackup: vi.fn(async () => undefined),
    upload: vi.fn(async () => ({ id: "file-1", name: "web-assist-backup.webassist", bytes: 3 })),
    download: vi.fn(async () => encrypted),
    loadPassphrase: vi.fn(async () => undefined as string | undefined),
    savePassphrase: vi.fn(async () => undefined),
    clearPassphrase: vi.fn(async () => undefined),
  };
}

describe("DriveBackupService", () => {
  it("aborts Drive requests before clearing local authorization on disconnect", async () => {
    const order: string[] = [];
    const deps = {
      ...dependencies(),
      abortRequests: vi.fn(() => order.push("abort")),
      disconnectAuth: vi.fn(async () => {
        order.push("auth");
        return { remoteRevoked: true };
      }),
      clearPassphrase: vi.fn(async () => {
        order.push("passphrase");
      }),
    };
    const service = new DriveBackupService(deps);

    await expect(service.disconnect()).resolves.toEqual({
      disconnected: true,
      remoteRevoked: true,
    });
    expect(order[0]).toBe("abort");
    expect(deps.abortRequests).toHaveBeenCalledOnce();
  });

  it("returns skipped fields from the archive restore operation", async () => {
    const chunks = new Map<string, string>();
    const globals = await createArchivePart({ settings: {}, siteData: {}, memo: null }, chunks);
    const manifest = {
      app: "web-assist-archive" as const,
      version: 4 as const,
      id: `snapshot_${"a".repeat(32)}`,
      createdAt: 1,
      device: { id: `device_${"b".repeat(32)}`, name: "Test" },
      globals,
      sites: [],
      coverage: { knownOrigins: [], missingOrigins: [], limitations: [] },
    };
    const restoreArchive = vi.fn(async () => ({ skipped: ["globalToolsRaw", "apiBase"] }));
    const service = new DriveBackupService({
      ...dependencies(),
      restoreArchive,
      archiveAdapter: () => ({
        hasChunks: vi.fn(),
        putChunk: vi.fn(),
        putSnapshot: vi.fn(),
        listSnapshots: vi.fn(),
        getSnapshot: async () => manifest,
        getChunk: async (hash) => chunks.get(hash),
      }),
    });
    await expect(service.archiveRestore(manifest.id)).resolves.toEqual({
      restored: true,
      skipped: ["globalToolsRaw", "apiBase"],
    });
    expect(restoreArchive).toHaveBeenCalledWith({ manifest, chunks });
  });
  it("uploads only encrypted backup bytes and remembers the passphrase only for auto backup", async () => {
    const deps = dependencies(true);
    const service = new DriveBackupService(deps);

    await expect(service.backup("long-passphrase")).resolves.toEqual({
      fileId: "file-1",
      bytes: 3,
    });

    expect(deps.createEncryptedBackup).toHaveBeenCalledWith("long-passphrase");
    expect(deps.upload).toHaveBeenCalledWith("client-id", new Uint8Array([1, 2, 3]));
    expect(deps.savePassphrase).toHaveBeenCalledWith("long-passphrase");
  });

  it("downloads and authenticates the backup before reporting a restore", async () => {
    const deps = dependencies();
    const service = new DriveBackupService(deps);

    await expect(service.restore("long-passphrase")).resolves.toEqual({ restored: true });

    expect(deps.download).toHaveBeenCalledWith("client-id");
    expect(deps.restoreEncryptedBackup).toHaveBeenCalledWith(
      new Uint8Array([1, 2, 3]),
      "long-passphrase",
    );
  });

  it("skips automatic backup when no session passphrase exists", async () => {
    const deps = dependencies(true);
    const service = new DriveBackupService(deps);

    await expect(service.runAutomaticBackup()).resolves.toEqual({
      backedUp: false,
      reason: "missing-passphrase",
    });
    expect(deps.createEncryptedBackup).not.toHaveBeenCalled();
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("runs automatic backup with the stored wrap key instead of a plaintext passphrase", async () => {
    const deps = dependencies(true);
    deps.loadPassphrase.mockResolvedValue(undefined);
    const withKey = {
      ...deps,
      createEncryptedBackupWithStoredKey: vi.fn(async () => new Uint8Array([1, 2, 3])),
    };
    const service = new DriveBackupService(withKey);

    await expect(service.runAutomaticBackup()).resolves.toEqual({
      backedUp: true,
      fileId: "file-1",
      bytes: 3,
    });
    expect(withKey.createEncryptedBackupWithStoredKey).toHaveBeenCalledOnce();
    expect(withKey.createEncryptedBackup).not.toHaveBeenCalled();
  });

  it("runs automatic backup with the session-only passphrase", async () => {
    const deps = dependencies(true);
    deps.loadPassphrase.mockResolvedValue("session-passphrase");
    const service = new DriveBackupService(deps);

    await expect(service.runAutomaticBackup()).resolves.toEqual({
      backedUp: true,
      fileId: "file-1",
      bytes: 3,
    });
    expect(deps.createEncryptedBackup).toHaveBeenCalledWith("session-passphrase");
  });
});
