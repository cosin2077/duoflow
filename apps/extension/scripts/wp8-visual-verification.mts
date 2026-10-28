import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { ProviderFixtureServer } from "../e2e/fixtures/provider-server";

async function runExtensionSuite(options: {
  extensionPath: string;
  outputDir: string;
  primaryUrl: string;
  tag: string;
}) {
  const { extensionPath, outputDir, primaryUrl, tag } = options;
  await fs.mkdir(outputDir, { recursive: true });

  const extProfile = await fs.mkdtemp(path.join(os.tmpdir(), `wp8-visual-${tag}-`));
  console.log(`\n=== [${tag}] Launching Chromium with extension at ${extensionPath} ===`);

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
    console.log(`[${tag}] Extension loaded with ID: ${extensionId}`);

    // 1. Settings page (Light)
    console.log(`[${tag}] 1. Capturing Settings Page (Light)`);
    const optPage = await extContext.newPage();
    await optPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optPage.waitForTimeout(500);
    await optPage.screenshot({
      path: path.join(outputDir, "01_settings_light.png"),
      fullPage: true,
    });

    // 2. Settings page (Focus Ring)
    console.log(`[${tag}] 2. Testing Tab Navigation & Focus Ring`);
    await optPage.keyboard.press("Tab");
    await optPage.keyboard.press("Tab");
    await optPage.keyboard.press("Tab");
    await optPage.waitForTimeout(300);
    await optPage.screenshot({
      path: path.join(outputDir, "02_settings_focus_ring.png"),
    });

    // 3. Settings page (Dark)
    console.log(`[${tag}] 3. Capturing Settings Page (Dark)`);
    await optPage.emulateMedia({ colorScheme: "dark" });
    await optPage.waitForTimeout(400);
    await optPage.screenshot({
      path: path.join(outputDir, "03_settings_dark.png"),
      fullPage: true,
    });

    // 3b. Reduced motion check on Settings page
    if (tag === "HEAD") {
      console.log(`[${tag}] 3b. Checking prefers-reduced-motion`);
      await optPage.emulateMedia({ reducedMotion: "reduce" });
      const durations = await optPage.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement);
        return {
          durFast: rootStyle.getPropertyValue("--wa-dur-fast").trim(),
          durBase: rootStyle.getPropertyValue("--wa-dur-base").trim(),
          durSlow: rootStyle.getPropertyValue("--wa-dur-slow").trim(),
        };
      });
      console.log(`[${tag}] Reduced motion computed durations:`, durations);
      const isZero = (val: string) => val === "0s" || val === "0ms" || parseFloat(val) === 0;
      if (!isZero(durations.durFast) || !isZero(durations.durBase) || !isZero(durations.durSlow)) {
        throw new Error(`Reduced motion durations not zeroed: ${JSON.stringify(durations)}`);
      }
    }

    await optPage.close();

    // 4 & 5. Wikipedia Scenario (Light & Dark)
    console.log(`[${tag}] 4 & 5. Capturing Wikipedia Scenario`);
    const wikiPage = await extContext.newPage();
    await wikiPage.goto(`${primaryUrl}/basic`);
    await wikiPage.waitForTimeout(600);

    await wikiPage.evaluate(() => {
      document.title = "Artificial intelligence - Wikipedia";
      document.body.style.backgroundColor = "#ffffff";
      const existing = document.getElementById("mock-fixture-content");
      if (existing) existing.remove();

      const mainEl = document.querySelector("main");
      if (mainEl) mainEl.style.display = "none";

      const wrapper = document.createElement("div");
      wrapper.id = "mock-fixture-content";
      wrapper.innerHTML = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px 32px; max-width: 960px; margin: 0 auto; color: #202122; background: #fff;">
          <header style="border-bottom: 1px solid #a2a9b1; margin-bottom: 16px; padding-bottom: 8px;">
            <h1 style="font-family: 'Linux Libertine', Georgia, serif; font-size: 28px; margin: 0 0 8px 0; font-weight: normal; color: #000;">Artificial intelligence</h1>
            <div style="font-size: 13px; color: #54595d;">From Wikipedia, the free encyclopedia</div>
          </header>
          <div style="float: right; width: 280px; margin: 0 0 16px 24px; border: 1px solid #a2a9b1; background: #f8f9fa; padding: 12px; font-size: 12px; line-height: 1.4;">
            <div style="font-weight: bold; text-align: center; margin-bottom: 8px; font-size: 14px;">Artificial Intelligence</div>
            <div style="text-align: center; color: #54595d; margin-bottom: 8px;">Part of a series on Computer Science</div>
            <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
              <tr><td style="font-weight: bold; padding: 3px 0; color: #202122;">Subfields:</td><td style="padding: 3px 0;">Machine learning, NLP</td></tr>
              <tr><td style="font-weight: bold; padding: 3px 0; color: #202122;">First used:</td><td style="padding: 3px 0;">1956 Dartmouth workshop</td></tr>
              <tr><td style="font-weight: bold; padding: 3px 0; color: #202122;">Approaches:</td><td style="padding: 3px 0;">Deep learning, symbolic</td></tr>
            </table>
          </div>
          <p style="line-height: 1.6; font-size: 14px; margin-bottom: 14px; color: #202122;">
            <b>Artificial intelligence</b> (<b>AI</b>) is the intelligence of machines or software, as opposed to the intelligence of living beings, primarily of humans. It is a field of study in computer science which develops and studies intelligent machines.
          </p>
          <p style="line-height: 1.6; font-size: 14px; margin-bottom: 14px; color: #202122;">
            AI technology is widely used throughout industry, government, and science. Some high-profile applications include advanced web search engines, recommendation systems, understanding human speech, and autonomous vehicles.
          </p>
          <p style="line-height: 1.6; font-size: 14px; margin-bottom: 14px; color: #202122;">
            Alan Turing was the first person to conduct substantial research in machine intelligence. He proposed the Turing test as a measure of machine intelligence in 1950.
          </p>
        </div>
      `;
      document.body.prepend(wrapper);
    });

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
    await wikiPage.close();

    // 6. Hacker News Scenario (Light)
    console.log(`[${tag}] 6. Capturing Hacker News Scenario`);
    const hnPage = await extContext.newPage();
    await hnPage.goto(`${primaryUrl}/coordinate`);
    await hnPage.waitForTimeout(600);

    await hnPage.evaluate(() => {
      document.title = "Hacker News";
      document.body.style.backgroundColor = "#f6f6ef";
      const existing = document.getElementById("mock-fixture-content");
      if (existing) existing.remove();

      const btn = document.getElementById("coordinate-target");
      if (btn) btn.style.display = "none";

      const wrapper = document.createElement("div");
      wrapper.id = "mock-fixture-content";
      wrapper.innerHTML = `
        <div style="font-family: Verdana, Geneva, sans-serif; background-color: #f6f6ef; min-height: 100vh; padding: 10px 16px; color: #222;">
          <table style="background-color: #ff6600; width: 100%; padding: 4px;" border="0">
            <tr>
              <td style="width: 20px; padding-right: 6px;"><b style="border: 1px solid white; color: white; padding: 1px 5px; font-size: 13px;">Y</b></td>
              <td style="line-height: 14pt;"><b style="font-size: 14px; color: #222;">Hacker News</b> <span style="font-size: 12px; color: #222; margin-left: 8px;">new | past | comments | ask | show | jobs | submit</span></td>
            </tr>
          </table>
          <div style="padding: 12px 4px; font-size: 13px; line-height: 1.6;">
            <ol style="margin-left: 24px; padding: 0;">
              <li style="margin-bottom: 10px;">
                <a href="#" style="color: #000; text-decoration: none; font-weight: 500;">Refactoring Chrome Extension Design System Tokens</a> <span style="color: #828282; font-size: 10px;">(github.com)</span><br>
                <span style="color: #828282; font-size: 10px;">142 points by user1 3 hours ago | 48 comments</span>
              </li>
              <li style="margin-bottom: 10px;">
                <a href="#" style="color: #000; text-decoration: none; font-weight: 500;">Show HN: Web Assist In-Page AI Agent</a> <span style="color: #828282; font-size: 10px;">(web-assist.dev)</span><br>
                <span style="color: #828282; font-size: 10px;">89 points by dev 5 hours ago | 23 comments</span>
              </li>
              <li style="margin-bottom: 10px;">
                <a href="#" style="color: #000; text-decoration: none; font-weight: 500;">WCAG AA Contrast Ratios in Modern CSS Systems</a> <span style="color: #828282; font-size: 10px;">(w3.org)</span><br>
                <span style="color: #828282; font-size: 10px;">210 points by a11y 8 hours ago | 64 comments</span>
              </li>
              <li style="margin-bottom: 10px;">
                <a href="#" style="color: #000; text-decoration: none; font-weight: 500;">Deterministic Layout Testing in Playwright</a> <span style="color: #828282; font-size: 10px;">(playwright.dev)</span><br>
                <span style="color: #828282; font-size: 10px;">75 points by qa-lead 9 hours ago | 19 comments</span>
              </li>
            </ol>
          </div>
        </div>
      `;
      document.body.prepend(wrapper);
    });

    const hnFab = hnPage.locator(".wa-fab-anchor");
    await hnFab.waitFor({ state: "visible", timeout: 10000 });
    await hnFab.click();

    const hnPanel = hnPage.locator(".wa-page-panel");
    await hnPanel.waitFor({ state: "visible", timeout: 10000 });
    await hnPage.waitForTimeout(500);

    // Hacker News Light
    await hnPage.screenshot({ path: path.join(outputDir, "06_hn_panel_light.png") });

    await hnPage.close();
  } finally {
    await extContext.close();
    await fs.rm(extProfile, { recursive: true, force: true }).catch(() => {});
  }
}

async function verifyChecksums(dir: string) {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".png")).sort();

  const md5Map = new Map<string, string>();
  const duplicates: string[] = [];

  console.log(`\n=== MD5 Checksums for ${dir} ===`);
  for (const f of files) {
    const full = path.join(dir, f);
    const buf = await fs.readFile(full);
    const hash = crypto.createHash("md5").update(buf).digest("hex");
    console.log(`  ${hash}  ${f}`);
    if (md5Map.has(hash)) {
      duplicates.push(`${f} duplicates ${md5Map.get(hash)} (${hash})`);
    } else {
      md5Map.set(hash, f);
    }
  }

  if (duplicates.length > 0) {
    console.error("\n❌ Found duplicate screenshot hashes:");
    for (const d of duplicates) {
      console.error(`  - ${d}`);
    }
    throw new Error("Duplicate screenshot checksums detected!");
  } else {
    console.log(`\n✅ All ${files.length} screenshots have unique MD5 checksums.`);
  }
}

async function main() {
  const outputDir = path.resolve("../../docs/reviews/wp8-visuals");
  const baseOutputDir = path.join(outputDir, "base");

  console.log("=== 1. Starting ProviderFixtureServer ===");
  const server = new ProviderFixtureServer();
  await server.start();
  const primaryUrl = server.primaryUrl;
  console.log(`Server started at ${primaryUrl}`);

  try {
    const baseExtPath = "/tmp/ext-base";
    let hasBase = false;
    try {
      await fs.access(baseExtPath);
      hasBase = true;
    } catch {
      hasBase = false;
    }

    if (hasBase) {
      console.log("=== Found BASE extension at /tmp/ext-base, generating BASE screenshots ===");
      await runExtensionSuite({
        extensionPath: baseExtPath,
        outputDir: baseOutputDir,
        primaryUrl,
        tag: "BASE",
      });
      await verifyChecksums(baseOutputDir);
    }

    console.log("=== Generating HEAD screenshots ===");
    const headExtPath = path.resolve(".output/chrome-mv3");
    await runExtensionSuite({
      extensionPath: headExtPath,
      outputDir,
      primaryUrl,
      tag: "HEAD",
    });
    await verifyChecksums(outputDir);

    console.log("\nVisual verification finished successfully.");
  } finally {
    await server.stop();
  }
}

main().catch((err) => {
  console.error("Visual verification failed:", err);
  process.exit(1);
});
