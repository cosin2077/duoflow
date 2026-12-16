---
name: func-bigbang
description: Two-phase full-matrix functional exploratory testing ('func-bigbang') for DuoFlow (Chrome MV3 Side Panel, Options, Background RPC, and In-Page Overlay) with zero external LLM configuration. Use when asked to run functional E2E/exploratory tests, verify new features or edge cases, replay func-bigbang traces, or visually inspect functional test screenshots (e.g., 功能测试、探索测试、全矩阵验收、看图检查). Combines (1) a fixed 6-scenario coverage-guided matrix engine with (2) Coding Agent autonomous freestyle probe scripts stored alongside their outputs in disposable gitignored folders, plus parallel multi-image visual review. Do NOT use for pure UI/UX, animation jank, CLS, or multi-viewport contrast audits—use `ux-bigbang` instead.
---

# DuoFlow Func Big Bang (Fixed Matrix + Agent Autonomous Functional Exploration)

A two-phase functional exploratory testing skill for Coding Agents (Antigravity, Claude Code, Codex, etc.) that pairs **high-speed baseline verification** with **agent-invented freestyle exploration** across every functional surface of the DuoFlow Chrome MV3 extension.

> **Note:** Looking for dedicated **UI / UX / animation jank / layout-shift (CLS) / dual-theme contrast / narrow-screen squash / multi-viewport** auditing? Use the companion skill `ux-bigbang` (`pnpm run verify:ux`)! `func-bigbang` focuses on functional flows, settings/RPC persistence, and state correctness, with lightweight visual sanity checks.

---

## Two-Phase Architecture

### Phase 1 — Fixed Baseline Matrix Engine (`scripts/func-bigbang.mjs`)
- Runs all **6 starting scenarios** across diverse viewports in isolated ephemeral Chromium profiles + local mock LLM & fixture web server (`sidepanel-fresh`, `sidepanel-chat-flow`, `sidepanel-narrow`, `options-full-matrix`, `options-narrow`, `inpage-overlay`), writes `.verify-proofs/bigbang/func-matrix-*/matrix-report.json`, and updates `.verify-proofs/bigbang/coverage-ledger.json`.
- Continuously enforces functional oracles (0 console/page errors, 0 HTTP 5xx, 0 blank collapse, 0 horizontal overflow, 0 zombie blank assistant bubbles, composer dock integrity, settings search reachability, settings persistence via background RPC, and excluded-site content-script/FAB suppression) with deterministic `--replay`.

### Phase 2 — Coding Agent Autonomous Freestyle Probes (`.verify-proofs/bigbang/agent-probes/`)
Fixed scripts cannot anticipate brand-new features or creative multi-step user traps. After (or alongside) Phase 1, **YOU (the coding agent)** MUST carve out autonomous exploration space:
1. **Check the probe API first**: Read `scripts/lib/bigbang-probe.mjs` before writing scripts to confirm the exact exported helpers (`openOptions`, `openSidepanel`, `openFixture`, `rpc`, `setTheme`, `setLocale`, `setViewport`, `clickText`, `shot`, `inspectLayout`), supported `scenario` names, `viewport` presets, and `--real` options.
2. **Pick high-value targets dynamically**: Check recent `git log -n 10 --oneline`, newly shipped features (e.g., Excluded Sites list, Hook fetch/XHR toggle, Auto-Compaction thresholds, Starter Templates editor, Trajectory Manager, Custom Tools/Skills/Memory tabs, Slash commands), cold spots in `.verify-proofs/bigbang/coverage-ledger.json`, or suspicious clues from Phase 1.
3. **Generate and run disposable probe scripts**: Create a fresh, flat timestamped folder `.verify-proofs/bigbang/agent-probes/func-<timestamp>/` (already gitignored—**do not create nested subfolders**, so the 4-level relative import stays valid). Write **2–4 targeted temporary `.mjs` scripts** using `withProbeSession`, and run them sequentially via `node <probe-script>.mjs` to avoid Chromium profile/port contention.
   - Example freestyle angles: new feature end-to-end flows, Chinese (`zh-CN`) vs English (`en`) state parity, rapid conversation switching + `/new` + `/compact` + `/model` slash commands, Options search-jump-edit-reload persistence loops, destructive confirmation cancel/confirm flows, excluded-site wildcard matching (`*.example.com`).
4. **Co-locate scripts + outputs in one disposable folder**: Keep the temporary `.mjs` scripts, their screenshots (`*.png`), and JSON results (`*-result.json`) **together in that single `.verify-proofs/bigbang/agent-probes/func-<timestamp>/` folder**. Future runs never read, load, or clean up old probe folders, and `scripts/` + git history stay spotless.
5. **Promote only high-signal findings**: If an autonomous probe catches a real defect and fixing is in scope, fix it and promote a permanent Vitest or Playwright regression test (never commit the disposable probe folder).

