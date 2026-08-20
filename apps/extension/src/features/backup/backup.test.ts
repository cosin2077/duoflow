import "fake-indexeddb/auto";

import { MemoryIdSchema, SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { createPortableBackup, exportEncryptedBackup } from "./export";
import { importEncryptedBackup, restorePortableBackup } from "./import";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

const settings = SettingsSnapshotSchema.parse({
  providers: {
    profiles: [
      {
        id: "primary",
        name: "Primary",
        kind: "openai-compatible",
        baseUrl: "https://provider.example/v1",
        model: "agent-model",
        apiKey: "provider-secret",
      },
    ],
    activeProfileId: "primary",
  },
  enhancedControl: { enabled: false },
});

describe("encrypted backup", () => {
  it("round-trips authenticated data without placing credentials in the envelope", async () => {
    const source = new WebAssistDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const payload = await createPortableBackup(source, settings, 100);

    const encoded = await exportEncryptedBackup(payload, "correct horse battery staple", {
      iterations: 1_000,
    });
    const serialized = new TextDecoder().decode(encoded);
    const restored = await importEncryptedBackup(encoded, "correct horse battery staple");

    expect(serialized).not.toContain("provider-secret");
    expect(JSON.parse(serialized)).toMatchObject({
      format: "web-assist-backup",
      version: 1,
      crypto: {
        cipher: "AES-256-GCM",
        kdf: "PBKDF2-SHA-256",
        iterations: 1_000,
      },
    });
    expect(restored.settings.providers.profiles).toEqual([
      expect.not.objectContaining({ apiKey: expect.anything() }),
    ]);
  });

  it("rejects a wrong passphrase without exposing cryptographic details", async () => {
    const source = new WebAssistDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const payload = await createPortableBackup(source, settings, 100);
    const encoded = await exportEncryptedBackup(payload, "correct passphrase", {
      iterations: 1_000,
    });

    await expect(importEncryptedBackup(encoded, "wrong passphrase")).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: "Backup passphrase is incorrect or the file is corrupted",
    });
  });

  it("restores all records transactionally into an empty database", async () => {
    const source = new WebAssistDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new WebAssistDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    await source.memories.add({
      id: MemoryIdSchema.parse(`memory_${crypto.randomUUID()}`),
      scope: "global",
      content: "Remember this",
      provenance: "user",
      createdAt: 1,
      updatedAt: 1,
    });
    const payload = await createPortableBackup(source, settings, 100);

    await restorePortableBackup(destination, payload);

    await expect(destination.memories.toArray()).resolves.toEqual([
      expect.objectContaining({ content: "Remember this" }),
    ]);
  });
});
