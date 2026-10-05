import type { ExtensionHarness } from "./fixtures/extension";
import { expect, test } from "./fixtures/extension";

async function restartWorkerWithoutNavigating(extension: ExtensionHarness) {
  const cdp = await extension.context.newCDPSession(extension.page);
  let versionId: string | undefined;
  let stopped = false;
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
    if (
      versions.some(
        (version) => version.versionId === versionId && version.runningStatus === "stopped",
      )
    )
      stopped = true;
    const active = versions.find(
      (version) =>
        version.scriptURL.startsWith(`chrome-extension://${extension.id}/`) &&
        version.runningStatus === "running",
    );
    if (active) versionId = active.versionId;
  });
  try {
    await cdp.send("ServiceWorker.enable");
    await expect.poll(() => versionId).toBeDefined();
    if (!versionId) throw new Error("Running extension Worker version is missing");
    await cdp.send("ServiceWorker.stopWorker", { versionId });
    await expect.poll(() => stopped).toBe(true);
  } finally {
    await cdp.detach();
  }
}

async function readConsole(extension: ExtensionHarness, expected: string) {
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
    .fill("CONSOLE_LOG_CAPTURE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(
      async () =>
        (await extension.toolCalls("console_logs")).find((call) =>
          call.observation?.includes(expected),
        )?.observation,
    )
    .toContain(expected)
    .catch(async (cause) => {
      const calls = await extension.toolCalls("console_logs");
      const messages = (await extension.messages())
        .filter(({ content }) => content.includes("error") || content.includes("failed"))
        .map(({ content }) => content.slice(0, 500));
      const worker = await extension.worker();
      const debuggerState = await worker.evaluate(async (targetUrl) => {
        const tab = (await chrome.tabs.query({})).find(({ url }) => url === targetUrl);
        if (tab?.id === undefined) return { tabPresent: false };
        const target = (await chrome.debugger.getTargets()).find(({ tabId }) => tabId === tab.id);
        try {
          await chrome.debugger.sendCommand({ tabId: tab.id }, "Page.getLayoutMetrics");
          return { attached: target?.attached, extensionOwnsSession: true };
        } catch (cause) {
          return {
            attached: target?.attached,
            extensionOwnsSession: false,
            error: cause instanceof Error ? cause.message : String(cause),
          };
        }
      }, extension.page.url());
      const diagnostics = {
        calls: calls.map((call) => ({
          status: call.status,
          observation: call.observation?.slice(0, 200),
        })),
        messages,
        debuggerState,
      };
      throw new Error(`Console history fixture failed: ${JSON.stringify(diagnostics)}`, { cause });
    });
  await expect(extension.page.getByRole("button", { name: "发送指令" })).toBeEnabled();
  await expect
    .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
    .toBe(true);
  const observation = (await extension.toolCalls("console_logs")).find((call) =>
    call.observation?.includes(expected),
  )?.observation;
  if (!observation) throw new Error("Console read did not produce an observation");
  return JSON.parse(observation) as { logs: Array<{ text: string }> };
}

test("retains page console history across actual Worker restarts and respects clear and navigation", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  const marker = await extension.page.evaluate(() => {
    const marker = crypto.randomUUID();
    document.documentElement.dataset.consoleHistoryMarker = marker;
    console.warn("console-history-before-worker-stop");
    return marker;
  });
  await readConsole(extension, "console-history-before-worker-stop");
  await restartWorkerWithoutNavigating(extension);
  await extension.page.evaluate(() => console.error("console-history-after-worker-stop"));
  const restored = await readConsole(extension, "console-history-after-worker-stop");
  expect(restored.logs.map(({ text }) => text)).toContain("console-history-before-worker-stop");
  expect(
    restored.logs.filter(({ text }) => text === "console-history-before-worker-stop"),
  ).toHaveLength(1);
  expect(await extension.page.locator("html").getAttribute("data-console-history-marker")).toBe(
    marker,
  );

  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("CONSOLE_LOG_CLEAR");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(
      async () =>
        (await extension.toolCalls("console_logs")).find(
          (call) => call.observation === '{"ok":true,"cleared":true}',
        )?.observation,
    )
    .toBe('{"ok":true,"cleared":true}');
  await extension.page.evaluate(() => console.info("console-history-after-clear"));
  await restartWorkerWithoutNavigating(extension);
  const cleared = await readConsole(extension, "console-history-after-clear");
  expect(cleared.logs.some(({ text }) => text.includes("worker-stop"))).toBe(false);
  expect(await extension.page.locator("html").getAttribute("data-console-history-marker")).toBe(
    marker,
  );

  await extension.page.goto(`${providerServer.primaryUrl}/next`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.evaluate(() => console.log("console-history-after-navigation"));
  const navigated = await readConsole(extension, "console-history-after-navigation");
  expect(
    navigated.logs.some(({ text }) => text.includes("after-clear") || text.includes("worker-stop")),
  ).toBe(false);
});

