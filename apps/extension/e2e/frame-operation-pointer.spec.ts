import type { Frame, Locator, Page } from "@playwright/test";
import { type ExtensionHarness as Extension, expect, test } from "./fixtures/extension";

async function targetFrame(extension: Extension, marker: string) {
  let target: { tabId: number; frameId: number; documentId: string } | undefined;
  await expect
    .poll(async () => {
      try {
        target = await (await extension.worker()).evaluate(
          async ({ url, marker }) => {
            const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
            if (tab?.id === undefined) throw Error("fixture tab missing");
            const frames = await chrome.scripting.executeScript({
              target: { tabId: tab.id, allFrames: true },
              func: () => document.body?.dataset.pointerFrame,
            });
            const child = frames.find(({ result }) => result === marker);
            if (!child) throw Error("fixture child missing");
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
            if (!identity?.ok) throw Error("child executor not ready");
            return {
              tabId: tab.id,
              frameId: child.frameId,
              documentId: identity.value.documentId as string,
            };
          },
          { url: extension.page.url(), marker },
        );
        return true;
      } catch {
        return false;
      }
    })
    .toBe(true);
  if (!target) throw Error("fixture frame not ready");
  return target;
}

async function execute(extension: Extension, marker: string, command: Record<string, unknown>) {
  const target = await targetFrame(extension, marker);
  const result = await (await extension.worker()).evaluate(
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
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return result.value;
}

async function clickFrame(extension: Extension, marker: string) {
  const snapshot = await execute(extension, marker, { type: "snapshot" });
  const target = snapshot.nodes.find((node: { name: string }) => node.name === "Frame action");
  if (!target) throw Error("frame button missing from snapshot");
  await execute(extension, marker, {
    type: "click",
    index: target.index,
    revision: snapshot.revision,
  });
}

async function mark(frame: Frame, marker: string) {
  await frame.locator("#frame-button").evaluate((button, marker) => {
    button.ownerDocument.body.dataset.pointerFrame = marker;
    button.setAttribute("data-click-count", "0");
    button.addEventListener("click", () =>
      button.setAttribute(
        "data-click-count",
        String(Number(button.getAttribute("data-click-count")) + 1),
      ),
    );
  }, marker);
}

async function expectPoint(page: Page, point: { x: number; y: number }) {
  const pointer = page.locator("#webassist-agent-pointer");
  await expect(pointer).toHaveAttribute("data-action", "点击");
  await expect
    .poll(async () =>
      pointer.evaluate((host, point) => {
        const transform =
          host.shadowRoot?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor")?.style
            .transform ?? "";
        const match = transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/u);
        return match
          ? Math.max(
              Math.abs(Number(match[1]) + 5 - point.x),
              Math.abs(Number(match[2]) + 3 - point.y),
            )
          : 9999;
      }, point),
    )
    .toBeLessThan(1);
}

async function center(locator: Locator) {
  const point = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  const frame = await (await locator.elementHandle())?.ownerFrame();
  if (!frame) throw Error("target frame missing");
  return pointInTop(frame, point);
}

async function pointInTop(
  frame: Frame,
  point: { x: number; y: number },
): Promise<{ x: number; y: number }> {
  const parent = frame.parentFrame();
  if (!parent) return point;
  const viewport = await frame.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const mapped = await (await frame.frameElement()).evaluate(
    (element, { point, viewport }) => {
      if (!(element instanceof HTMLIFrameElement)) throw Error("fixture owner is not an iframe");
      const rect = element.getBoundingClientRect();
      const scaleX = rect.width / element.offsetWidth,
        scaleY = rect.height / element.offsetHeight;
      return {
        x:
          rect.left +
          scaleX * (element.clientLeft + (point.x * element.clientWidth) / viewport.width),
        y:
          rect.top +
          scaleY * (element.clientTop + (point.y * element.clientHeight) / viewport.height),
      };
    },
    { point, viewport },
  );
  return pointInTop(parent, mapped);
}

test("same URL sibling frames each relay to their own iframe", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  await page.evaluate((url) => {
    document.querySelector("main")?.replaceChildren();
    for (const frame of document.querySelectorAll("iframe")) frame.remove();
    for (const id of ["first", "second"]) {
      const frame = document.createElement("iframe");
      frame.id = id;
      frame.src = url;
      frame.style.cssText =
        "position:fixed;top:100px;left:" +
        (id === "first" ? 30 : 560) +
        "px;width:400px;height:200px;border:4px solid black";
      document.body.append(frame);
    }
  }, `${providerServer.secondaryUrl}/frame`);
  for (const marker of ["first", "second"]) {
    const owner = page.locator(`#${marker}`);
    await expect(page.frameLocator(`#${marker}`).locator("#frame-button")).toBeVisible();
    const frame = await (await owner.elementHandle())?.contentFrame();
    if (!frame) throw Error("child frame missing");
    await mark(frame, marker);
  }
  for (const marker of ["second", "first"]) {
    const button = page.frameLocator(`#${marker}`).locator("#frame-button");
    await clickFrame(extension, marker);
    await expect(button).toHaveAttribute("data-click-count", "1");
    await expectPoint(page, await center(button));
    await expect(page.frameLocator(`#${marker}`).locator("#webassist-agent-pointer")).toHaveCount(
      0,
    );
  }
  await page.screenshot({ path: testInfo.outputPath("same-url.png") });
});

test("legitimate runtime sender with wrong token cannot relay an action", async ({ extension }) => {
  const page = extension.page;
  await expect(page.frameLocator("iframe").locator("#frame-button")).toBeVisible();
  const frame = page.frames().find((frame) => frame !== page.mainFrame());
  if (!frame) throw Error("child frame missing");
  await mark(frame, "wrong-token");
  const target = await targetFrame(extension, "wrong-token");
  const rejected = await (await extension.worker()).evaluate(async (target) => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: target.tabId, frameIds: [target.frameId] },
      world: "ISOLATED",
      func: () =>
        chrome.runtime.sendMessage({
          type: "web-assist.operation-pointer.action",
          token: "123e4567-e89b-42d3-a456-426614174099",
          action: "伪造点击",
          rect: { left: 1, top: 2, width: 30, height: 20 },
          viewportWidth: innerWidth,
          viewportHeight: innerHeight,
        }),
    });
    return result?.result;
  }, target);
  expect(rejected).toBe(false);
  await expect(page.locator("#webassist-agent-pointer")).not.toHaveAttribute(
    "data-action",
    "伪造点击",
  );
  await clickFrame(extension, "wrong-token");
  await expectPoint(page, await center(frame.locator("#frame-button")));
});
