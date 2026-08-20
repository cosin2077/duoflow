import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { FilesystemCapability } from "./filesystem.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "web-assist-companion-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("FilesystemCapability", () => {
  it("reads and writes only beneath a configured root", async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, "notes"));
    const filesystem = await FilesystemCapability.create([{ id: "workspace", path: root }]);

    await filesystem.write({
      rootId: "workspace",
      path: "notes/result.txt",
      data: "完成",
      encoding: "utf8",
      overwrite: false,
    });

    await expect(readFile(join(root, "notes/result.txt"), "utf8")).resolves.toBe("完成");
    await expect(
      filesystem.read({ rootId: "workspace", path: "notes/result.txt", encoding: "utf8" }),
    ).resolves.toEqual({ data: "完成", encoding: "utf8", bytes: 6 });
  });

  it("rejects lexical traversal outside a configured root", async () => {
    const root = await temporaryDirectory();
    const filesystem = await FilesystemCapability.create([{ id: "workspace", path: root }]);

    await expect(
      filesystem.read({ rootId: "workspace", path: "../secret.txt", encoding: "utf8" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("rejects a symlink that escapes a configured root", async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(outside, join(root, "escape"));
    const filesystem = await FilesystemCapability.create([{ id: "workspace", path: root }]);

    await expect(
      filesystem.read({ rootId: "workspace", path: "escape/secret.txt", encoding: "utf8" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});
