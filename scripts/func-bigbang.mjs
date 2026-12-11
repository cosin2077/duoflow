#!/usr/bin/env node
/**
 * DuoFlow Func Big Bang — Phase 1 Fixed Baseline Functional Matrix Engine.
 *
 * Runs up to 6 DuoFlow-native starting scenarios across isolated ephemeral Chromium
 * profiles + built-in mock OpenAI-compatible LLM & fixture web server, enforcing
 * functional oracles (0 console/page errors, 0 HTTP 5xx, 0 blank collapse, 0 horizontal
 * overflow, 0 zombie blank assistant replies, settings persistence, search reachability,
 * and excluded-site injection suppression).
 *
 * Outputs:
 *   .verify-proofs/bigbang/func-matrix-<timestamp>/matrix-report.json
 *   .verify-proofs/bigbang/func-matrix-<timestamp>/<scenario>/report.json
 *   .verify-proofs/bigbang/coverage-ledger.json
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
  console.log(`Usage: node scripts/func-bigbang.mjs [options]

Options:
  --single                Run only the first scenario instead of the full 6-scenario matrix
  --scenario <name>       Pin one scenario (${SCENARIO_NAMES.join(", ")})
  --viewport <preset>     Override viewport preset
  --steps <N>             Maximum interaction steps per scenario (default: 40)
  --pace-ms <ms>          Delay between steps in ms (default: 220)
  --real                  Use live LLM credentials from .env instead of built-in mock provider
  --replay <report.json>  Replay a previously recorded scenario report
  --out-dir <dir>         Custom output directory under .verify-proofs/bigbang/
  -h, --help              Show this help
`);
}

function updateCoverageLedger(scenarioReports) {
  const ledgerPath = resolve(REPO_ROOT, ".verify-proofs/bigbang/coverage-ledger.json");
  mkdirSync(resolve(REPO_ROOT, ".verify-proofs/bigbang"), { recursive: true });
  let ledger = { updatedAt: null, runs: 0, scenarios: {}, actions: {} };
  if (existsSync(ledgerPath)) {
    try {
      ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
    } catch {
      // start fresh if corrupted
    }
  }
  ledger.updatedAt = new Date().toISOString();
  ledger.runs = (ledger.runs ?? 0) + 1;
  ledger.scenarios = ledger.scenarios ?? {};
  ledger.actions = ledger.actions ?? {};

  for (const rep of scenarioReports) {
    const prev = ledger.scenarios[rep.scenario] ?? { runs: 0, lastFindings: 0, lastRunAt: null };
    ledger.scenarios[rep.scenario] = {
      runs: prev.runs + 1,
      lastFindings: rep.findingCount,
      lastRunAt: rep.timestamp,
    };
    for (const step of rep.actionLog ?? []) {
      const key = `${rep.scenario}:${step.action}`;
      ledger.actions[key] = (ledger.actions[key] ?? 0) + 1;
    }
  }

  writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
  return ledgerPath;
}

async function runFuncScenario({ scenario, viewport, outDir, real, paceMs }) {
  const scenarioDir = resolve(outDir, scenario);
  mkdirSync(scenarioDir, { recursive: true });
  const visualReviewScreenshots = [];
  const actionLog = [];

  const recordStep = (action, meta = {}) => {
    actionLog.push({ action, ...meta, at: Date.now() });
  };

  const result = await withProbeSession(
    {
      name: `func-${scenario}`,
      outDir: scenarioDir,
      scenario,
      viewport,
      real,
      paceMs,
    },
    async (ctx) => {
      const { rpc, setLocale, setTheme, setViewport, shot, inspectLayout, findings } = ctx;

      await setLocale("zh-CN");
      await setTheme("light");

      const checkBasicHealth = async (label) => {
        const layout = await inspectLayout(ctx.page);
        if (layout.blankCollapse) {
          findings.push({ kind: "blank_collapse", label, detail: layout });
        }
        if (layout.overflowX > 4) {
          findings.push({ kind: "overflow_x", label, detail: { overflowX: layout.overflowX } });
        }
        return layout;
      };

      if (scenario === "sidepanel-fresh") {
        recordStep("verify-initial-render");
        await checkBasicHealth("fresh-idle");
        const composer = ctx.page.locator(".wa-composer-input-wrap textarea").first();
        if (!(await composer.count())) {
          findings.push({
            kind: "missing_composer",
            detail: "Composer textarea missing on sidepanel-fresh",
          });
        } else {
          // Verify docked page-context + composer card at normal height (780px)
          const pageCtx = ctx.page.locator(".wa-r9-page-context").first();
          const card = ctx.page.locator(".wa-composer-card").first();
          if ((await pageCtx.count()) && (await card.count())) {
            const ctxBox = await pageCtx.boundingBox();
            const cardBox = await card.boundingBox();
            if (ctxBox && cardBox && cardBox.y - (ctxBox.y + ctxBox.height) > 2) {
              findings.push({
                kind: "composer_dock_split",
                detail: { gapPx: Math.round(cardBox.y - (ctxBox.y + ctxBox.height)) },
              });
            }
          }
          recordStep("verify-slash-autocomplete");
          await composer.fill("/");
          await ctx.page.waitForTimeout(250);
          visualReviewScreenshots.push(await shot("fresh-slash-menu"));
          await composer.fill("");
        }
      } else if (scenario === "sidepanel-chat-flow") {
        const composer = ctx.page.locator(".wa-composer-input-wrap textarea").first();
        if (!(await composer.count())) {
          findings.push({ kind: "missing_composer", detail: "Composer textarea missing" });
        } else {
          recordStep("send-slash-help");
          await composer.fill("/help");
          await composer.press("Enter");
          await ctx.page.waitForTimeout(450);

          recordStep("send-chat-prompt");
          await composer.fill("请回复确认页面上下文已连接。");
          await composer.press("Enter");
          await ctx.page.waitForTimeout(real ? 6000 : 1800);

          // Check for zombie blank assistant bubbles (pierces Shadow DOM via Playwright locator)
          const assistantTexts = await ctx.page
            .locator(".wa-message-assistant, .wa-msg.is-assistant, [data-role='assistant']")
            .evaluateAll((els) => els.map((el) => (el.textContent ?? "").trim()));
          const assistantState = {
            total: assistantTexts.length,
            emptyCount: assistantTexts.filter((t) => t.length === 0).length,
          };
          if (assistantState.total === 0) {
            findings.push({ kind: "missing_assistant_reply", detail: assistantState });
          } else if (assistantState.emptyCount > 0) {
            findings.push({ kind: "zombie_blank_assistant", detail: assistantState });
          }
          await checkBasicHealth("chat-after-reply");
          visualReviewScreenshots.push(await shot("chat-flow-reply"));

          // Create a new conversation via /new
          recordStep("slash-new-conversation");
          await composer.fill("/new");
          await composer.press("Enter");
          await ctx.page.waitForTimeout(350);
          await checkBasicHealth("after-new-conv");
        }
      } else if (scenario === "sidepanel-narrow") {
        await setViewport("sidepanel-320");
        recordStep("narrow-render");
        await checkBasicHealth("narrow-320");
        const moreBtn = ctx.page.getByRole("button", { name: /更多对话操作|More/u }).first();
        if (await moreBtn.count()) {
          recordStep("open-quick-settings");
          await moreBtn.click();
          await ctx.page.waitForTimeout(200);
          const settingsItem = ctx.page
            .getByRole("menuitem", { name: /^设置$|^Settings$/u })
            .first();
          if (await settingsItem.count()) {
            await settingsItem.click();
            await ctx.page.waitForTimeout(300);
            await checkBasicHealth("narrow-quick-settings");
            visualReviewScreenshots.push(await shot("narrow-quick-settings"));
          } else {
            findings.push({
              kind: "missing_settings_menuitem",
              detail: "Settings menu item not found",
            });
          }
        }
      } else if (scenario === "options-full-matrix") {
        recordStep("search-excluded-sites");
        const searchInput = ctx.page.locator(".wa-opt-search-input").first();
        await searchInput.fill("排除站点");
        await ctx.page.waitForTimeout(250);
        const searchResults = ctx.page.locator(".wa-opt-search-results");
        const resultText = (await searchResults.innerText().catch(() => "")).trim();
        if (!resultText.includes("敏感网站排除名单")) {
          findings.push({ kind: "search_reachability", detail: { query: "排除站点", resultText } });
        } else {
          await searchResults.locator("button").first().click();
          await ctx.page.waitForTimeout(300);
        }
        visualReviewScreenshots.push(await shot("options-excluded-sites"));

        // Add an excluded domain and verify persistence across reload
        recordStep("add-excluded-site-and-persist");
        const excludedInput = ctx.page.locator("#wa-excluded-site-input");
        if (await excludedInput.count()) {
          await excludedInput.fill("bigbang-test.example.com");
          await excludedInput.press("Enter");
          await ctx.page.waitForTimeout(450);
          const persisted = await rpc("settings.get", {});
          const patterns = persisted?.agent?.excludedSitePatterns ?? [];
          if (!patterns.includes("bigbang-test.example.com")) {
            findings.push({
              kind: "settings_persistence",
              detail: { expected: "bigbang-test.example.com", patterns },
            });
          }
        } else {
          findings.push({
            kind: "missing_excluded_sites_input",
            detail: "#wa-excluded-site-input not found",
          });
        }

        // Switch categories & verify en locale parity
        recordStep("locale-parity-en");
        await setLocale("en");
        await ctx.page.waitForTimeout(300);
        await checkBasicHealth("options-en");
        visualReviewScreenshots.push(await shot("options-en"));
      } else if (scenario === "options-narrow") {
        await setViewport("narrow-860");
        recordStep("narrow-options-nav");
        const navButtons = ctx.page.locator(".wa-opt-nav-item");
        const navCount = await navButtons.count();
        for (let i = 0; i < navCount; i += 1) {
          await navButtons.nth(i).click();
          await ctx.page.waitForTimeout(200);
          await checkBasicHealth(`narrow-cat-${i}`);
        }
        visualReviewScreenshots.push(await shot("options-narrow-860"));
      } else if (scenario === "inpage-overlay") {
        recordStep("verify-content-script-and-fab");
        await ctx.page.waitForTimeout(450);
        await checkBasicHealth("inpage-article");
        visualReviewScreenshots.push(await shot("inpage-article-injected"));

        // Add 127.0.0.1 to excludedSitePatterns and verify FAB suppression on reload
        recordStep("verify-excluded-site-suppression");
        const snap = await rpc("settings.get", {});
        await rpc("settings.agent.save", {
          settings: {
            ...snap.agent,
            excludedSitePatterns: [...(snap.agent.excludedSitePatterns ?? []), "127.0.0.1"],
          },
        });
        await ctx.openFixture("/excluded");
        await ctx.page.waitForTimeout(500);
        const fabCountAfterExclude = await ctx.page.evaluate(() => {
          const checkRoot = (root) => {
            let count = root.querySelectorAll(".wa-fab-anchor, .wa-fab").length;
            for (const el of root.querySelectorAll("*")) {
              if (el.shadowRoot) count += checkRoot(el.shadowRoot);
            }
            return count;
          };
          return checkRoot(document);
        });
        if (fabCountAfterExclude > 0) {
          findings.push({
            kind: "excluded_site_suppression",
            detail: { host: "127.0.0.1", fabCountAfterExclude },
          });
        }
        visualReviewScreenshots.push(await shot("inpage-excluded-suppressed"));
      }
    },
  );

  const scenarioReport = {
    mode: "func-bigbang",
    scenario,
    viewport,
    real,
    findingCount: result.findingCount,
    findings: result.findings,
    visualReviewScreenshots,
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
    : resolve(REPO_ROOT, ".verify-proofs/bigbang", `func-matrix-${stamp}`);
  mkdirSync(outDir, { recursive: true });

  const scenarioReports = [];
  for (const scenario of scenariosToRun) {
    const viewport = replayViewport ?? SCENARIO_DEFAULT_VIEWPORT[scenario] ?? "desktop-1280";
    const rep = await runFuncScenario({
      scenario,
      viewport,
      outDir,
      real: options.real,
      paceMs: options.paceMs,
    });
    scenarioReports.push(rep);
  }

  const coverageLedgerPath = updateCoverageLedger(scenarioReports);
  const visualReviewScreenshots = scenarioReports.flatMap((r) => r.visualReviewScreenshots);
  const totalFindings = scenarioReports.reduce((sum, r) => sum + r.findingCount, 0);

  const matrixReport = {
    engine: "duoflow-func-bigbang",
    timestamp: new Date().toISOString(),
    outDir,
    real: options.real,
    coverageLedgerPath,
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
        coverageLedgerPath,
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
  console.error("[func-bigbang] Fatal error:", err);
  process.exit(1);
});
