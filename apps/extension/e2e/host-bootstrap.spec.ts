import { PRODUCT_NAME } from "@web-assist/brand";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const execFileAsync = promisify(execFile);
const guardScript = process.env.WA_E2E_SESSION_GUARD ?? "";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session || !guardScript) return async () => undefined;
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

test("keeps the page shell available on a Service Worker controlled document", async ({
  extension,
  providerServer,
}) => {
  const check = await reserve(extension);
  await check();
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  await extension.page.goto(pageUrl);
  await check();
  await extension.page.evaluate(async () => {
    await navigator.serviceWorker.register("/bootstrap-service-worker.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(
          () => reject(new Error("Service Worker did not claim")),
          5_000,
        );
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => {
            window.clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
      });
    }
  });

  await check();
  await extension.page.reload();
  await check();
  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  await expect
    .poll(() =>
      extension.page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          controlled: navigator.serviceWorker.controller !== null,
          active: registration?.active !== null && registration?.active !== undefined,
        };
      }),
    )
    .toEqual({ controlled: true, active: true });
});

test("mounts the page shell under an enforced Trusted Types policy", async ({
  extension,
  providerServer,
}) => {
  const check = await reserve(extension);
  await check();
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-types`);
  await check();

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  await expect
    .poll(() =>
      extension.page.evaluate(() => ({
        enforced: (window as Window & { __trustedTypesEnforced?: boolean }).__trustedTypesEnforced,
        hasPageDefaultPolicy:
          (window as Window & { trustedTypes?: { defaultPolicy: unknown | null } }).trustedTypes
            ?.defaultPolicy != null,
      })),
    )
    .toEqual({ enforced: true, hasPageDefaultPolicy: false });
  const worker = await extension.worker();
  let target: { tabId: number; documentId: string } | undefined;
  await expect
    .poll(
      async () => {
        target = await worker
          .evaluate(async (url) => {
            const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
            if (tab?.id === undefined) return undefined;
            const identity = await chrome.tabs.sendMessage(
              tab.id,
              {
                version: 1,
                id: `request_${crypto.randomUUID()}`,
                method: "document.identity",
                params: {},
              },
              { frameId: 0 },
            );
            const documentId = (identity?.value as { documentId?: unknown } | undefined)
              ?.documentId;
            if (!identity?.ok || typeof documentId !== "string") return undefined;
            return { tabId: tab.id, documentId };
          }, extension.page.url())
          .catch(() => undefined);
        return target !== undefined;
      },
      { timeout: 10_000, intervals: [25, 50, 100, 250] },
    )
    .toBe(true);
  if (!target) throw new Error("Trusted Types fixture content executor did not become ready");

  const insertion = await worker.evaluate(
    async ({ target }) =>
      chrome.tabs.sendMessage(
        target.tabId,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "page.execute",
          params: {
            documentId: target.documentId,
            command: {
              type: "addHtml",
              html: '<article data-trusted-types-inserted="true">Native isolated DOM insertion</article>',
              ownerId: "metadata-bootstrap-tt-fixture",
            },
          },
        },
        { frameId: 0 },
      ),
    { target },
  );
  expect(insertion).toMatchObject({ ok: true });
  await expect(extension.page.locator("[data-trusted-types-inserted]")).toHaveText(
    "Native isolated DOM insertion",
  );
  await check();
});
