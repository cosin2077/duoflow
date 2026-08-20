#!/usr/bin/env node

import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { resolveCompanionPaths } from "./install-companion.mjs";

export async function uninstallCompanion({ userHome = homedir() } = {}) {
  const paths = resolveCompanionPaths(userHome);
  await rm(paths.manifest, { force: true });
  await rm(paths.hostDirectory, { recursive: true, force: true });
  return paths;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  uninstallCompanion()
    .then((paths) => process.stdout.write(`${JSON.stringify(paths)}\n`))
    .catch((error) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : "Companion uninstall failed"}\n`,
      );
      process.exitCode = 1;
    });
}
