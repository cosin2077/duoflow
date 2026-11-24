import { PRODUCT_NAME } from "@web-assist/brand";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionHarness } from "./fixtures/extension";
import { expect, test } from "./fixtures/extension";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

const execFileAsync = promisify(execFile);
const guardScript = process.env.WA_E2E_SESSION_GUARD ?? "";
const resource = "wa-region-acceptance-isolated-runner";
const backend = process.env.WA_REGION_ACCEPTANCE_BACKEND ?? "playwright-live-wxt-dev";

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
    backend,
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

async function networkTask(extension: ExtensionHarness, prompt: string) {
  const oldCalls = new Set((await extension.toolCalls("network_log")).map(({ id }) => id));
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(
      async () =>
        (await extension.toolCalls("network_log")).find((call) => !oldCalls.has(call.id))?.status,
    )
    .toBe("committed");
  await expect
    .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
    .toBe(true);
  const observation = (await extension.toolCalls("network_log")).find(
    (call) => !oldCalls.has(call.id),
  )?.observation;
  if (!observation) throw new Error("Lifecycle network tool did not return a stored observation");
  return JSON.parse(observation) as {
    entries?: Array<{ type: string; phase?: string; url?: string }>;
    cleared?: number;
  };
}

async function documentIdentity(extension: ExtensionHarness): Promise<string | undefined> {
  return (await extension.worker()).evaluate(async (url) => {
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
    const documentId = (response?.value as { documentId?: unknown } | undefined)?.documentId;
    return response?.ok && typeof documentId === "string" ? documentId : undefined;
  }, extension.page.url());
}

function responder(input: {
  prompt: string;
  messages: Array<{ role?: string; content?: unknown }>;
}) {
  if (!input.prompt.startsWith("NETWORK_LIFECYCLE_")) return undefined;
  const user = input.messages.findLastIndex(
    (message) => message.role === "user" && message.content === input.prompt,
  );
  if (input.messages.slice(user + 1).some(({ role }) => role === "tool"))
    return { content: "Network lifecycle completed" };
  return {
    name: "network_log",
    args: input.prompt.endsWith("CLEAR") ? { clear: true } : { limit: 100 },
  };
}

test("keeps network history and clear watermarks through actual Worker stops with an unchanged page", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = responder;
  const marker = crypto.randomUUID();
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const nonce = await extension.page.evaluate(async (marker) => {
      document.documentElement.dataset.networkLifecycleNonce = crypto.randomUUID();
      await fetch(`/network-data?marker=${marker}-before`).then((response) => response.text());
      return document.documentElement.dataset.networkLifecycleNonce;
    }, marker);
    const initial = await networkTask(extension, "NETWORK_LIFECYCLE_BEFORE");
    for (const phase of ["request", "response"])
      expect(
        initial.entries?.filter(
          (entry) =>
            entry.type === "fetch" &&
            entry.phase === phase &&
            entry.url?.includes(`${marker}-before`),
        ),
      ).toHaveLength(1);
    await stopExtensionWorkerWithoutNavigating(extension);
    await extension.page.evaluate(async (marker) => {
      await fetch(`/network-data?marker=${marker}-after`).then((response) => response.text());
    }, marker);
    const restored = await networkTask(extension, "NETWORK_LIFECYCLE_AFTER");
    for (const phase of ["request", "response"])
      expect(
        restored.entries?.filter(
          (entry) =>
            entry.type === "fetch" &&
            entry.phase === phase &&
            entry.url?.includes(`${marker}-before`),
        ),
      ).toHaveLength(1);
    expect(
      restored.entries?.filter(
        ({ type, url, phase }) =>
          type === "fetch" && url?.includes(`${marker}-after`) && phase === "request",
      ),
    ).toHaveLength(1);
    expect(await extension.page.locator("html").getAttribute("data-network-lifecycle-nonce")).toBe(
      nonce,
    );
    await networkTask(extension, "NETWORK_LIFECYCLE_CLEAR");
    await stopExtensionWorkerWithoutNavigating(extension);
    expect(
      (await networkTask(extension, "NETWORK_LIFECYCLE_EMPTY")).entries?.some(({ url }) =>
        url?.includes(marker),
      ),
    ).toBe(false);
    expect(await extension.page.locator("html").getAttribute("data-network-lifecycle-nonce")).toBe(
      nonce,
    );
    expect(providerServer.networkDataRequests.get(`${marker}-before`)).toBe(1);
    expect(providerServer.networkDataRequests.get(`${marker}-after`)).toBe(1);
  } finally {
    delete providerServer.agentResponder;
  }
});

