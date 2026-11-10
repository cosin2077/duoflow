import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { type ExtensionHarness, expect, test } from "./extension";

/** Use Chrome's normal filename handling, instead of Playwright's UUID renaming.
 * Only the isolated test profile is affected; the extension's downloads API,
 * persistent Blob owner and terminal cleanup run unchanged.
 */
export async function nativeArtifactDownload(
  extension: ExtensionHarness,
  expectedFilename: string,
  trigger: () => Promise<unknown>,
) {
  const cdp = await extension.context.newCDPSession(extension.page);
  try {
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: extension.downloadsPath,
      eventsEnabled: true,
    });
  } finally {
    await cdp.detach();
  }
  const worker = await extension.worker();
  const before = await worker.evaluate(async () =>
    (await chrome.downloads.search({})).map(({ id }) => id),
  );
  const fresh = () =>
    worker.evaluate(
      async ({ before, extensionId }) =>
        (await chrome.downloads.search({})).filter(
          (item) =>
            !before.includes(item.id) &&
            item.byExtensionId === extensionId &&
            item.url.startsWith(`blob:chrome-extension://${extensionId}/`),
        ),
      { before, extensionId: extension.id },
    );
  await trigger();
  await expect.poll(fresh).toHaveLength(1);
  const [started] = await fresh();
  if (!started) throw new Error("Chrome did not register the attachment download");
  const read = () =>
    worker.evaluate(async (id) => (await chrome.downloads.search({ id }))[0], started.id);
  await expect.poll(read).toMatchObject({ state: "complete", exists: true });
  const item = await read();
  if (!item) throw new Error("Chrome lost the completed attachment download");
  // Each fixture uses an empty download directory and unique names. Chrome's
  // conflictAction: "uniquify" may add a suffix on collisions; none is expected here.
  expect(basename(item.filename)).toBe(expectedFilename);
  const bytes = await readFile(item.filename);
  expect(item.fileSize).toBe(bytes.byteLength);
  expect(item.bytesReceived).toBe(bytes.byteLength);
  expect(item.totalBytes).toBe(bytes.byteLength);
  await test.info().attach(`native-download-${expectedFilename}`, {
    body: JSON.stringify({
      filename: basename(item.filename),
      state: item.state,
      bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }),
    contentType: "application/json",
  });
  return { item, bytes };
}
