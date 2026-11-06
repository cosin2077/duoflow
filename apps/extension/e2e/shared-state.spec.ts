import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

test("rotates document identity on reload and rejects stale page commands", async ({
  extension,
  providerServer,
}) => {
  const check = await reserve(extension);
  await check();
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await check();
  const worker = await extension.worker();
  const readIdentity = async () =>
    worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
      if (tab?.id === undefined) return undefined;
      const response = await chrome.tabs.sendMessage(
        tab.id,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "document.identity",
          params: {},
        },
        { frameId: 0 },
      );
      if (!response?.ok) return undefined;
      const identity = response.value as { documentId?: unknown } | undefined;
      return typeof identity?.documentId === "string"
        ? { tabId: tab.id, documentId: identity.documentId }
        : undefined;
    }, extension.page.url());

  let before: Awaited<ReturnType<typeof readIdentity>>;
  await expect
    .poll(
      async () => {
        await check();
        before = await readIdentity().catch(() => undefined);
        return before !== undefined;
      },
      { timeout: 10_000, intervals: [25, 50, 100, 250] },
    )
    .toBe(true);
  if (!before) throw new Error("The page document identity was not registered");
  expect(await readIdentity()).toEqual(before);

  await extension.page.reload();
  await check();
  let after: Awaited<ReturnType<typeof readIdentity>>;
  await expect
    .poll(
      async () => {
        after = await readIdentity().catch(() => undefined);
        return after !== undefined;
      },
      { timeout: 10_000, intervals: [25, 50, 100, 250] },
    )
    .toBe(true);
  if (!after) throw new Error("The reloaded page document identity was not registered");
  expect(after.documentId).not.toBe(before.documentId);

  const stale = await worker.evaluate(
    async ({ tabId, documentId }) =>
      chrome.tabs.sendMessage(
        tabId,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "page.execute",
          params: { documentId, command: { type: "snapshot" } },
        },
        { frameId: 0 },
      ),
    { tabId: after.tabId, documentId: before.documentId },
  );
  expect(stale).toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });

  const current = await worker.evaluate(
    async ({ tabId, documentId }) =>
      chrome.tabs.sendMessage(
        tabId,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "page.execute",
          params: { documentId, command: { type: "snapshot" } },
        },
        { frameId: 0 },
      ),
    { tabId: after.tabId, documentId: after.documentId },
  );
  expect(current).toMatchObject({ ok: true });
  await check();
});
