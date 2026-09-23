import fs from "node:fs";

interface PackageManifest {
  readonly version?: unknown;
}

function readVersion(): string {
  const candidates = ["../package.json", "../../package.json", "../../../package.json"];
  for (const candidate of candidates) {
    try {
      const manifest = JSON.parse(
        fs.readFileSync(new URL(candidate, import.meta.url), "utf8"),
      ) as PackageManifest;
      if (typeof manifest.version === "string" && manifest.version) return manifest.version;
    } catch {
      // Continue until the source, build, or test layout package root is found.
    }
  }
  throw new Error("package.json 缺少有效 version");
}

export const SERVER_VERSION = readVersion();
export const REMOTE_CONTROL_PROTOCOL_VERSION = 1;
