import { describe, expect, it, vi } from "vitest";

import { CompanionBackupService } from "./backup";

describe("CompanionBackupService", () => {
  it("saves and restores only encrypted portable backup bytes", async () => {
    const createEncryptedBackup = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const restoreEncryptedBackup = vi.fn(async () => undefined);
    const call = vi.fn(async (method: string) =>
      method === "backup.load" ? { data: "BAUG", bytes: 3 } : { bytes: 3 },
    );
    const service = new CompanionBackupService({
      createEncryptedBackup,
      restoreEncryptedBackup,
      call,
    });

    await expect(service.backup("long-passphrase")).resolves.toEqual({ bytes: 3 });
    expect(createEncryptedBackup).toHaveBeenCalledWith("long-passphrase");
    expect(call).toHaveBeenCalledWith("backup.save", {
      name: "web-assist-state.webassist",
      data: "AQID",
      overwrite: true,
    });

    await expect(service.restore("long-passphrase")).resolves.toEqual({ restored: true });
    expect(call).toHaveBeenCalledWith("backup.load", { name: "web-assist-state.webassist" });
    expect(restoreEncryptedBackup).toHaveBeenCalledWith(
      new Uint8Array([4, 5, 6]),
      "long-passphrase",
    );
  });

  it("does not accept a short backup passphrase", async () => {
    const service = new CompanionBackupService({
      createEncryptedBackup: vi.fn(),
      restoreEncryptedBackup: vi.fn(),
      call: vi.fn(),
    });
    await expect(service.backup("short")).rejects.toThrow();
  });
});
