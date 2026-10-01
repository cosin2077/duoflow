import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures/extension";

async function trajectoryState(page: import("@playwright/test").Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
      const request = indexedDB.open("web-assist");
      request.onsuccess = () => resolveDatabase(request.result);
      request.onerror = () => reject(request.error);
    });
    const readAll = <T>(store: string) =>
      new Promise<T[]>((resolveRecords, reject) => {
        const request = database.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolveRecords(request.result as T[]);
        request.onerror = () => reject(request.error);
      });
    try {
      const [traces, events] = await Promise.all([
        readAll<{ complete: boolean; eventCount: number; status: string }>("trajectoryTraces"),
        readAll<{ type: string; data: unknown }>("trajectoryEvents"),
      ]);
      return {
        traces: traces.map(({ complete, eventCount, status }) => ({
          complete,
          eventCount,
          status,
        })),
        events: events.map(({ type }) => type),
        serialized: JSON.stringify(events),
      };
    } finally {
      database.close();
    }
  });
}

test.beforeEach(async ({ extension, providerServer }) => {
  await extension.configureProvider(providerServer.primaryUrl);
});

test("records an Agent run in extension storage and exports a ZIP trace", async ({
  extension,
  providerServer,
}) => {
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...settings.agent, trajectoryEnabled: true },
  });

  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("READ_TITLE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("标题为 E2E Basic")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");

  const options = await extension.openExtensionPage("options.html");
  try {
    await expect
      .poll(() => trajectoryState(options))
      .toMatchObject({
        traces: [expect.objectContaining({ complete: true, status: "complete" })],
        events: expect.arrayContaining([
          "run_start",
          "model.request",
          "model.response",
          "tool.call",
          "tool.result",
        ]),
      });
    const stored = await trajectoryState(options);
    expect(stored.serialized).not.toContain("e2e-local-key");

    const trajectorySettings = options.locator('[data-settings-section="trajectory"]');
    await trajectorySettings.scrollIntoViewIfNeeded();
    await expect(trajectorySettings.locator(".wa-trajectory-row")).toHaveCount(1);
    const downloadPromise = options.waitForEvent("download");
    await trajectorySettings.getByRole("button", { name: "导出 ZIP" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/-trajectory\.zip$/u);
    const archivePath = await download.path();
    if (!archivePath) throw new Error("轨迹 ZIP 没有写入 Chromium 下载目录");
    const archive = await readFile(archivePath);
    expect(archive.subarray(0, 2).toString("ascii")).toBe("PK");
    expect(archive.byteLength).toBeGreaterThan(100);
  } finally {
    await options.close();
  }
});
