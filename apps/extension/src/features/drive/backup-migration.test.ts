import "fake-indexeddb/auto";

import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { SETTINGS_STORAGE_KEY, SettingsStore } from "../../platform/storage/settings";
import { importEncryptedBackup } from "../backup/import";
import { createChromeDriveBackupService, DRIVE_AUTH_STORAGE_KEY } from "./backup";

const legacyKey = "drive.passphrase.v1";
const currentKey = "drive.passphrase.v2";
const passphrase = "synthetic-legacy-passphrase";
const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function storage(initial: Record<string, unknown>) {
  const values = { ...initial };
  return {
    values,
    get: vi.fn(async (key: string) => ({ [key]: values[key] })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(values, items);
    }),
    remove: vi.fn(async (key: string) => {
      delete values[key];
    }),
    setAccessLevel: vi.fn(async () => undefined),
  };
}

function fixture() {
  const database = new WebAssistDatabase(`drive-key-migration-${crypto.randomUUID()}`);
  databases.push(database);
  const persistent = storage({
    [SETTINGS_STORAGE_KEY]: {
      providers: { profiles: [] },
      services: { drive: { clientId: "fixture-client", autoBackup: true } },
    },
    [DRIVE_AUTH_STORAGE_KEY]: {
      clientId: "fixture-client",
      accessToken: "synthetic-token",
      expiresAt: Date.now() + 3_600_000,
      scope: "https://www.googleapis.com/auth/drive.file",
    },
  });
  const session = storage({ [legacyKey]: passphrase });
  const uploads: Uint8Array[] = [];
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method !== "POST") return Response.json({ files: [] });
    if (!(init.body instanceof ArrayBuffer)) throw new Error("Expected multipart upload bytes");
    const body = new TextDecoder().decode(init.body);
    const marker = "Content-Type: application/octet-stream\r\n\r\n";
    uploads.push(
      new TextEncoder().encode(
        body.slice(body.indexOf(marker) + marker.length, body.lastIndexOf("\r\n--")),
      ),
    );
    return Response.json({ id: "fixture-backup", name: "web-assist-backup.webassist" });
  });
  const service = createChromeDriveBackupService(
    database,
    new SettingsStore(persistent),
    persistent,
    session,
    request,
  );
  return { service, session, uploads, request };
}

async function expectAutomaticBackup(f: ReturnType<typeof fixture>, secret = passphrase) {
  await expect(f.service.runAutomaticBackup()).resolves.toMatchObject({ backedUp: true });
  const uploaded = f.uploads.at(-1);
  if (!uploaded) throw new Error("Automatic backup was not uploaded");
  // Decrypt the actual uploaded envelope, proving migration preserves the user's key.
  await expect(importEncryptedBackup(uploaded, secret)).resolves.toMatchObject({
    settings: { services: { drive: { clientId: "fixture-client" } } },
  });
}

describe("Drive automatic backup passphrase migration", () => {
  it("migrates a v1-only session and keeps backups decryptable across subsequent reads", async () => {
    const f = fixture();
    await expectAutomaticBackup(f);
    const migrated = f.session.values[currentKey];
    expect(migrated).toMatchObject({
      salt: expect.any(String),
      iterations: 310_000,
      key: expect.any(String),
    });
    expect(JSON.stringify(migrated)).not.toContain(passphrase);
    expect(f.session.values[legacyKey]).toBeUndefined();
    const writes = f.session.set.mock.calls.length;
    await expectAutomaticBackup(f);
    expect(f.session.set).toHaveBeenCalledTimes(writes);
    expect(f.session.values[currentKey]).toEqual(migrated);
  });

  it("preserves v1 after a failed migration write and retries successfully", async () => {
    const f = fixture();
    f.session.set.mockRejectedValueOnce(new Error("session storage unavailable"));
    await expect(f.service.runAutomaticBackup()).rejects.toThrow("session storage unavailable");
    expect(f.session.values[legacyKey]).toBe(passphrase);
    expect(f.session.values[currentKey]).toBeUndefined();
    expect(f.session.remove).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
    await expectAutomaticBackup(f);
  });

  it("preserves v1 when the persisted v2 cannot be read back", async () => {
    const f = fixture();
    f.session.get.mockImplementation(async (key) => ({
      [key]: key === currentKey ? undefined : f.session.values[key],
    }));
    await expect(f.service.runAutomaticBackup()).rejects.toThrow();
    expect(f.session.values[legacyKey]).toBe(passphrase);
    expect(f.session.remove).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });

  it("prefers existing v2 over a stale v1 and does not fall back from invalid v2", async () => {
    const f = fixture();
    await expectAutomaticBackup(f);
    f.session.values[legacyKey] = "different-synthetic-passphrase";
    f.session.set.mockClear();
    await expectAutomaticBackup(f);
    expect(f.session.set).not.toHaveBeenCalled();
    f.session.values[currentKey] = { invalid: true };
    await expect(f.service.runAutomaticBackup()).rejects.toThrow();
    expect(f.session.values[legacyKey]).toBe("different-synthetic-passphrase");
  });

  it("clears both versions on disconnect so a later read cannot resurrect v1", async () => {
    const f = fixture();
    await expectAutomaticBackup(f);
    f.session.values[legacyKey] = passphrase;
    await f.service.disconnect();
    expect(f.session.values[legacyKey]).toBeUndefined();
    expect(f.session.values[currentKey]).toBeUndefined();
  });
});
