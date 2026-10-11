import { expect, test } from "./fixtures/extension";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

test("verifies an actual OOPIF, addresses its exact content executor and rejects an old document after reload", async ({
  extension,
  providerServer,
}) => {
  const frameUrl = `${providerServer.secondaryUrl}/frame`;
  const frame = extension.page.frameLocator(`iframe[src="${frameUrl}"]`);
  await expect(frame.getByRole("button", { name: "Frame action" })).toBeVisible();
  const inspector = await extension.context.newCDPSession(extension.page);
  try {
    await expect
      .poll(async () =>
        (await inspector.send("Target.getTargets")).targetInfos.some(
          (target) => target.type === "iframe" && target.url === frameUrl,
        ),
      )
      .toBe(true);
  } finally {
    await inspector.detach();
  }
  const locate = async () =>
    (await extension.worker()).evaluate(
      async ({ url, frameUrl }) => {
        const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
        if (tab?.id === undefined) throw new Error("fixture tab missing");
        const child = (await chrome.webNavigation.getAllFrames({ tabId: tab.id }))?.find(
          (f) => f.url === frameUrl && f.frameId !== 0,
        );
        if (!child) throw new Error("OOPIF frame missing");
        const identity = await chrome.tabs.sendMessage(
          tab.id,
          {
            version: 1,
            id: `request_${crypto.randomUUID()}`,
            method: "document.identity",
            params: {},
          },
          { frameId: child.frameId },
        );
        if (!identity?.ok || !identity.value?.documentId) throw new Error("frame executor missing");
        return {
          tabId: tab.id,
          frameId: child.frameId,
          documentId: identity.value.documentId as string,
        };
      },
      { url: extension.page.url(), frameUrl },
    );
  const waitForFrame = async (previous?: string) => {
    await expect
      .poll(async () => {
        try {
          const target = await locate();
          return target.documentId && target.documentId !== previous;
        } catch (error) {
          if (error instanceof Error && error.message.includes("Receiving end does not exist"))
            return false;
          throw error;
        }
      })
      .toBe(true);
    return locate();
  };
  const original = await waitForFrame();
  await frame.getByRole("button", { name: "Frame action" }).evaluate((button) =>
    button.addEventListener("click", (event) => {
      button.ownerDocument.body.dataset.frameClicked = String(event.isTrusted);
    }),
  );
  const execute = async (target: typeof original, command: Record<string, unknown>) =>
    (await extension.worker()).evaluate(
      async ({ target, command }) =>
        chrome.tabs.sendMessage(
          target.tabId,
          {
            version: 1,
            id: `request_${crypto.randomUUID()}`,
            method: "page.execute",
            params: { documentId: target.documentId, command },
          },
          { frameId: target.frameId },
        ),
      { target, command },
    );
  const snapshot = await execute(original, { type: "snapshot" });
  expect(snapshot.ok).toBe(true);
  expect(snapshot.value.nodes).toContainEqual(expect.objectContaining({ name: "Frame action" }));
  await execute(original, {
    type: "click",
    index: snapshot.value.nodes.find((n: { name: string }) => n.name === "Frame action").index,
  });
  await expect(frame.locator("body")).toHaveAttribute("data-frame-clicked", "false");
  await stopExtensionWorkerWithoutNavigating(extension);
  await extension.rpc("settings.get", {});
  expect((await execute(original, { type: "snapshot" })).ok).toBe(true);
  await extension.page.locator("iframe").evaluate((element: HTMLIFrameElement) => {
    element.setAttribute("src", element.src);
  });
  const fresh = await waitForFrame(original.documentId);
  const stale = await execute({ ...fresh, documentId: original.documentId }, { type: "snapshot" });
  expect(stale).toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
  expect((await execute(fresh, { type: "snapshot" })).ok).toBe(true);
});
