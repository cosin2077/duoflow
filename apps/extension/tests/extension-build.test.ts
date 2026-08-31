import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { assertExtensionBuild } from "../e2e/fixtures/extension-build";

const roots: string[] = [];

async function buildFixture(manifest?: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "web-assist-build-check-"));
  roots.push(root);
  if (manifest !== undefined) {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "manifest.json"), JSON.stringify(manifest), "utf8");
  }
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("assertExtensionBuild", () => {
  it("accepts a built manifest matching the source version", async () => {
    const extensionPath = await buildFixture({ manifest_version: 3, version: "0.30.4" });

    await expect(
      assertExtensionBuild({ extensionPath, expectedVersion: "0.30.4" }),
    ).resolves.toBeUndefined();
  });

  it("rejects a stale built manifest before Chromium starts", async () => {
    const extensionPath = await buildFixture({ manifest_version: 3, version: "0.29.1" });

    await expect(
      assertExtensionBuild({ extensionPath, expectedVersion: "0.30.4" }),
    ).rejects.toThrow("Built extension version 0.29.1 does not match source version 0.30.4");
  });

  it("reports a missing build with the exact recovery command", async () => {
    const extensionPath = await buildFixture();

    await expect(
      assertExtensionBuild({ extensionPath, expectedVersion: "0.30.4" }),
    ).rejects.toThrow("pnpm --filter @web-assist/extension build");
  });
});
