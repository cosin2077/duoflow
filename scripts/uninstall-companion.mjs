#!/usr/bin/env node

import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { resolveCompanionPaths } from "./install-companion.mjs";

export async function uninstallCompanion({ userHome = homedir(), browser = "chrome" } = {}) {
  const paths = resolveCompanionPaths(userHome, browser);
  await rm(paths.manifest, { force: true });
  await rm(paths.hostDirectory, { recursive: true, force: true });
  return paths;
}

function parseArguments(arguments_) {
  if (arguments_.length === 0) return {};
  if (arguments_.length === 2 && arguments_[0] === "--browser" && arguments_[1]) {
    return { browser: arguments_[1] };
  }
  throw new Error("Usage: uninstall-companion.mjs [--browser chrome|chrome-for-testing|chromium]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  uninstallCompanion(parseArguments(process.argv.slice(2)))
    .then((paths) => process.stdout.write(`${JSON.stringify(paths)}\n`))
    .catch((error) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : "Companion uninstall failed"}\n`,
      );
      process.exitCode = 1;
    });
}
