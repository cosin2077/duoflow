import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { BackupCapability } from "./backup.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("BackupCapability", () => {
  it("stores and restores opaque encrypted backup bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "duoflow-backup-"));
    temporaryDirectories.push(root);
    const backup = await BackupCapability.create(root);
    const data = Buffer.from("encrypted-payload").toString("base64");

    await expect(backup.save({ name: "state.duoflow", data, overwrite: false })).resolves.toEqual(
      {
        bytes: 17,
      },
    );
    await expect(backup.load({ name: "state.duoflow" })).resolves.toEqual({ data, bytes: 17 });
    await expect(readFile(join(root, "state.duoflow"))).resolves.toEqual(
      Buffer.from(data, "base64"),
    );
  });

  it("rejects backup names containing path separators", async () => {
    const root = await mkdtemp(join(tmpdir(), "duoflow-backup-"));
    temporaryDirectories.push(root);
    const backup = await BackupCapability.create(root);

    await expect(
      backup.save({ name: "../outside.duoflow", data: "YQ==", overwrite: false }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("rejects a backup symlink that escapes the configured root", async () => {
    const root = await mkdtemp(join(tmpdir(), "duoflow-backup-"));
    const outside = await mkdtemp(join(tmpdir(), "duoflow-backup-outside-"));
    temporaryDirectories.push(root, outside);
    await writeFile(join(outside, "private.duoflow"), "private");
    await symlink(join(outside, "private.duoflow"), join(root, "state.duoflow"));
    const backup = await BackupCapability.create(root);

    await expect(backup.load({ name: "state.duoflow" })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
  });
});