test("captures all five levels and the exact 500-row MAIN-world history with the pinned diagnostic prefix", async ({
  extension,
}) => {
  await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
  const worker = await extension.worker();
  const documentId = await worker.evaluate(async (targetUrl) => {
    const tab = (await chrome.tabs.query({})).find(({ url }) => url === targetUrl);
    if (tab?.id === undefined) throw new Error("Console fixture tab is missing");
    const response = await chrome.tabs.sendMessage(
      tab.id,
      { version: 1, id: `request_${crypto.randomUUID()}`, method: "document.identity", params: {} },
      { frameId: 0 },
    );
    if (!response?.ok || typeof response.value?.documentId !== "string")
      throw new Error("Current console document identity is unavailable");
    return response.value.documentId as string;
  }, extension.page.url());
  const snapshots = await extension.page.evaluate(async (documentId) => {
    const command = (direction: "clear" | "flush") =>
      new Promise<{ sequence: number; entries: Array<{ level: string; text: string }> }>(
        (resolve, reject) => {
          const requestId = crypto.randomUUID();
          const channel =
            direction === "clear"
              ? "web-assist-page-console-clear.v1"
              : "web-assist-page-console-flush.v1";
          const timer = setTimeout(() => {
            window.removeEventListener("message", listener);
            reject(new Error("MAIN console history acknowledgement timed out"));
          }, 5000);
          const listener = (event: MessageEvent) => {
            if (
              event.source !== window ||
              event.data?.channel !== channel ||
              event.data?.documentId !== documentId ||
              event.data?.requestId !== requestId ||
              event.data?.direction !== (direction === "clear" ? "cleared" : "flushed")
            )
              return;
            clearTimeout(timer);
            window.removeEventListener("message", listener);
            resolve(
              direction === "flush"
                ? event.data.snapshot
                : { sequence: event.data.sequence, entries: [] },
            );
          };
          window.addEventListener("message", listener);
          window.postMessage({ channel, direction, documentId, requestId }, "*");
        },
      );
    await command("clear");
    const levels = ["log", "info", "warn", "error", "debug"] as const;
    for (let index = 0; index < 505; index++)
      console[levels[index % levels.length] ?? "log"](`retention-${index}`, { index });
    const full = await command("flush");
    console.warn("%c[web-assist] internal diagnostic");
    const filtered = await command("flush");
    console.info("[web-aſſist] page text");
    const unicode = await command("flush");
    return { full, filtered, unicode };
  }, documentId);
  expect(snapshots.full.entries).toHaveLength(500);
  expect(snapshots.full.entries[0]?.text).toBe('retention-5 {"index":5}');
  expect(snapshots.full.entries.at(-1)?.text).toBe('retention-504 {"index":504}');
  expect([...new Set(snapshots.full.entries.map(({ level }) => level))].sort()).toEqual([
    "debug",
    "error",
    "info",
    "log",
    "warn",
  ]);
  expect(snapshots.filtered.entries).toEqual(snapshots.full.entries);
  expect(snapshots.unicode.entries).toHaveLength(500);
  expect(snapshots.unicode.entries.at(-1)?.text).toBe("[web-aſſist] page text");
});

test("returns diagnostic-like page text after an empty first argument through the real console tool", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.evaluate(() => console.log("", "[web-assist] page second argument"));
  const result = await readConsole(extension, "[web-assist] page second argument");
  expect(result.logs.map(({ text }) => text)).toContain(" [web-assist] page second argument");
});
