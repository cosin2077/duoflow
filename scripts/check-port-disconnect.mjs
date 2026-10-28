import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const helper = "src/platform/messaging/port-disconnect.ts";
export function checkPortDisconnectSource(source, filename) {
  if (filename === helper) return [];
  const matches = [...source.matchAll(/\.\s*onDisconnect\s*\.\s*addListener\s*\(/gu)];
  return matches.map(
    (match) =>
      `${filename}:${source.slice(0, match.index).split("\n").length}: use onPortDisconnect`,
  );
}

export async function checkPortDisconnect(
  root = fileURLToPath(new URL("../apps/extension/", import.meta.url)),
) {
  const failures = [];
  async function walk(directory) {
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      const name = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) await walk(name);
      else if (/\.[cm]?[jt]sx?$/u.test(name) && !/\.test\./u.test(name)) {
        failures.push(
          ...checkPortDisconnectSource(await readFile(path.join(root, name), "utf8"), name),
        );
      }
    }
  }
  await walk("src");
  await walk("entrypoints");
  return failures;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = await checkPortDisconnect();
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else console.log("Port disconnect check passed.");
}
