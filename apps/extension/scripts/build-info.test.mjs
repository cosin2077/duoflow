import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { writeBuildInfo } from "./build-info.mjs";

test("emits parseable build metadata with every documented field", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "web-assist-build-info-"));
  const output = join(temporaryRoot, "chrome-mv3");
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "manifest.json"), JSON.stringify({ version: "0.87.7" }));
  await writeFile(join(output, "options.html"), "<html></html>");

  try {
    const emitted = await writeBuildInfo({
      output,
      repository: resolve(import.meta.dirname, "../../.."),
    });
    const buildInfo = JSON.parse(await readFile(join(output, "build-info.json"), "utf8"));
    assert.equal(buildInfo.format, "web-assist-build");
    assert.equal(buildInfo.version, "0.87.7");
    assert.match(buildInfo.buildId, /^[a-f0-9]{16}$/u);
    assert.match(buildInfo.bundleHash, /^[a-f0-9]{64}$/u);
    assert.equal(typeof buildInfo.sourceCommit, "string");
    assert.equal(typeof buildInfo.sourceDirty, "boolean");
    assert.match(buildInfo.builtAt, /^\d{4}-\d{2}-\d{2}T/u);
    assert.deepEqual(buildInfo, emitted);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
