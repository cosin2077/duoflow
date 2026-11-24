#!/usr/bin/env node

import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const HOST_NAME = "com.web_assist.companion";
const EXTENSION_ID = /^[a-p]{32}$/;
const ROOT_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const BROWSER_DIRECTORIES = {
  chrome: ["Google", "Chrome"],
  "chrome-for-testing": ["Google", "ChromeForTesting"],
  chromium: ["Chromium"],
};

export function resolveCompanionPaths(userHome = homedir(), browser = "chrome") {
  const browserDirectory = BROWSER_DIRECTORIES[browser];
  if (!browserDirectory) throw new Error("Unsupported Companion browser target");
  const defaultHostDirectory = join(
    userHome,
    "Library",
    "Application Support",
    "DuoFlow",
    "companion",
  );
  const legacyHostDirectory = join(
    userHome,
    "Library",
    "Application Support",
    "Web Assist",
    "companion",
  );
  // Reuse an existing legacy Web Assist companion directory when upgrading in place
  // so existing installations do not end up split across two directories.
  const hostDirectory =
    !existsSync(defaultHostDirectory) && existsSync(legacyHostDirectory)
      ? legacyHostDirectory
      : defaultHostDirectory;
  const manifestDirectory = join(
    userHome,
    "Library",
    "Application Support",
    ...browserDirectory,
    "NativeMessagingHosts",
  );
  return {
    hostDirectory,
    hostBundle: join(hostDirectory, "host.mjs"),
    executable: join(hostDirectory, "launch.mjs"),
    configuration: join(hostDirectory, "config.json"),
    manifest: join(manifestDirectory, `${HOST_NAME}.json`),
  };
}

async function requireDirectory(path, label) {
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isDirectory()) throw new Error(`${label} must be a directory`);
  return canonical;
}

async function requireFile(path, label) {
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isFile()) throw new Error(`${label} must be a file`);
  return canonical;
}

async function atomicJson(path, value) {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

export async function installCompanion({
  extensionId,
  sourceExecutable,
  roots,
  backupRoot,
  toolsFile,
  browser = "chrome",
  userHome = homedir(),
}) {
  if (!EXTENSION_ID.test(extensionId)) throw new Error("A valid Chrome extension ID is required");
  const source = await realpath(sourceExecutable);
  if (!(await stat(source)).isFile()) throw new Error("Companion executable must be a file");
  const rootIds = new Set();
  const configuredRoots = [];
  for (const root of roots) {
    if (!ROOT_ID.test(root.id) || rootIds.has(root.id)) {
      throw new Error("Companion root IDs must be unique safe identifiers");
    }
    rootIds.add(root.id);
    configuredRoots.push({
      id: root.id,
      path: await requireDirectory(root.path, "Companion root"),
    });
  }
  const configuredBackupRoot = backupRoot
    ? await requireDirectory(backupRoot, "Backup root")
    : undefined;
  const configuredToolsFile = toolsFile
    ? await requireFile(toolsFile, "Dynamic tools configuration")
    : undefined;
  const paths = resolveCompanionPaths(userHome, browser);
  await mkdir(paths.hostDirectory, { recursive: true, mode: 0o700 });
  await mkdir(dirname(paths.manifest), { recursive: true, mode: 0o700 });
  await copyFile(source, paths.hostBundle);
  await chmod(paths.hostBundle, 0o600);
  await atomicJson(paths.configuration, {
    roots: configuredRoots,
    ...(configuredBackupRoot ? { backupRoot: configuredBackupRoot } : {}),
    ...(configuredToolsFile ? { toolsFile: configuredToolsFile } : {}),
  });
  const launcher = `#!/usr/bin/env node
import { readFile } from "node:fs/promises";
const config = JSON.parse(await readFile(new URL("./config.json", import.meta.url), "utf8"));
process.env.WEB_ASSIST_ROOTS = JSON.stringify(config.roots ?? []);
if (config.backupRoot) process.env.WEB_ASSIST_BACKUP_ROOT = config.backupRoot;
if (config.toolsFile) process.env.WEB_ASSIST_TOOLS_FILE = config.toolsFile;
await import("./host.mjs");
`;
  await writeFile(paths.executable, launcher, { mode: 0o700 });
  await chmod(paths.executable, 0o700);
  await atomicJson(paths.manifest, {
    name: HOST_NAME,
    description: "DuoFlow Native Companion",
    path: paths.executable,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`],
  });
  return paths;
}

function parseArguments(arguments_) {
  const options = { roots: [] };
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    const value = arguments_[index + 1];
    if (!value) throw new Error(`Missing value for ${argument}`);
    if (argument === "--extension-id") options.extensionId = value;
    else if (argument === "--host-bundle") options.sourceExecutable = resolve(value);
    else if (argument === "--backup-root") options.backupRoot = value;
    else if (argument === "--tools-file") options.toolsFile = value;
    else if (argument === "--browser") options.browser = value;
    else if (argument === "--root") {
      const separator = value.indexOf("=");
      if (separator <= 0) throw new Error("--root must use id=/absolute/path");
      options.roots.push({ id: value.slice(0, separator), path: value.slice(separator + 1) });
    } else throw new Error(`Unknown argument: ${argument}`);
    index += 1;
  }
  options.sourceExecutable ??= resolve("apps/companion/dist/index.js");
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  installCompanion(parseArguments(process.argv.slice(2)))
    .then((paths) => process.stdout.write(`${JSON.stringify(paths)}\n`))
    .catch((error) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : "Companion install failed"}\n`,
      );
      process.exitCode = 1;
    });
}
