# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: oopif.spec.ts >> verifies an actual OOPIF, addresses its exact content executor and rejects an old document after reload
- Location: e2e/oopif.spec.ts:4:1

# Error details

```
Error: worker.evaluate: Error: Could not establish connection. Receiving end does not exist.
```

# Page snapshot

```yaml
- main [ref=e2]:
  - heading "Web Assist E2E" [level=1] [ref=e3]
  - button "Primary action" [ref=e4]
  - textbox "E2E input" [ref=e5]
  - iframe [active] [ref=e6]:
    - button "Frame action" [ref=f1e2]
```

# Test source

```ts
  1  | import { expect, test } from "./fixtures/extension";
  2  | import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";
  3  | 
  4  | test("verifies an actual OOPIF, addresses its exact content executor and rejects an old document after reload", async ({
  5  |   extension,
  6  |   providerServer,
  7  | }) => {
  8  |   const frameUrl = `${providerServer.secondaryUrl}/frame`;
  9  |   const frame = extension.page.frameLocator(`iframe[src="${frameUrl}"]`);
  10 |   await expect(frame.getByRole("button", { name: "Frame action" })).toBeVisible();
  11 |   const inspector = await extension.context.newCDPSession(extension.page);
  12 |   try {
  13 |     await expect
  14 |       .poll(async () =>
  15 |         (await inspector.send("Target.getTargets")).targetInfos.some(
  16 |           (target) => target.type === "iframe" && target.url === frameUrl,
  17 |         ),
  18 |       )
  19 |       .toBe(true);
  20 |   } finally {
  21 |     await inspector.detach();
  22 |   }
  23 |   const locate = async () =>
> 24 |     (await extension.worker()).evaluate(
     |                                ^ Error: worker.evaluate: Error: Could not establish connection. Receiving end does not exist.
  25 |       async ({ url, frameUrl }) => {
  26 |         const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
  27 |         if (tab?.id === undefined) throw new Error("fixture tab missing");
  28 |         const child = (await chrome.webNavigation.getAllFrames({ tabId: tab.id }))?.find(
  29 |           (f) => f.url === frameUrl && f.frameId !== 0,
  30 |         );
  31 |         if (!child) throw new Error("OOPIF frame missing");
  32 |         const identity = await chrome.tabs.sendMessage(
  33 |           tab.id,
  34 |           {
  35 |             version: 1,
  36 |             id: `request_${crypto.randomUUID()}`,
  37 |             method: "document.identity",
  38 |             params: {},
  39 |           },
  40 |           { frameId: child.frameId },
  41 |         );
  42 |         if (!identity?.ok || !identity.value?.documentId) throw new Error("frame executor missing");
  43 |         return {
  44 |           tabId: tab.id,
  45 |           frameId: child.frameId,
  46 |           documentId: identity.value.documentId as string,
  47 |         };
  48 |       },
  49 |       { url: extension.page.url(), frameUrl },
  50 |     );
  51 |   const original = await locate();
  52 |   await frame.getByRole("button", { name: "Frame action" }).evaluate((button) =>
  53 |     button.addEventListener("click", (event) => {
  54 |       button.ownerDocument.body.dataset.frameClicked = String(event.isTrusted);
  55 |     }),
  56 |   );
  57 |   const execute = async (target: typeof original, command: Record<string, unknown>) =>
  58 |     (await extension.worker()).evaluate(
  59 |       async ({ target, command }) =>
  60 |         chrome.tabs.sendMessage(
  61 |           target.tabId,
  62 |           {
  63 |             version: 1,
  64 |             id: `request_${crypto.randomUUID()}`,
  65 |             method: "page.execute",
  66 |             params: { documentId: target.documentId, command },
  67 |           },
  68 |           { frameId: target.frameId },
  69 |         ),
  70 |       { target, command },
  71 |     );
  72 |   const snapshot = await execute(original, { type: "snapshot" });
  73 |   expect(snapshot.ok).toBe(true);
  74 |   expect(snapshot.value.nodes).toContainEqual(expect.objectContaining({ name: "Frame action" }));
  75 |   await execute(original, {
  76 |     type: "click",
  77 |     index: snapshot.value.nodes.find((n: { name: string }) => n.name === "Frame action").index,
  78 |   });
  79 |   await expect(frame.locator("body")).toHaveAttribute("data-frame-clicked", "false");
  80 |   await stopExtensionWorkerWithoutNavigating(extension);
  81 |   await extension.rpc("settings.get", {});
  82 |   expect((await execute(original, { type: "snapshot" })).ok).toBe(true);
  83 |   await extension.page.locator("iframe").evaluate((element: HTMLIFrameElement) => {
  84 |     element.src = element.src;
  85 |   });
  86 |   await expect.poll(async () => (await locate()).documentId).not.toBe(original.documentId);
  87 |   const fresh = await locate();
  88 |   const stale = await execute({ ...fresh, documentId: original.documentId }, { type: "snapshot" });
  89 |   expect(stale).toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
  90 |   expect((await execute(fresh, { type: "snapshot" })).ok).toBe(true);
  91 | });
  92 | 
```