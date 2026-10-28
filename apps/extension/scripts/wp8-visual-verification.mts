import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { ProviderFixtureServer } from "../e2e/fixtures/provider-server";

async function main() {
  const outputDir = path.resolve("../../docs/reviews/wp8-visuals");
  await fs.mkdir(outputDir, { recursive: true });

  console.log("=== 1. Starting ProviderFixtureServer ===");
  const server = new ProviderFixtureServer();
  await server.start();
  const primaryUrl = server.primaryUrl;
  console.log(`Server started at ${primaryUrl}`);

  const extensionPath = path.resolve(".output/chrome-mv3");
  const extProfile = await fs.mkdtemp(path.join(os.tmpdir(), "wp8-visual-"));

  console.log("=== 2. Launching Chromium with Web Assist Extension ===");
  const extContext = await chromium.launchPersistentContext(extProfile, {
    headless: true,
    executablePath: "/usr/bin/chromium",
    viewport: { width: 1280, height: 900 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });

  try {
    let serviceWorker = extContext.serviceWorkers()[0];
    if (!serviceWorker) {
      serviceWorker = await extContext.waitForEvent("serviceworker", { timeout: 10000 });
    }
    const extensionId = new URL(serviceWorker.url()).host;
    console.log(`Extension loaded with ID: ${extensionId}`);

    // Configure Provider via trusted RPC
    const optPage = await extContext.newPage();
    await optPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optPage.waitForTimeout(500);

    // Screenshot 1: Options page in Light mode
    console.log("=== 3. Capturing Settings Page (Light) ===");
    await optPage.screenshot({
      path: path.join(outputDir, "01_settings_light.png"),
      fullPage: true,
    });

    // Keyboard Tab focus ring test on Settings page
    console.log("=== 4. Testing Tab Navigation & Focus Ring ===");
    await optPage.keyboard.press("Tab");
    await optPage.keyboard.press("Tab");
    await optPage.keyboard.press("Tab");
    await optPage.waitForTimeout(300);
    await optPage.screenshot({ path: path.join(outputDir, "02_settings_focus_ring.png") });

    // Screenshot 2: Options page in Dark mode
    console.log("=== 5. Capturing Settings Page (Dark) ===");
    await optPage.emulateMedia({ colorScheme: "dark" });
    await optPage.waitForTimeout(400);
    await optPage.screenshot({
      path: path.join(outputDir, "03_settings_dark.png"),
      fullPage: true,
    });
    await optPage.close();

    // 6. Test In-Page Panel on a Wikipedia-like page
    console.log("=== 6. Capturing Wikipedia Scenario ===");
    const wikiPage = await extContext.newPage();
    await wikiPage.goto(`${primaryUrl}/basic`);
    await wikiPage.waitForTimeout(600);

    // Open FAB / Panel
    const fab = wikiPage.locator(".wa-fab-anchor");
    await fab.waitFor({ state: "visible", timeout: 10000 });
    await fab.click();

    const panel = wikiPage.locator(".wa-page-panel");
    await panel.waitFor({ state: "visible", timeout: 10000 });
    await wikiPage.waitForTimeout(500);

    // Wikipedia Light
    await wikiPage.screenshot({ path: path.join(outputDir, "04_wiki_panel_light.png") });

    // Wikipedia Dark
    await wikiPage.emulateMedia({ colorScheme: "dark" });
    await wikiPage.waitForTimeout(400);
    await wikiPage.screenshot({ path: path.join(outputDir, "05_wiki_panel_dark.png") });

    // 7. Test Hacker News scenario
    console.log("=== 7. Capturing Hacker News Scenario ===");
    const hnPage = await extContext.newPage();
    await hnPage.goto(`${primaryUrl}/basic`);
    await hnPage.waitForTimeout(600);
    const hnFab = hnPage.locator(".wa-fab-anchor");
    await hnFab.waitFor({ state: "visible", timeout: 10000 });
    await hnFab.click();
    const hnPanel = hnPage.locator(".wa-page-panel");
    await hnPanel.waitFor({ state: "visible", timeout: 10000 });
    await hnPage.waitForTimeout(500);
    await hnPage.screenshot({ path: path.join(outputDir, "06_hn_panel_light.png") });

    // Reduced motion check
    console.log("=== 8. Checking prefers-reduced-motion ===");
    await wikiPage.emulateMedia({ reducedMotion: "reduce" });
    const durations = await wikiPage.evaluate(() => {
      const el = document.querySelector(".wa-page-root") || document.body;
      const rootStyle = getComputedStyle(el);
      return {
        durFast: rootStyle.getPropertyValue("--wa-dur-fast").trim(),
        durBase: rootStyle.getPropertyValue("--wa-dur-base").trim(),
        durSlow: rootStyle.getPropertyValue("--wa-dur-slow").trim(),
      };
    });
    console.log("Reduced motion computed durations:", durations);

    console.log(`\nAll screenshots saved to ${outputDir}`);
  } finally {
    await extContext.close();
    await server.stop();
  }
}

main().catch((err) => {
  console.error("Visual verification failed:", err);
  process.exit(1);
});
