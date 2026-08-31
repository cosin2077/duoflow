import { readFile } from "node:fs/promises";
import { join } from "node:path";

const BUILD_COMMAND = "pnpm --filter @web-assist/extension build";

export async function assertExtensionBuild({
  expectedVersion,
  extensionPath,
}: {
  expectedVersion: string;
  extensionPath: string;
}): Promise<void> {
  const manifestPath = join(extensionPath, "manifest.json");
  let source: string;
  try {
    source = await readFile(manifestPath, "utf8");
  } catch (cause) {
    throw new Error(`Chrome extension build is missing. Run: ${BUILD_COMMAND}`, { cause });
  }

  const manifest: unknown = JSON.parse(source);
  const version =
    typeof manifest === "object" && manifest !== null && "version" in manifest
      ? manifest.version
      : undefined;
  if (version !== expectedVersion) {
    throw new Error(
      `Built extension version ${String(version)} does not match source version ${expectedVersion}. Run: ${BUILD_COMMAND}`,
    );
  }
}
