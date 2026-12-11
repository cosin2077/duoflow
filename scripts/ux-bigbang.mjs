#!/usr/bin/env node
/**
 * DuoFlow UX Big Bang — Phase 1 Fixed Baseline UX Metrology Engine.
 *
 * Runs up to 6 DuoFlow-native starting scenarios across desktop, narrow, and sidepanel
 * viewports with Light/Dark theme flips, reduced-motion checks, optional --filmstrip
 * capture, CLS/rAF jank sampling, and WCAG contrast auditing.
 *
 * Outputs:
 *   .verify-proofs/bigbang/ux-matrix-<timestamp>/matrix-report.json
 *   .verify-proofs/bigbang/ux-matrix-<timestamp>/<scenario>/report.json
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import {
  parseBigBangArgs,
  REPO_ROOT,
  SCENARIO_NAMES,
  withProbeSession,
} from "./lib/bigbang-probe.mjs";

const SCENARIO_DEFAULT_VIEWPORT = {
  "sidepanel-fresh": "sidepanel-420",
  "sidepanel-chat-flow": "sidepanel-420",
  "sidepanel-narrow": "sidepanel-320",
  "options-full-matrix": "desktop-1280",
  "options-narrow": "narrow-860",
  "inpage-overlay": "desktop-1280",
};

function printHelp() {
  console.log(`Usage: node scripts/ux-bigbang.mjs [options]

Options:
  --single                Run only the first scenario instead of the full 6-scenario matrix
  --scenario <name>       Pin one scenario (${SCENARIO_NAMES.join(", ")})
  --viewport <preset>     Override viewport preset (desktop-1440, desktop-1280, narrow-860, narrow-600, sidepanel-420, sidepanel-short, sidepanel-320)
  --filmstrip             Capture intermediate transition keyframes
  --steps <N>             Maximum interaction steps per scenario (default: 24)
  --pace-ms <ms>          Delay between steps in ms (default: 220)
  --real                  Use live LLM credentials from .env instead of built-in mock provider
  --replay <report.json>  Replay a previously recorded scenario report
  --out-dir <dir>         Custom output directory under .verify-proofs/bigbang/
  -h, --help              Show this help
`);
}

async function auditCurrentView({
  label,
  page,
  inspectLayout,
  inspectContrast,
  measureMotion,
  shot,
  findings,
  visualReviewScreenshots,
  includeInReview = true,
  checkContrast = true,
  filmstrip = false,
  actionLog,
}) {
  actionLog.push({ action: "audit", label, at: Date.now() });
  const layout = await inspectLayout(page);
  const motion = await measureMotion(320, page);
  const contrast = checkContrast
    ? await inspectContrast(page, { maxIssues: 8 })
    : { issueCount: 0, issues: [] };

  const shotPath = await shot(label, { page });
  if (includeInReview) visualReviewScreenshots.push(shotPath);
  if (filmstrip) {
    await page.waitForTimeout(120);
    await shot(`${label}-fs1`, { page });
  }

  if (layout.blankCollapse) {
    findings.push({ kind: "blank_collapse", label, detail: layout });
  }
  if (layout.overflowX > 4) {
    findings.push({
      kind: "overflow_x",
      label,
      detail: { overflowX: layout.overflowX, viewport: layout.viewport },
    });
  }
  if (layout.crushedHeadings.length > 0) {
    findings.push({ kind: "vertical_text_crush", label, detail: layout.crushedHeadings });
  }
  if (layout.ghostOverlays.length > 0) {
    findings.push({ kind: "ghost_overlay", label, detail: layout.ghostOverlays });
  }
  if (layout.offscreenPopovers.length > 0) {
    findings.push({ kind: "offscreen_popover", label, detail: layout.offscreenPopovers });
  }
  if (motion.cls > 0.1) {
    findings.push({ kind: "cls_spike", label, detail: motion });
  }
  if (contrast.issueCount > 0) {
    findings.push({ kind: "wcag_contrast", label, detail: contrast.issues });
  }

  return { label, layout, motion, contrastCount: contrast.issueCount, shotPath };
}

async function runUxScenario({ scenario, viewport, outDir, real, filmstrip, paceMs }) {
  const scenarioDir = resolve(outDir, scenario);
  mkdirSync(scenarioDir, { recursive: true });
  const visualReviewScreenshots = [];
  const actionLog = [];
  const snapshots = [];

  const result = await withProbeSession(
    {
      name: `ux-${scenario}`,
      outDir: scenarioDir,
      scenario,
      viewport,
      real,
      paceMs,
    },
    async (ctx) => {
      const {
        setLocale,
        setTheme,
        setViewport,
        inspectLayout,
        inspectContrast,
        measureMotion,
        shot,
        findings,
      } = ctx;

      await setLocale("zh-CN");
      await setTheme("light");

      const runAudit = (label, opts = {}) =>
        auditCurrentView({
          label,
          page: ctx.page,
          inspectLayout,
          inspectContrast,
          measureMotion,
          shot,
          findings,
          visualReviewScreenshots,
          filmstrip,
          actionLog,
          ...opts,
        });

      if (scenario === "sidepanel-fresh") {
        snapshots.push(await runAudit("light-420x780"));
        await setViewport("sidepanel-short");
        snapshots.push(await runAudit("light-420x600-short"));
        await setTheme("dark");
        await setViewport("sidepanel-420");
        snapshots.push(await runAudit("dark-420x780"));
        // Verify reduced-motion emulation does not collapse layout
        await ctx.page.emulateMedia({ reducedMotion: "reduce" });
        await ctx.page.waitForTimeout(120);
        snapshots.push(await runAudit("dark-reduced-motion", { includeInReview: false }));
        await ctx.page.emulateMedia({ reducedMotion: "no-preference" });
      } else if (scenario === "sidepanel-chat-flow") {
        const composer = ctx.page.locator(".wa-composer-input-wrap textarea").first();
        if (await composer.count()) {
          await composer.fill("/help");
          await composer.press("Enter");
          await ctx.page.waitForTimeout(450);
          snapshots.push(await runAudit("slash-help-light"));
          await composer.fill("请简要总结当前测试文章的核心内容。");
          await composer.press("Enter");
          await ctx.page.waitForTimeout(1600);
          snapshots.push(await runAudit("chat-reply-light"));
          await setTheme("dark");
          snapshots.push(await runAudit("chat-reply-dark"));
        } else {
          findings.push({
            kind: "missing_composer",
            detail: "Sidepanel composer textarea not found",
          });
        }
      } else if (scenario === "sidepanel-narrow") {
        await setViewport("sidepanel-320");
        snapshots.push(await runAudit("narrow-320-light"));
        await setTheme("dark");
        snapshots.push(await runAudit("narrow-320-dark"));
        // Open quick settings drawer if trigger exists
        const moreBtn = ctx.page.getByRole("button", { name: /更多对话操作|More/u }).first();
        if (await moreBtn.count()) {
          await moreBtn.click();
          await ctx.page.waitForTimeout(200);
          const settingsItem = ctx.page
            .getByRole("menuitem", { name: /^设置$|^Settings$/u })
            .first();
          if (await settingsItem.count()) {
            await settingsItem.click();
            await ctx.page.waitForTimeout(300);
            snapshots.push(await runAudit("narrow-320-quick-settings-dark"));
          }
        }
      } else if (scenario === "options-full-matrix") {
        // Enable show advanced options so all sections are audited
        const advCheckbox = ctx.page
          .locator(".wa-opt-advanced-control input[type='checkbox']")
          .first();
        if ((await advCheckbox.count()) && !(await advCheckbox.isChecked())) {
          await advCheckbox.click();
          await ctx.page.waitForTimeout(250);
        }
        const navButtons = ctx.page.locator(".wa-opt-nav-item");
        const navCount = await navButtons.count();
        for (let i = 0; i < navCount; i += 1) {
          const btn = navButtons.nth(i);
          const key = (await btn.getAttribute("data-category")) ?? `cat-${i}`;
          await btn.click();
          await ctx.page.waitForTimeout(260);
          // Expand visible <details> (pierces Shadow DOM via Playwright locator)
          await ctx.page.locator(".wa-opt-content details").evaluateAll((els) => {
            for (const details of els) {
              if (!details.closest("[hidden]")) details.open = true;
            }
          });
          await ctx.page.waitForTimeout(160);
          snapshots.push(
            await runAudit(`opt-${key}-light`, {
              includeInReview: key === "agent" || key === "model" || key === "services",
            }),
          );
        }
        // Test search input single clear button + dropdown
        const searchInput = ctx.page.locator(".wa-opt-search-input").first();
        if (await searchInput.count()) {
          await searchInput.fill("排除站点");
          await ctx.page.waitForTimeout(220);
          snapshots.push(await runAudit("opt-search-light", { includeInReview: true }));
          await searchInput.fill("");
        }
        // Dark theme pass on agent & services
        await setTheme("dark");
        if (navCount >= 1) {
          await navButtons.nth(0).click();
          await ctx.page.waitForTimeout(260);
          snapshots.push(await runAudit("opt-agent-dark"));
        }
        if (navCount >= 4) {
          await navButtons.nth(3).click();
          await ctx.page.waitForTimeout(260);
          snapshots.push(await runAudit("opt-services-dark"));
        }
      } else if (scenario === "options-narrow") {
        await setViewport("narrow-860");
        const navButtons = ctx.page.locator(".wa-opt-nav-item");
        if ((await navButtons.count()) >= 4) {
          await navButtons.nth(3).click();
          await ctx.page.waitForTimeout(260);
        }
        snapshots.push(await runAudit("opt-narrow-860-light"));
        await setViewport("narrow-600");
        snapshots.push(await runAudit("opt-narrow-600-light"));
        await setTheme("dark");
        snapshots.push(await runAudit("opt-narrow-600-dark", { includeInReview: false }));
      } else if (scenario === "inpage-overlay") {
        await ctx.page.waitForTimeout(450);
        // Select text in article to trigger selection toolbar
        await ctx.page.evaluate(() => {
          const p = document.querySelector("article p");
          if (!p?.firstChild) return;
          const range = document.createRange();
          range.setStart(p.firstChild, 0);
          range.setEnd(p.firstChild, Math.min(36, p.textContent?.length ?? 0));
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          const rect = range.getBoundingClientRect();
          p.dispatchEvent(
            new MouseEvent("mouseup", {
              bubbles: true,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
            }),
          );
        });
        await ctx.page.waitForTimeout(350);
        snapshots.push(await runAudit("inpage-selection-light", { checkContrast: false }));
        await setTheme("dark");
        snapshots.push(await runAudit("inpage-selection-dark", { checkContrast: false }));
      }
    },
  );

  const scenarioReport = {
    mode: "ux-bigbang",
    scenario,
    viewport,
    real,
    filmstrip,
    findingCount: result.findingCount,
    findings: result.findings,
    visualReviewScreenshots,
    snapshots,
    actionLog,
    build: result.build,
    timestamp: result.timestamp,
  };
  const reportPath = resolve(scenarioDir, "report.json");
  writeFileSync(reportPath, JSON.stringify(scenarioReport, null, 2));
  return { ...scenarioReport, reportPath };
}

async function main() {
  const options = parseBigBangArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  let scenariosToRun = SCENARIO_NAMES;
  let replayViewport = options.viewport;

  if (options.replay) {
    const replayPath = resolve(process.cwd(), options.replay);
    if (!existsSync(replayPath)) {
      throw new Error(`Replay report not found: ${replayPath}`);
    }
    const recorded = JSON.parse(readFileSync(replayPath, "utf8"));
    scenariosToRun = [recorded.scenario ?? SCENARIO_NAMES[0]];
    replayViewport = replayViewport ?? recorded.viewport;
  } else if (options.scenario) {
    if (!SCENARIO_NAMES.includes(options.scenario)) {
      throw new Error(
        `Unknown scenario "${options.scenario}". Valid: ${SCENARIO_NAMES.join(", ")}`,
      );
    }
    scenariosToRun = [options.scenario];
  } else if (options.single) {
    scenariosToRun = [SCENARIO_NAMES[0]];
  }

  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const outDir = options.outDir
    ? resolve(process.cwd(), options.outDir)
    : resolve(REPO_ROOT, ".verify-proofs/bigbang", `ux-matrix-${stamp}`);
  mkdirSync(outDir, { recursive: true });

  const scenarioReports = [];
  for (const scenario of scenariosToRun) {
    const viewport = replayViewport ?? SCENARIO_DEFAULT_VIEWPORT[scenario] ?? "desktop-1280";
    const rep = await runUxScenario({
      scenario,
      viewport,
      outDir,
      real: options.real,
      filmstrip: options.filmstrip,
      paceMs: options.paceMs,
    });
    scenarioReports.push(rep);
  }

  const visualReviewScreenshots = scenarioReports.flatMap((r) => r.visualReviewScreenshots);
  const totalFindings = scenarioReports.reduce((sum, r) => sum + r.findingCount, 0);

  const matrixReport = {
    engine: "duoflow-ux-bigbang",
    timestamp: new Date().toISOString(),
    outDir,
    real: options.real,
    filmstrip: options.filmstrip,
    scenarioCount: scenarioReports.length,
    totalFindings,
    visualReviewScreenshots,
    scenarios: scenarioReports.map((r) => ({
      scenario: r.scenario,
      viewport: r.viewport,
      findingCount: r.findingCount,
      findings: r.findings,
      reportPath: r.reportPath,
      screenshots: r.visualReviewScreenshots,
    })),
  };

  const matrixReportPath = resolve(outDir, "matrix-report.json");
  writeFileSync(matrixReportPath, JSON.stringify(matrixReport, null, 2));

  console.log(
    JSON.stringify(
      {
        engine: matrixReport.engine,
        matrixReportPath,
        scenarioCount: matrixReport.scenarioCount,
        totalFindings,
        visualReviewScreenshotCount: visualReviewScreenshots.length,
        scenarios: matrixReport.scenarios.map((s) => ({
          scenario: s.scenario,
          viewport: s.viewport,
          findings: s.findingCount,
        })),
      },
      null,
      2,
    ),
  );

  if (totalFindings > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[ux-bigbang] Fatal error:", err);
  process.exit(1);
});
