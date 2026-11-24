import { PRODUCT_NAME } from "@web-assist/brand";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures/extension";

test("loads the explicitly selected live development extension", async ({ extension }) => {
  const selected = process.env.WEB_ASSIST_E2E_EXTENSION_PATH;
  test.skip(!selected?.endsWith("chrome-mv3-dev"), "Requires pnpm dev and its output directory");
  if (!selected) throw new Error("Development extension path is missing");
  const selectedManifest = JSON.parse(await readFile(join(selected, "manifest.json"), "utf8"));
  const manifest = await (await extension.worker()).evaluate(() => chrome.runtime.getManifest());
  const policy = manifest.content_security_policy;
  if (!policy || typeof policy === "string") throw new Error("MV3 development CSP is missing");
  if (!manifest.background || !("service_worker" in manifest.background))
    throw new Error("MV3 service worker is missing");
  expect(policy.extension_pages).toBe(selectedManifest.content_security_policy.extension_pages);
  expect(manifest.background?.service_worker).toBe(selectedManifest.background.service_worker);
  expect(policy.extension_pages).toContain("http://localhost:");
  const server = await (await extension.worker()).evaluate(async () => {
    const policy = chrome.runtime.getManifest().content_security_policy;
    const text = policy && typeof policy !== "string" ? (policy.extension_pages ?? "") : "";
    const url = text.match(/http:\/\/localhost:\d+/u)?.[0];
    if (!url) throw new Error("Development server is missing from the extension CSP");
    const response = await fetch(`${url}/@vite/client`, { cache: "no-store" });
    return { status: response.status, text: await response.text() };
  });
  expect(server.status).toBe(200);
  expect(server.text).toContain("WebSocket");
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(extension.page.locator(".wa-page-panel")).toBeVisible();
  const screenshot = test.info().outputPath("development-extension-loaded.png");
  await extension.page.screenshot({ path: screenshot });
  await test.info().attach("development-extension-loaded", { path: screenshot });
});
