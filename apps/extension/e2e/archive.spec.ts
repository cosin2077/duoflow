import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { SettingsSnapshot } from "@web-assist/contracts";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const execFileAsync = promisify(execFile);
const guardScript = "/root/.codex/skills/computer-use-coordination/scripts/session_guard.py";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session) return async () => undefined;
  const binding = await extension.computerBinding();
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    "playwright-live-wxt-dev",
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = async () =>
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

test("restores settings from a Server archive after the extension Worker restarts", async ({
  extension,
  providerServer,
}) => {
  const check = await reserve(extension);
  if (process.env.WA_REGION_ACCEPTANCE_SESSION) {
    expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  }
  await check();
  await extension.configureServer(`${providerServer.primaryUrl}/remote/assist`, "e2e-server-token");
  await check();

  const before = await extension.rpc<SettingsSnapshot>("settings.get", {});
  const archivedResumeSetting = !before.agent.resumeInterruptedRuns;
  await extension.rpc("settings.agent.save", {
    settings: { ...before.agent, resumeInterruptedRuns: archivedResumeSetting },
  });
  await check();
  await expect
    .poll(
      async () =>
        (await extension.rpc<SettingsSnapshot>("settings.get", {})).agent.resumeInterruptedRuns,
    )
    .toBe(archivedResumeSetting);

  await check();
  const created = await extension.rpc<{ id: string; sites: number; bytes: number }>(
    "archive.server.backup",
    {},
  );
  expect(created).toMatchObject({ sites: 0 });
  expect(created.bytes).toBeGreaterThan(0);
  expect(providerServer.archiveChunks.size).toBeGreaterThan(0);
  expect(providerServer.archiveSnapshots.has(created.id)).toBe(true);

  await extension.rpc("settings.agent.save", {
    settings: { ...before.agent, resumeInterruptedRuns: before.agent.resumeInterruptedRuns },
  });
  await check();
  await extension.reload();
  await check();

  const snapshots = await extension.rpc<Array<{ id: string }>>("archive.server.list", {});
  expect(snapshots).toContainEqual(expect.objectContaining({ id: created.id }));
  await check();
  await expect(extension.rpc("archive.server.restore", { id: created.id })).resolves.toMatchObject({
    restored: true,
    skipped: ["lifecycleHooks"],
  });
  await check();
  await expect
    .poll(
      async () =>
        (await extension.rpc<SettingsSnapshot>("settings.get", {})).agent.resumeInterruptedRuns,
    )
    .toBe(archivedResumeSetting);
});
