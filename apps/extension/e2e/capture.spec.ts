import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

async function selectText(page: import("@playwright/test").Page, selector: string): Promise<void> {
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Selection target is missing: ${selector}`);
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 3, y, { steps: 8 });
  await page.mouse.up();
}

async function selectCaptureRegion(page: import("@playwright/test").Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "区域截图" });
  const stage = dialog.locator(".wa-capture-stage");
  const bounds = await stage.boundingBox();
  if (!bounds) throw new Error("capture stage is missing");
  await page.mouse.move(bounds.x + bounds.width * 0.15, bounds.y + bounds.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.65, bounds.y + bounds.height * 0.7, {
    steps: 4,
  });
  await page.mouse.up();
}

test("captures a nonblank visible page and attaches the selected region to the Agent", async ({
  extension,
  providerServer,
}) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  await check();
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  const uiSentinelInstalled = await extension.page.evaluate(() => {
    const host = Array.from(document.querySelectorAll<HTMLElement>("*")).find((element) =>
      element.shadowRoot?.querySelector('[aria-label=`打开 ${PRODUCT_NAME}`]'),
    );
    if (!host?.shadowRoot) return false;
    const sentinel = document.createElement("div");
    sentinel.id = "capture-owned-ui-sentinel";
    sentinel.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:rgb(255,0,255)";
    host.shadowRoot.append(sentinel);
    return true;
  });
  expect(uiSentinelInstalled).toBe(true);
  await extension.page.keyboard.press("Alt+s");
  await check();

  const dialog = extension.page.getByRole("dialog", { name: "区域截图" });
  await expect(dialog).toBeVisible();
  await check();
  const capturedImage = dialog.locator(".wa-capture-stage > img");
  const pixels = await capturedImage.evaluate(async (element) => {
    const image = element as HTMLImageElement;
    if (!image.complete || !image.naturalWidth) {
      await new Promise<void>((resolve, reject) => {
        image.addEventListener("load", () => resolve(), { once: true });
        image.addEventListener("error", () => reject(new Error("capture image failed")), {
          once: true,
        });
      });
    }
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("capture canvas is unavailable");
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonwhite = 0;
    let sentinel = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset] === 255 && data[offset + 1] === 0 && data[offset + 2] === 255) {
        sentinel += 1;
      }
      if (
        (data[offset] ?? 255) < 245 ||
        (data[offset + 1] ?? 255) < 245 ||
        (data[offset + 2] ?? 255) < 245
      ) {
        nonwhite += 1;
      }
    }
    return { width: canvas.width, height: canvas.height, nonwhite, sentinel };
  });
  expect(pixels.width).toBeGreaterThan(100);
  expect(pixels.height).toBeGreaterThan(100);
  expect(pixels.nonwhite).toBeGreaterThan(100);
  expect(pixels.sentinel).toBe(0);
  const uiRestored = await extension.page.evaluate(() => {
    const host = Array.from(document.querySelectorAll<HTMLElement>("*")).find((element) =>
      element.shadowRoot?.querySelector("#capture-owned-ui-sentinel"),
    );
    return host ? getComputedStyle(host).visibility !== "hidden" : false;
  });
  expect(uiRestored).toBe(true);

  await selectCaptureRegion(extension.page);
  await check();

  await expect(dialog.locator(".wa-capture-selection")).toBeVisible();
  await expect(dialog.locator("[data-resize-handle]")).toHaveCount(8);
  await dialog.getByRole("button", { name: /交给 Agent/ }).click();
  await check();

  await expect(dialog).toHaveCount(0);
  await expect(extension.page.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toBeVisible();
  const attachments = extension.page.getByRole("list", { name: "待发送附件" });
  await expect(attachments).toBeVisible();
  await expect(attachments).toContainText("web-assist-shot-");
});

test("routes an Agent screenshot to the open Inline conversation", async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "问 Agent" }).click();
  await check();
  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  await expect(inline).toBeVisible();

  await extension.page.locator("h1").click();
  await extension.page.keyboard.press("Alt+s");
  await check();
  const capture = extension.page.getByRole("dialog", { name: "区域截图" });
  await expect(capture).toBeVisible();
  await selectCaptureRegion(extension.page);
  await capture.getByRole("button", { name: /交给 Agent/ }).click();
  await check();

  await expect(capture).toHaveCount(0);
  await expect(inline.getByRole("list", { name: "待发送附件" })).toContainText("web-assist-shot-");
  await expect(extension.page.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toHaveCount(0);
});
