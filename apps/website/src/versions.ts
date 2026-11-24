import { readFileSync } from "node:fs";

const extensionPackage = JSON.parse(
  readFileSync(new URL("../../extension/package.json", import.meta.url), "utf8"),
) as { version: string };

export const DISTRIBUTION_VERSION = extensionPackage.version;
export const UPSTREAM_CLIENT_VERSION = "0.83.0";

export function versionSentence(locale: "zh" | "en", releaseVersion?: string): string {
  const version = releaseVersion ?? DISTRIBUTION_VERSION;
  return locale === "en"
    ? `Current release v${version} · Native Chrome MV3 extension.`
    : `当前分发版本 v${version} · Chrome 原生 MV3 扩展。`;
}
