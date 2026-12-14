import type { Frame, Locator, Page } from "@playwright/test";
import { type ExtensionHarness as Extension, expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, "playwright-frame-pointer-e2e");
  await check();
});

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
        const cursor = host.shadowRoot?.querySelector<HTMLElement>(
          ".wa-agent-operation-pointer__cursor",
        );
        if (!cursor) return Infinity;
        const rect = cursor.getBoundingClientRect();
        // Compare the rendered hotspot, including the cursor transition, to the actual frame point.
        const [x, y] = getComputedStyle(cursor).transformOrigin.split(" ").map(Number.parseFloat);
        return Math.max(
          Math.abs(rect.left + (x ?? NaN) - point.x),
          Math.abs(rect.top + (y ?? NaN) - point.y),
        );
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
          type: "duoflow.operation-pointer.action",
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

for (const crossOrigin of [false, true]) {
  test(`nested frames accumulate offsets and scale (${crossOrigin ? "cross-origin" : "same-origin"}) and reject forged messages`, async ({
    extension,
    providerServer,
  }, testInfo) => {
    const page = extension.page;
    const childUrl = `${crossOrigin ? providerServer.secondaryUrl : providerServer.primaryUrl}/pointer-leaf`;
    await page.route("**/pointer-leaf", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><body><button id="frame-button" style="position:absolute;left:50px;top:40px;width:280px;height:90px">Frame action</button></body>',
      }),
    );
    await page.route("**/pointer-parent", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><iframe id="inner" src="${childUrl}" style="position:absolute;left:45px;top:60px;width:500px;height:220px;border:5px solid black;transform:scale(.8,1.1);transform-origin:top left"></iframe></body>`,
      }),
    );
    await page.evaluate((parentUrl) => {
      for (const frame of document.querySelectorAll("iframe")) frame.remove();
      document.querySelector("main")?.replaceChildren();
      const outer = document.createElement("iframe");
      outer.id = "outer";
      outer.src = parentUrl;
      outer.style.cssText =
        "position:fixed;left:80px;top:180px;width:700px;height:400px;border:7px solid black;transform:scale(1.1,.9);transform-origin:top left";
      document.body.append(outer);
    }, `${providerServer.primaryUrl}/pointer-parent`);
    const button = page.frameLocator("#outer").frameLocator("#inner").locator("#frame-button");
    await expect(button).toBeVisible();
    const leaf = await (await button.elementHandle())?.ownerFrame();
    if (!leaf) throw Error("leaf missing");
    await mark(leaf, "nested");
    if (crossOrigin) {
      const inspector = await extension.context.newCDPSession(page);
      try {
        await expect
          .poll(async () =>
            (await inspector.send("Target.getTargets")).targetInfos.some(
              (target) => target.type === "iframe" && target.url === childUrl,
            ),
          )
          .toBe(true);
      } finally {
        await inspector.detach();
      }
    }
    const topPointer = page.locator("#webassist-agent-pointer");
    const forge = async () =>
      leaf.evaluate(() => {
        const fake = {
          type: "duoflow.operation-pointer.relay",
          token: "123e4567-e89b-42d3-a456-426614174099",
          frameId: 1,
          documentId: "forged",
          action: "伪造点击",
          rect: { left: 500, top: 600, width: 20, height: 30 },
          viewportWidth: innerWidth,
          viewportHeight: innerHeight,
        };
        window.parent.postMessage(fake, "*");
        window.top?.postMessage(fake, "*");
      });
    await forge();
    await expect(topPointer).not.toHaveAttribute("data-action", "伪造点击");
    await clickFrame(extension, "nested");
    await expect(button).toHaveAttribute("data-click-count", "1");
    const expected = await center(button);
    await expectPoint(page, expected);
    await forge();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expectPoint(page, expected);
    await expect(topPointer).toHaveAttribute("data-action", "点击");
    const clickPoint = await button.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + 19, y: rect.top + 21 };
    });
    await execute(extension, "nested", {
      type: "clickAt",
      x: clickPoint.x,
      y: clickPoint.y,
      space: "viewport",
    });
    await expect(button).toHaveAttribute("data-click-count", "2");
    await expectPoint(page, await pointInTop(leaf, clickPoint));
    for (const frame of page.frames().filter((frame) => frame !== page.mainFrame()))
      await expect(frame.locator("#webassist-agent-pointer")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("nested.png") });
  });
}

test("off-center clickAt relays the actual click point and preserves the element highlight", async ({
  extension,
}, testInfo) => {
  const page = extension.page;
  const button = page.frameLocator("iframe").locator("#frame-button");
  await expect(button).toBeVisible();
  await page.locator("iframe").evaluate((element) => {
    element.style.cssText =
      "position:fixed;left:100px;top:200px;width:500px;height:240px;border:6px solid black;transform:scale(1.2,.8);transform-origin:top left";
  });
  await button.evaluate((element) => {
    if (!(element instanceof HTMLButtonElement)) throw Error("fixture target is not a button");
    element.style.cssText = "position:absolute;left:50px;top:40px;width:280px;height:100px";
    element.addEventListener("click", (event) =>
      element.setAttribute("data-click-point", `${event.clientX},${event.clientY}`),
    );
  });
  const frame = await (await button.elementHandle())?.ownerFrame();
  if (!frame) throw Error("child frame missing");
  await mark(frame, "click-point");
  const point = await button.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + 17, y: rect.top + 23 };
  });
  const box = await button.evaluate((element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  });
  const start = await pointInTop(frame, { x: box.left, y: box.top });
  const end = await pointInTop(frame, { x: box.right, y: box.bottom });
  const expected = await pointInTop(frame, point);
  await page.bringToFront();
  await execute(extension, "click-point", {
    type: "clickAt",
    x: point.x,
    y: point.y,
    space: "viewport",
  });
  await expect(button).toHaveAttribute("data-click-count", "1");
  await expect(button).toHaveAttribute("data-click-point", `${point.x},${point.y}`);
  const highlight = page.locator(
    "#webassist-agent-pointer .wa-agent-operation-pointer__highlight-rect",
  );
  await expect(highlight).toHaveCount(1);
  const geometry = await highlight.evaluate((element: HTMLElement) => ({
    left: Number.parseFloat(element.style.left),
    top: Number.parseFloat(element.style.top),
    width: Number.parseFloat(element.style.width),
    height: Number.parseFloat(element.style.height),
  }));
  expect(geometry.left).toBeCloseTo(start.x, 1);
  expect(geometry.top).toBeCloseTo(start.y, 1);
  expect(geometry.width).toBeCloseTo(end.x - start.x, 1);
  expect(geometry.height).toBeCloseTo(end.y - start.y, 1);
  await expectPoint(page, expected);
  await page.screenshot({ path: testInfo.outputPath("off-center.png") });
});
