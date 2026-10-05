import type { ExtensionHarness } from "./extension";
import { expect } from "./extension";

export async function stopExtensionWorkerWithoutNavigating(
  extension: ExtensionHarness,
): Promise<void> {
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
