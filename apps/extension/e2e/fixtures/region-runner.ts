import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { ExtensionHarness } from "./extension";

const execFileAsync = promisify(execFile);
const guardScript = "/root/.codex/skills/computer-use-coordination/scripts/session_guard.py";
const resource = "wa-region-acceptance-isolated-runner";

export async function reserveRegionAcceptanceRunner(extension: ExtensionHarness, backend: string) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session) return async () => undefined;
  if (!/chrome-mv3(?:-dev)?$/u.test(process.env.WEB_ASSIST_E2E_EXTENSION_PATH ?? "")) {
    throw new Error("Acceptance browser must load an explicit generated MV3 output directory");
  }

  const binding = await extension.computerBinding();
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    backend,
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = () =>
    execFileAsync("python3", [
      guardScript,
      "check",
      resource,
      ...common,
      "--browser-pid",
      String(binding.browserPid),
      "--target-id",
      binding.targetId,
    ]);
  await check();
  return check;
}
