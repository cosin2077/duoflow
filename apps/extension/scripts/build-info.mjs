import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = import.meta.dirname;
const defaultOutput = resolve(scriptDirectory, "../.output/chrome-mv3");
const defaultRepository = resolve(scriptDirectory, "../../..");

export async function hashExtensionBundle(output = defaultOutput) {
  async function files(directory) {
    const result = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) result.push(...(await files(path)));
      else if (path !== join(output, "build-info.json")) result.push(path);
    }
    return result;
  }

  const digest = createHash("sha256");
  for (const path of (await files(output)).sort()) {
    digest.update(relative(output, path).replaceAll("\\", "/"));
    digest.update("\0");
    digest.update(
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
    digest.update("\0");
  }
  return digest.digest("hex");
}

export async function writeBuildInfo({
  output = defaultOutput,
  repository = defaultRepository,
} = {}) {
  const manifest = JSON.parse(await readFile(join(output, "manifest.json"), "utf8"));
  const bundleHash = await hashExtensionBundle(output);
  const git = (args) => {
    try {
      return execFileSync("git", args, {
        cwd: repository,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return null;
    }
  };
  const sourceCommit = git(["rev-parse", "HEAD"]);
  const status = git(["status", "--porcelain"]);
  const build = {
    format: "duoflow-build",
    version: manifest.version,
    buildId: bundleHash.slice(0, 16),
    bundleHash,
    sourceCommit,
    sourceDirty: status === null ? null : status.length > 0,
    builtAt: new Date().toISOString(),
  };
  await writeFile(join(output, "build-info.json"), `${JSON.stringify(build, null, 2)}\n`);
  console.log(
    `Build ${build.version} · ${build.buildId}${build.sourceCommit ? ` · ${build.sourceCommit.slice(0, 12)}` : ""}`,
  );
  return build;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeBuildInfo();
}
