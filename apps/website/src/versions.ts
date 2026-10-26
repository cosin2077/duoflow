import { readFileSync } from "node:fs";

const extensionPackage = JSON.parse(
  readFileSync(new URL("../../extension/package.json", import.meta.url), "utf8"),
) as { version: string };

export const DISTRIBUTION_VERSION = extensionPackage.version;
export const UPSTREAM_CLIENT_VERSION = "0.81.0";

export function versionSentence(locale: "zh" | "en"): string {
  return locale === "en"
    ? `Distributed package ${DISTRIBUTION_VERSION}; capability aligned with upstream Client ${UPSTREAM_CLIENT_VERSION}.`
    : `分发包 ${DISTRIBUTION_VERSION}；能力对齐上游 Client ${UPSTREAM_CLIENT_VERSION}。`;
}