test.describe("actual back-forward cache", () => {
  test.use({ backForwardCacheRequired: true });
  test("restores the same document and its network history after a real BFCache round trip", async ({
    extension,
    providerServer,
  }) => {
    const check = await reserve(extension);
    await check();
    providerServer.agentResponder = responder;
    const marker = crypto.randomUUID();
    try {
      await check();
      await extension.configureProvider(providerServer.primaryUrl);
      await check();
      await extension.page.goto(`${providerServer.primaryUrl}/network-cache-page`);
      await check();
      let initialDocumentId: string | undefined;
      await expect
        .poll(
          async () => {
            initialDocumentId = await documentIdentity(extension).catch(() => undefined);
            return initialDocumentId !== undefined;
          },
          { timeout: 10_000, intervals: [25, 50, 100, 250] },
        )
        .toBe(true);
      if (!initialDocumentId) throw new Error("Initial BFCache document identity is missing");
      await expect
        .poll(() => extension.page.evaluate(() => Reflect.get(window, "networkCacheShows")))
        .toMatchObject([{ persisted: false }]);
      const nonce = await extension.page.evaluate(async (marker) => {
        await fetch(`/network-data?marker=${marker}`).then((response) => response.text());
        return Reflect.get(window, "networkCacheNonce") as string;
      }, marker);
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      expect(
        (await networkTask(extension, "NETWORK_LIFECYCLE_CACHE_BEFORE")).entries?.some(({ url }) =>
          url?.includes(marker),
        ),
      ).toBe(true);
      await check();
      await extension.page.getByRole("link", { name: "Leave lifecycle page" }).click();
      await expect(
        extension.page.getByText("Lifecycle destination", { exact: true }),
      ).toBeVisible();
      await check();
      await extension.page.goBack({ waitUntil: "commit" });
      await check();
      let restoredDocumentId: string | undefined;
      await expect
        .poll(
          async () => {
            restoredDocumentId = await documentIdentity(extension).catch(() => undefined);
            return restoredDocumentId !== undefined;
          },
          { timeout: 10_000, intervals: [25, 50, 100, 250] },
        )
        .toBe(true);
      if (!restoredDocumentId) throw new Error("Restored BFCache document identity is missing");
      expect(restoredDocumentId).toBe(initialDocumentId);
      await expect
        .poll(() => extension.page.evaluate(() => Reflect.get(window, "networkCacheShows")))
        .toMatchObject([{ persisted: false }, { persisted: true }]);
      expect(await extension.page.evaluate(() => Reflect.get(window, "networkCacheNonce"))).toBe(
        nonce,
      );
      if (await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).isVisible())
        await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      const restored = await networkTask(extension, "NETWORK_LIFECYCLE_CACHE_AFTER");
      expect(restored.entries?.some(({ url }) => url?.includes(marker))).toBe(true);
      expect(
        restored.entries?.filter(
          ({ type, url, phase }) =>
            type === "fetch" && url?.includes(marker) && phase === "request",
        ),
      ).toHaveLength(1);
      expect(providerServer.networkDataRequests.get(marker)).toBe(1);
      await networkTask(extension, "NETWORK_LIFECYCLE_CACHE_CLEAR");
      await check();
      await extension.page.getByRole("link", { name: "Leave lifecycle page" }).click();
      await expect(
        extension.page.getByText("Lifecycle destination", { exact: true }),
      ).toBeVisible();
      await check();
      await extension.page.goBack({ waitUntil: "commit" });
      await check();
      await expect
        .poll(() => extension.page.evaluate(() => Reflect.get(window, "networkCacheShows")))
        .toMatchObject([{ persisted: false }, { persisted: true }, { persisted: true }]);
      expect(await extension.page.evaluate(() => Reflect.get(window, "networkCacheNonce"))).toBe(
        nonce,
      );
      if (await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).isVisible())
        await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      const empty = await networkTask(extension, "NETWORK_LIFECYCLE_CACHE_EMPTY");
      expect(empty.entries?.some(({ url }) => url?.includes(marker))).toBe(false);
      const fresh = `${marker}-fresh`;
      await extension.page.evaluate(async (fresh) => {
        await fetch(`/network-data?marker=${fresh}`).then((response) => response.text());
      }, fresh);
      const after = await networkTask(extension, "NETWORK_LIFECYCLE_CACHE_FRESH");
      expect(
        after.entries?.filter(
          ({ type, url, phase }) => type === "fetch" && url?.includes(fresh) && phase === "request",
        ),
      ).toHaveLength(1);
      expect(providerServer.networkDataRequests.get(marker)).toBe(1);
      expect(providerServer.networkDataRequests.get(fresh)).toBe(1);
    } finally {
      delete providerServer.agentResponder;
    }
  });
});

test("keeps one executor pointer after the same content bundle is injected again", async ({
  extension,
}) => {
  const pointer = extension.page.locator("[data-web-assist-pointer-root]");
  await expect(pointer).toHaveCount(1);
  await (await extension.worker()).evaluate(async (url) => {
    const tabs = await chrome.tabs.query({ url });
    if (tabs.length !== 1 || tabs[0]?.id === undefined)
      throw Error("owned fixture tab is not unique");
    await chrome.scripting.executeScript({
      target: { tabId: tabs[0].id },
      files: ["content-scripts/content.js"],
    });
  }, extension.page.url());
  await expect(pointer).toHaveCount(1);
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toHaveCount(1);
});
