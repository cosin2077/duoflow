import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
await stat(join(root, "dist", "index.html"));
await stat(join(root, "dist", "og-image.png"));
const output = join(root, "release");
const stage = await mkdtemp(join(tmpdir(), "web-assist-website-bundle-"));
try {
  await cp(join(root, "dist"), join(stage, "dist"), { recursive: true });
  await mkdir(join(stage, "scripts"));
  await copyFile(join(root, "scripts", "serve.mjs"), join(stage, "scripts", "serve.mjs"));
  await copyFile(join(root, "package.json"), join(stage, "package.json"));
  await mkdir(output, { recursive: true });
  const filename = `web-assist-website-${pkg.version}.tar.gz`;
  execFileSync("tar", ["-czf", join(output, filename), "-C", stage, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const bytes = await readFile(join(output, filename));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await writeFile(join(output, `${filename}.sha256`), `${sha256}  ${filename}\n`);
  console.log(`Bundled ${filename}: ${bytes.byteLength} bytes; SHA-256 ${sha256}`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
