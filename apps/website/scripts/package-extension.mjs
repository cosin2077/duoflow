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
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../../extension/.output/chrome-mv3/", import.meta.url));
const output = fileURLToPath(new URL("../public/downloads/", import.meta.url));
const manifest = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
const buildInfo = JSON.parse(await readFile(join(source, "build-info.json"), "utf8"));
const pkg = JSON.parse(
  await readFile(new URL("../../extension/package.json", import.meta.url), "utf8"),
);
if (
  manifest.name !== "DuoFlow" ||
  manifest.manifest_version !== 3 ||
  manifest.version !== pkg.version
) {
  throw new Error("Build a matching DuoFlow MV3 extension before packaging.");
}
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error("Unexpected extension version.");
if (buildInfo.format !== "duoflow-build" || buildInfo.version !== manifest.version) {
  throw new Error("Build a matching DuoFlow MV3 extension before packaging.");
}
const websiteLogo = await readFile(new URL("../public/duoflow-logo.png", import.meta.url));
for (const filename of ["duoflow-logo.png", "icon-128.png"]) {
  const packagedLogo = await readFile(join(source, "icons", filename));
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
    if (metadata.isSymbolicLink())
      throw new Error("Extension bundle must not contain symbolic links.");
    if (name.startsWith(".env"))
      throw new Error("Extension bundle must not contain environment files.");
    if (metadata.isDirectory()) await checkDirectory(item);
  }
}
await checkDirectory(source);
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
for (const legalFile of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
  const expected = await readFile(join(repoRoot, legalFile));
  const packaged = await readFile(join(source, legalFile));
  if (!packaged.equals(expected)) {
    throw new Error(`Extension bundle must include ${legalFile} from the current commit.`);
  }
}
const filename = `DuoFlow-${manifest.version}.zip`;
const temporary = await mkdtemp(join(tmpdir(), "duoflow-website-release-"));
try {
  const archive = join(temporary, filename);
  execFileSync("zip", ["-q", "-r", archive, "."], { cwd: source });
  const bytes = await readFile(archive);
  const release = {
    version: manifest.version,
    buildId: buildInfo.buildId,
    sourceCommit: buildInfo.sourceCommit,
    minimumChromeVersion: manifest.minimum_chrome_version,
    filename,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  await mkdir(output, { recursive: true });
  await copyFile(archive, join(output, filename));
  await writeFile(join(output, "release.json"), `${JSON.stringify(release, null, 2)}\n`);
  // Only the current reviewed bundle belongs in the public download directory.
  for (const name of await readdir(output)) {
    if (/^DuoFlow-\d+\.\d+\.\d+\.zip$/.test(name) && name !== filename) {
      await rm(join(output, name));
    }
  }
  console.log(`Packaged ${filename}: ${release.bytes} bytes; SHA-256 ${release.sha256}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
