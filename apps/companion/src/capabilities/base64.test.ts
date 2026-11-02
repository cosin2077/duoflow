import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { decodeBase64Strict } from "./base64.js";
import { FilesystemCapability } from "./filesystem.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function capability() {
  const directory = await mkdtemp(join(tmpdir(), "web-assist-base64-"));
  directories.push(directory);
  return {
    directory,
    filesystem: await FilesystemCapability.create([{ id: "root", path: directory }]),
  };
}

describe("strict base64 decoding", () => {
  it("rejects illegal characters and impossible lengths instead of truncating", () => {
    expect(() => decodeBase64Strict("QUJD$")).toThrow(/base64/u);
    expect(() => decodeBase64Strict("QUJDR")).toThrow(/base64/u);
    expect(decodeBase64Strict("QUJD").toString("utf8")).toBe("ABC");
  });

  it("refuses a base64 write whose payload is not valid base64", async () => {
    const { directory, filesystem } = await capability();

    await expect(
      filesystem.write({
        rootId: "root",
        path: "broken.bin",
        data: "not*base64!",
        encoding: "base64",
      }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(readFile(join(directory, "broken.bin"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("still writes a valid base64 payload byte for byte", async () => {
    const { directory, filesystem } = await capability();

    await expect(
      filesystem.write({
        rootId: "root",
        path: "exact.bin",
        data: Buffer.from("payload").toString("base64"),
        encoding: "base64",
      }),
    ).resolves.toEqual({ bytes: 7 });
    expect((await readFile(join(directory, "exact.bin"))).toString("utf8")).toBe("payload");
  });
});
