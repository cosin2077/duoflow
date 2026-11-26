#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const GITHUB_REPO_URL = "https://github.com/cosin2077/duoflow";
const LATEST_FILENAME = "DuoFlow-latest.zip";

const args = process.argv.slice(2);
function readArg(flag) {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const sourceDir = resolve(repoRoot, "apps/extension/.output/chrome-mv3");
const outDir = resolve(repoRoot, readArg("--out-dir") ?? "release-artifacts");
const expectedTag = readArg("--expected-tag");

const manifest = JSON.parse(await readFile(join(sourceDir, "manifest.json"), "utf8"));
const buildInfo = JSON.parse(await readFile(join(sourceDir, "build-info.json"), "utf8"));
const pkg = JSON.parse(await readFile(resolve(repoRoot, "apps/extension/package.json"), "utf8"));
const versionTs = await readFile(resolve(repoRoot, "apps/extension/src/version.ts"), "utf8");
const versionMatch = versionTs.match(/DUOFLOW_VERSION\s*=\s*"([^"]+)"/);

if (!versionMatch || versionMatch[1] !== pkg.version) {
  throw new Error(
    `Version mismatch between package.json (${pkg.version}) and src/version.ts (${versionMatch?.[1] ?? "missing"}).`,
  );
}
if (
  manifest.name !== "DuoFlow" ||
  manifest.manifest_version !== 3 ||
  manifest.version !== pkg.version
) {
  throw new Error("Build a matching DuoFlow MV3 extension before packaging.");
}
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
  throw new Error(`Unexpected extension version: ${manifest.version}`);
}
if (buildInfo.format !== "duoflow-build" || buildInfo.version !== manifest.version) {
  throw new Error("build-info.json does not match manifest.json version. Rebuild extension first.");
}
if (expectedTag) {
  const normalizedTag = expectedTag.replace(/^v/, "");
  if (normalizedTag !== manifest.version) {
    throw new Error(
      `Release tag (${expectedTag}) does not match extension version (${manifest.version}).`,
    );
  }
}

const websiteLogo = await readFile(resolve(repoRoot, "apps/website/public/duoflow-logo.png"));
for (const filename of ["duoflow-logo.png", "icon-128.png"]) {
  const packagedLogo = await readFile(join(sourceDir, "icons", filename));
  if (!packagedLogo.equals(websiteLogo)) {
    throw new Error(
      `Extension ${filename} differs from the website logo. Sync branding and rebuild.`,
    );
  }
}

async function checkDirectory(directory) {
  for (const name of await readdir(directory)) {
    const item = join(directory, name);
    const metadata = await lstat(item);
    if (metadata.isSymbolicLink()) {
      throw new Error(`Extension bundle must not contain symbolic links: ${item}`);
    }
    if (name.startsWith(".env")) {
      throw new Error(`Extension bundle must not contain environment files: ${item}`);
    }
    if (metadata.isDirectory()) await checkDirectory(item);
  }
}
await checkDirectory(sourceDir);

const tag = `v${manifest.version}`;
const filename = `DuoFlow-${manifest.version}.zip`;
const temporary = await mkdtemp(join(tmpdir(), "duoflow-release-"));
try {
  const archive = join(temporary, filename);
  execFileSync("zip", ["-q", "-r", archive, "."], { cwd: sourceDir });
  const bytes = await readFile(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const release = {
    version: manifest.version,
    tag,
    buildId: buildInfo.buildId,
    sourceCommit: buildInfo.sourceCommit,
    minimumChromeVersion: manifest.minimum_chrome_version,
    filename,
    latestFilename: LATEST_FILENAME,
    downloadUrl: `${GITHUB_REPO_URL}/releases/download/${tag}/${filename}`,
    latestDownloadUrl: `${GITHUB_REPO_URL}/releases/latest/download/${LATEST_FILENAME}`,
    bytes: bytes.byteLength,
    sha256,
  };

  await mkdir(outDir, { recursive: true });
  await copyFile(archive, join(outDir, filename));
  await copyFile(archive, join(outDir, LATEST_FILENAME));
  await writeFile(join(outDir, "release.json"), `${JSON.stringify(release, null, 2)}\n`);
  await writeFile(
    join(outDir, "SHA256SUMS.txt"),
    `${sha256}  ${filename}\n${sha256}  ${LATEST_FILENAME}\n`,
  );

  console.log(
    `Packaged ${filename} & ${LATEST_FILENAME} (${release.bytes} bytes, sha256=${sha256}) into ${outDir}`,
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
