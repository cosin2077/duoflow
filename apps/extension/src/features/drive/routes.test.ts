import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { RpcRouter } from "../../platform/messaging/router";
import { registerDriveRoutes } from "./routes";

describe("Drive routes", () => {
  it("validates and delegates connect, backup, restore, and disconnect without returning tokens", async () => {
    const service = {
      status: vi.fn(async () => ({ state: "connected" as const, account: "user@example.test" })),
      connect: vi.fn(async () => ({ state: "connected" as const })),
      startManual: vi.fn(async () => ({ started: true as const })),
      completeManual: vi.fn(async () => ({ state: "connected" as const })),
      test: vi.fn(async () => ({ state: "connected" as const })),
      disconnect: vi.fn(async () => undefined),
      backup: vi.fn(async () => ({ fileId: "file-1", bytes: 12 })),
      restore: vi.fn(async () => ({ restored: true as const })),
      runAutomaticBackup: vi.fn(async () => ({ backedUp: false as const, reason: "disabled" })),
    };
    const router = registerDriveRoutes(new RpcRouter(), service);
    const dispatch = (method: string, params: unknown) =>
      router.dispatch({ version: 1, id: createId("request"), method, params });

    const connected = await dispatch("drive.connect", { clientId: "client-id" });
    const manualStarted = await dispatch("drive.manual.start", { clientId: "client-id" });
    const manualCompleted = await dispatch("drive.manual.complete", { code: "oauth-code" });
    const backup = await dispatch("drive.backup", { passphrase: "long-passphrase" });
    const restore = await dispatch("drive.restore", { passphrase: "long-passphrase" });
    const disconnected = await dispatch("drive.disconnect", {});

    expect(connected).toMatchObject({ ok: true, value: { state: "connected" } });
    expect(manualStarted).toMatchObject({ ok: true, value: { started: true } });
    expect(manualCompleted).toMatchObject({ ok: true, value: { state: "connected" } });
    expect(JSON.stringify(connected)).not.toMatch(/access.?token|refresh.?token/i);
    expect(backup).toMatchObject({ ok: true, value: { fileId: "file-1" } });
    expect(restore).toMatchObject({ ok: true, value: { restored: true } });
    expect(disconnected).toMatchObject({ ok: true, value: { disconnected: true } });
    expect(service.connect).toHaveBeenCalledWith("client-id");
    expect(service.startManual).toHaveBeenCalledWith("client-id");
    expect(service.completeManual).toHaveBeenCalledWith("oauth-code");
  });

  it("rejects a short backup passphrase before invoking Drive", async () => {
    const service = {
      status: vi.fn(),
      connect: vi.fn(),
      startManual: vi.fn(),
      completeManual: vi.fn(),
      test: vi.fn(),
      disconnect: vi.fn(),
      backup: vi.fn(),
      restore: vi.fn(),
      runAutomaticBackup: vi.fn(),
    };
    const router = registerDriveRoutes(new RpcRouter(), service);

    const response = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "drive.backup",
      params: { passphrase: "short" },
    });

    expect(response).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(service.backup).not.toHaveBeenCalled();
  });

  it("preserves the Drive service receiver for archive routes", async () => {
    const service = {
      status: vi.fn(),
      connect: vi.fn(),
      startManual: vi.fn(),
      completeManual: vi.fn(),
      test: vi.fn(),
      disconnect: vi.fn(),
      backup: vi.fn(),
      restore: vi.fn(),
      runAutomaticBackup: vi.fn(),
      archiveCalls: 0,
      async archiveBackup() {
        this.archiveCalls += 1;
        return { id: "snapshot_fixture", sites: this.archiveCalls, bytes: 3 };
      },
      async archiveList() {
        this.archiveCalls += 1;
        return [];
      },
      async archiveRestore(id: string) {
        this.archiveCalls += 1;
        return { restored: id === "snapshot_0123456789abcdef0123456789abcdef", skipped: [] };
      },
    };
    const router = registerDriveRoutes(new RpcRouter(), service);
    const dispatch = (method: string, params: unknown) =>
      router.dispatch({ version: 1, id: createId("request"), method, params });

    await expect(dispatch("drive.archive.backup", {})).resolves.toMatchObject({
      ok: true,
      value: { id: "snapshot_fixture", sites: 1, bytes: 3 },
    });
    await expect(dispatch("drive.archive.list", {})).resolves.toMatchObject({
      ok: true,
      value: [],
    });
    await expect(
      dispatch("drive.archive.restore", { id: "snapshot_0123456789abcdef0123456789abcdef" }),
    ).resolves.toMatchObject({ ok: true, value: { restored: true } });
    expect(service.archiveCalls).toBe(3);
  });
});