#### Minimal Disposable Probe Template
```js
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withProbeSession } from "../../../../scripts/lib/bigbang-probe.mjs";

const outDir = path.dirname(fileURLToPath(import.meta.url));
await withProbeSession(
  {
    name: "probe-01-excluded-sites-flow",
    outDir,
    scenario: "options-full-matrix",
    viewport: "desktop-1280",
  },
  async ({ page, rpc, shot, setLocale, inspectLayout, findings }) => {
    await setLocale("zh-CN");
    await page.locator(".wa-opt-search-input").fill("排除站点");
    await page.waitForTimeout(250);
    await page.locator(".wa-opt-search-results button").first().click();
    await page.waitForTimeout(250);
    await page.locator("#wa-excluded-site-input").fill("*.bank.example.com");
    await page.locator("#wa-excluded-site-input").press("Enter");
    await page.waitForTimeout(350);
    await shot("excluded-site-added");
    const snap = await rpc("settings.get", {});
    if (!snap.agent.excludedSitePatterns.includes("*.bank.example.com")) {
      findings.push({ kind: "persistence", detail: snap.agent.excludedSitePatterns });
    }
    const layout = await inspectLayout();
    if (layout.overflowX > 4) findings.push({ kind: "overflow", detail: layout });
  },
);
```

---

## Zero-Config Coding-Agent Design

- **No LLM credentials required by the skill**: Never ask the user to supply API keys or model configs to run this skill or review screenshots.
- **Built-in mock mode by default**: Ephemeral Chromium instances talk to the local OpenAI-compatible mock server (`startFixtureServer`) offline without external API dependencies.
- **Live LLM `--real` mode**: Only when the user explicitly asks to exercise **real LLM provider responses**（「实机」「真实场景」「真模型/实测对话」）, pass `--real` (auto-reuses repo `.env` keys `DUOFLOW_EVAL_BASE_URL` / `DUOFLOW_EVAL_MODEL` / `DUOFLOW_EVAL_API_KEY` via `scripts/eval-env.mjs`). Never echo credential files or secrets.

---

## Coding-Agent Parallel Visual & Aesthetic Review Protocol

- **Default**: Perform a lightweight parallel visual spot-check on key screenshots from Phase 1 (`visualReviewScreenshots` listed in `matrix-report.json`) and Phase 2 probes to catch obvious rendering or layout defects.
- **Expanded Visual Audit**: Whenever the user explicitly mentions **visual inspection, checking screenshots, layout sanity, correctness, elegance, or aesthetics**（如「看图检查」「有没有问题」「显示是否合理、正确、优雅、美观」「视觉验收」）, expand coverage across all curated Phase-1 and Phase-2 screenshots and report explicitly against all four dimensions below.
- **Batching Rule**: Always read screenshots **in parallel within the same turn** (4–6 parallel calls per batch using your file/image-reading tool—e.g., `read_file`, `Read`, or image viewer—never read screenshots sequentially one per turn):

1. **正确性（Correctness）**：元素重叠、文字/按钮裁切、竖排单字折行、溢出、白屏塌缩、错位或渲染缺陷。
2. **合理性（Rationality）**：核心功能区比例、弹窗/侧栏尺寸与位置、信息层级与操作路径是否合理。
3. **优雅度（Elegance）**：排版秩序、对齐精度、间距节奏与视觉呼吸感是否克制清晰。
4. **美观度（Aesthetics）**：配色、深/浅双主题一致性、文字对比度与整体专业质感（深度样式/全视口对比度专项问题建议转交 `ux-bigbang`）。

- **Visual Proof**: Embed representative screenshots inline in your final response when supported by the client; in terminal-only CLIs, list their exact file paths.

---

## Quick Commands

```bash
# Phase 1 default: ephemeral mock server + FULL MATRIX across all 6 DuoFlow scenarios + matrix-report.json
pnpm run verify:func -- --steps 40

# Phase 1 exercising real LLM credentials from .env
pnpm run verify:func -- --real --steps 30 --pace-ms 900

# Quick single-scenario baseline walk (opt out of full matrix)
pnpm run verify:func -- --single --steps 40

# Pin a specific scenario (automatically single-scenario)
node scripts/func-bigbang.mjs --scenario sidepanel-chat-flow --steps 35

# Replay a single recorded Phase-1 trace
pnpm run verify:func -- --replay .verify-proofs/bigbang/func-matrix-123/sidepanel-chat-flow/report.json
```

---

## Agent Workflow When Invoked

1. **Ensure Fresh Build**: Confirm `apps/extension/.output/chrome-mv3/manifest.json` exists and is up to date relative to recent changes in `apps/extension/src` or `packages/i18n` (`pnpm --filter @duoflow/extension build` if missing or stale).
2. **Phase 1**: Run `scripts/func-bigbang.mjs` (default full 6-scenario matrix; add `--real` only when live LLM chat is requested).
3. **Phase 2**: Read `scripts/lib/bigbang-probe.mjs`, inspect recent git commits + `.verify-proofs/bigbang/coverage-ledger.json` cold spots, create a flat `.verify-proofs/bigbang/agent-probes/func-<timestamp>/` folder, write **2–4 disposable freestyle probe scripts**, and run them sequentially via `node <probe-script>.mjs` (keeping scripts, screenshots, and JSON results together).
4. **Parallel Visual Audit**: Read `visualReviewScreenshots` from Phase 1's `matrix-report.json` and Phase-2 probe screenshots **in parallel (4–6 images per turn)** using your file/image-reading tool. Embed representative screenshots inline when supported (or provide exact paths in CLI environments).
5. **Report & Fix**: Summarize all defects with repro commands (`--replay` or probe script path) and visual proof. **Only when fixing is within the user's request (or confirmed by the user)**, fix the root cause, add a permanent regression test, rebuild (`pnpm --filter @duoflow/extension build`), and re-verify `0 findings`.
