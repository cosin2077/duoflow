import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { installCompanion, resolveCompanionPaths } from "./install-companion.mjs";
import { uninstallCompanion } from "./uninstall-companion.mjs";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";

test("installs a user-level host manifest, executable, and confined configuration", async (context) => {
  const userHome = await mkdtemp(join(tmpdir(), "web-assist-install-"));
  context.after(() => rm(userHome, { recursive: true }));
  const sourceExecutable = join(userHome, "source-host.js");
  await mkdir(join(userHome, "workspace"));
  await mkdir(join(userHome, "backups"));
  await writeFile(join(userHome, "tools.json"), "[]\n");
  await writeFile(sourceExecutable, "#!/usr/bin/env node\n", { mode: 0o700 });

  const paths = await installCompanion({
    extensionId,
    sourceExecutable,
    roots: [{ id: "workspace", path: join(userHome, "workspace") }],
    backupRoot: join(userHome, "backups"),
    toolsFile: join(userHome, "tools.json"),
    userHome,
  });
  const manifest = JSON.parse(await readFile(paths.manifest, "utf8"));
  const configuration = JSON.parse(await readFile(paths.configuration, "utf8"));

  assert.deepEqual(manifest, {
    name: "com.web_assist.companion",
    description: "Web Assist Native Companion",
    path: paths.executable,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`],
  });
  assert.deepEqual(configuration, {
    roots: [{ id: "workspace", path: await realpath(join(userHome, "workspace")) }],
    backupRoot: await realpath(join(userHome, "backups")),
    toolsFile: await realpath(join(userHome, "tools.json")),
  });
  assert.equal((await stat(paths.executable)).mode & 0o777, 0o700);
});

test("rejects invalid extension IDs before writing anything", async (context) => {
  const userHome = await mkdtemp(join(tmpdir(), "web-assist-install-"));
  context.after(() => rm(userHome, { recursive: true }));
  const sourceExecutable = join(userHome, "source-host.js");
  await writeFile(sourceExecutable, "#!/usr/bin/env node\n");

  await assert.rejects(
    installCompanion({ extensionId: "invalid", sourceExecutable, roots: [], userHome }),
    /extension ID/i,
  );
  await assert.rejects(stat(resolveCompanionPaths(userHome).manifest));
});

test("installs Chrome for Testing manifests in its isolated user directory", async (context) => {
  const userHome = await mkdtemp(join(tmpdir(), "web-assist-install-"));
  context.after(() => rm(userHome, { recursive: true }));
  const sourceExecutable = join(userHome, "source-host.js");
  await writeFile(sourceExecutable, "#!/usr/bin/env node\n", { mode: 0o700 });

  const paths = await installCompanion({
    extensionId,
    sourceExecutable,
    roots: [],
    browser: "chrome-for-testing",
    userHome,
  });

  assert.equal(
    paths.manifest,
    join(
      userHome,
      "Library",
      "Application Support",
      "Google",
      "ChromeForTesting",
      "NativeMessagingHosts",
      "com.web_assist.companion.json",
    ),
  );
});

test("uninstalls only the deterministic user-level host files", async (context) => {
  const userHome = await mkdtemp(join(tmpdir(), "web-assist-install-"));
  context.after(() => rm(userHome, { recursive: true }));
  const sourceExecutable = join(userHome, "source-host.js");
  const unrelated = join(userHome, "keep.txt");
  await writeFile(sourceExecutable, "#!/usr/bin/env node\n");
  await writeFile(unrelated, "keep");
  await installCompanion({ extensionId, sourceExecutable, roots: [], userHome });

  await uninstallCompanion({ userHome });

  const paths = resolveCompanionPaths(userHome);
  await assert.rejects(stat(paths.manifest));
  await assert.rejects(stat(paths.hostDirectory));
  assert.equal(await readFile(unrelated, "utf8"), "keep");
});

test("uninstalls the manifest for the selected browser", async (context) => {
  const userHome = await mkdtemp(join(tmpdir(), "web-assist-install-"));
  context.after(() => rm(userHome, { recursive: true }));
  const sourceExecutable = join(userHome, "source-host.js");
  await writeFile(sourceExecutable, "#!/usr/bin/env node\n");
  const paths = await installCompanion({
    extensionId,
    sourceExecutable,
    roots: [],
    browser: "chrome-for-testing",
    userHome,
  });

  await uninstallCompanion({ userHome, browser: "chrome-for-testing" });

  await assert.rejects(stat(paths.manifest));
  await assert.rejects(stat(paths.hostDirectory));
});
