import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures/extension";

async function readRecoveryState({ id, extensionId }: { id: string; extensionId: string }) {
  const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
    const request = indexedDB.open("web-assist");
    request.onsuccess = () => resolveDatabase(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const pending = await new Promise<unknown>((resolveRecord, reject) => {
      const request = database
        .transaction("pendingDownloads")
        .objectStore("pendingDownloads")
        .get(id);
      request.onsuccess = () => resolveRecord(request.result);
      request.onerror = () => reject(request.error);
    });
    const leases = (await chrome.storage.local.get("webAssist.offscreen.persistentLeases.v1"))[
      "webAssist.offscreen.persistentLeases.v1"
    ];
    const items = await chrome.downloads.search({});
    const download = items.find((item) =>
      item.url.startsWith(`blob:chrome-extension://${extensionId}/`),
    );
    return {
      pending: pending !== undefined,
      leases,
      offscreen: await chrome.offscreen.hasDocument(),
      download: download && {
        id: download.id,
        state: download.state,
        url: download.url,
        filename: download.filename,
      },
    };
  } finally {
    database.close();
  }
}

test("recovers an offscreen Blob download after the service worker restarts", async ({
  extension,
}) => {
  const options = await extension.openExtensionPage("options.html");
  const filename = `offscreen-recovery-${crypto.randomUUID()}.txt`;
  const downloadId = `e2e-${crypto.randomUUID()}`;
  const content = `recovered-download:${crypto.randomUUID()}`;
  await options.evaluate(
    async ({ downloadId, filename, content }) => {
      const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
        const request = indexedDB.open("web-assist");
        request.onsuccess = () => resolveDatabase(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise<void>((resolveRecord, reject) => {
          const transaction = database.transaction("pendingDownloads", "readwrite");
          transaction.objectStore("pendingDownloads").put({
            id: downloadId,
            filename,
            blob: new Blob([content], { type: "text/plain" }),
            createdAt: Date.now(),
          });
          transaction.oncomplete = () => resolveRecord();
          transaction.onerror = () => reject(transaction.error);
        });
      } finally {
        database.close();
      }
    },
    { downloadId, filename, content },
  );
  await options.close();

  await extension.reload();
  const worker = await extension.worker();
  await expect
    .poll(() => worker.evaluate(readRecoveryState, { id: downloadId, extensionId: extension.id }))
    .toMatchObject({
      pending: false,
      leases: [],
      offscreen: false,
      download: { state: "complete" },
    });
  const recovery = await worker.evaluate(readRecoveryState, {
    id: downloadId,
    extensionId: extension.id,
  });
  const recoveredDownload = recovery.download;
  if (!recoveredDownload) throw new Error("Chromium did not register the recovered download");
  await expect
    .poll(() => readFile(recoveredDownload.filename, "utf8").catch(() => undefined))
    .toBe(content);
});
