---
name: ux-bigbang
description: Two-phase full-matrix UI/UX, animation, motion jank, layout-shift (CLS), dual-theme contrast, narrow-screen layout, multi-viewport, and aesthetic auditor ('ux-bigbang') for DuoFlow (Chrome MV3 Side Panel, Options, and In-Page Overlay) with zero external LLM configuration. Use when asked to audit UI/UX quality, check layout/responsive design, inspect Light/Dark theme contrast, diagnose animation jank or CLS, or perform visual/aesthetic reviews (e.g., 视觉验收、排版检查、深浅主题对比度、窄屏/侧栏适配、动画卡顿、界面美观度检查). Combines (1) a fixed 6-scenario UX metrology engine with (2) Coding Agent autonomous freestyle visual probe scripts stored alongside their outputs in disposable gitignored folders, plus parallel multi-image aesthetic review. Do NOT use for pure functional E2E flows, background RPC state bugs, HTTP 5xx, or persistence verification—use `func-bigbang` instead.
---

# DuoFlow UX Big Bang (Fixed Metrology Matrix + Agent Autonomous Visual Exploration)

Companion coding-agent skill to `func-bigbang` (for Antigravity, Claude Code, Codex, etc.) that combines **automated browser motion/contrast/geometry metrology** with **agent-invented freestyle visual & interaction probes** across DuoFlow's Chrome MV3 Side Panel, Options page, and in-page overlay — with **zero external LLM API configuration**.

> **Note:** Looking for **functional E2E flows, background RPC persistence, slash-command behavior, HTTP 5xx, or excluded-site suppression**? Use the companion skill `func-bigbang` (`pnpm run verify:func`)! `ux-bigbang` focuses on visual, responsive, motion, contrast, and aesthetic quality.

---

## Two-Phase Architecture

### Phase 1 — Fixed Baseline UX Metrology Engine (`scripts/ux-bigbang.mjs`)
- Runs all **6 starting scenarios** (`sidepanel-fresh`, `sidepanel-chat-flow`, `sidepanel-narrow`, `options-full-matrix`, `options-narrow`, `inpage-overlay`) across desktop (`1280×900`, `1440×960`), narrow Options (`860×900`, `600×900`), standard/short Side Panel (`420×780`, `420×600`), and narrow Side Panel (`320×720`) viewports with Light/Dark theme flips, `prefers-reduced-motion`, and `--filmstrip` capture, writing `.verify-proofs/bigbang/ux-matrix-*/matrix-report.json` (which lists `visualReviewScreenshots` and per-scenario findings).
- Enforces automated metrology oracles (piercing Shadow DOM where applicable): CLS (`PerformanceObserver`), rAF jank, blank collapse, horizontal overflow, `vertical_text_crush`, ghost pointer overlays, offscreen popovers/menus, and WCAG contrast (`4.5:1` normal / `3.0:1` large).

### Phase 2 — Coding Agent Autonomous Visual & Interaction Probes (`.verify-proofs/bigbang/agent-probes/`)
Automated geometry checks cannot judge visual harmony, newly added modals, or creative responsive stress combinations. After (or alongside) Phase 1, **YOU (the coding agent)** MUST run autonomous freestyle visual exploration:
1. **Check the probe API first**: Read `scripts/lib/bigbang-probe.mjs` before writing scripts to confirm the exact exported helpers (`openOptions`, `openSidepanel`, `openFixture`, `setTheme`, `setLocale`, `setViewport`, `inspectLayout`, `inspectContrast`, `measureMotion`), supported `scenario` names, `viewport` presets (`desktop-1440`, `desktop-1280`, `narrow-860`, `narrow-600`, `sidepanel-420`, `sidepanel-short`, `sidepanel-320`), and `--real` options.
2. **Choose visual targets dynamically**: Inspect recent `git log -n 10 --oneline` for newly changed UI components, CSS files (`r11-chat.css`, `options-page.css`, `settings-reference-content.css`, `surfaces.css`, `tokens.css`), modals, or settings panels, plus any suspicious areas from Phase 1.
3. **Generate and run disposable probe scripts**: Create a single, flat timestamped folder `.verify-proofs/bigbang/agent-probes/ux-<timestamp>/` (already gitignored—**do not create nested subfolders**, so the 4-level relative import stays valid). Write **2–4 targeted temporary `.mjs` scripts** using `withProbeSession`, and run them sequentially via `node <probe-script>.mjs` to avoid Chromium profile/port contention.
   - Example freestyle UX probes: expand every `<details>` and tab across all 5 Options categories in both Light & Dark themes; test `zh-CN` long labels vs `en` labels at `860px` & `320px`; inspect Side Panel composer docking at `420×760` vs compact starters at `420×600`; inspect selection toolbar & reading card contrast over bright/dark host pages.
4. **Co-locate scripts + outputs in one disposable folder**: Keep temporary `.mjs` scripts, captured screenshots (`*.png`), and JSON results (`*-result.json`) **together in `.verify-proofs/bigbang/agent-probes/ux-<timestamp>/`**. Future runs ignore old probe folders completely; `scripts/` and git history remain clean.
5. **Promote real defects**: If fixing is in scope, fix CSS/layout/contrast root causes discovered by your probes, align with `docs/design/README.md` & `docs/design/ui-scale.md`, and add permanent assertions or regression tests when warranted (never commit the disposable probe folder).

#### Minimal Disposable UX Probe Template
```js
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withProbeSession } from "../../../../scripts/lib/bigbang-probe.mjs";

const outDir = path.dirname(fileURLToPath(import.meta.url));
await withProbeSession(
  {
    name: "ux-probe-01-options-dual-theme",
    outDir,
    scenario: "options-full-matrix",
    viewport: "narrow-860",
  },
  async ({ page, shot, setTheme, setLocale, inspectLayout, inspectContrast, findings }) => {
    await setLocale("zh-CN");
    await page.locator(".wa-opt-nav-item").nth(3).click();
    await page.waitForTimeout(250);
    await shot("general-light-zh-860");
    await setTheme("dark");
    await shot("general-dark-zh-860");
    const layout = await inspectLayout();
    const contrast = await inspectContrast();
    if (layout.overflowX > 4 || layout.crushedHeadings.length) {
      findings.push({ kind: "layout", detail: layout });
    }
    if (contrast.issueCount > 0) {
      findings.push({ kind: "contrast", detail: contrast.issues });
    }
  },
);
```

---

## Zero-Config Coding-Agent Design

- **No LLM credentials required by the skill**: Never ask the user to configure API keys or model endpoints to run this skill or evaluate screenshots.
- **Built-in mock mode by default**: Ephemeral Chromium profiles talk to the local OpenAI-compatible mock server offline without external API dependencies.
- **Live LLM `--real` mode**: Only when the user explicitly requests exercising real LLM responses（「实机」「真实场景」「真模型」）, pass `--real` (auto-reuses repo `.env` `DUOFLOW_EVAL_BASE_URL` / `DUOFLOW_EVAL_MODEL` / `DUOFLOW_EVAL_API_KEY` via `scripts/eval-env.mjs`). Never echo credential files.

---

## Coding-Agent Parallel Visual & Aesthetic Review Protocol

- **Mandatory by Default**: Because `ux-bigbang` is a visual & aesthetic auditing skill, **YOU (the coding agent)** MUST perform parallel visual review on every invocation (skip only if the user explicitly asks for automated metrics without visual inspection).
- **Batching & Filmstrip Discipline**: Read curated `visualReviewScreenshots` (from Phase 1's `matrix-report.json`) and your Phase 2 probe screenshots **in parallel in the same turn** (4–6 parallel calls per batch using your file/image-reading tool—e.g., `read_file`, `Read`, or image viewer—never inspect one image per turn sequentially). Do **not** bulk-read all `--filmstrip` frames by default; only sample targeted filmstrip keyframes when Phase 1 reports CLS, rAF jank, or animation alerts.
- Deliver a structured judgment across all 4 dimensions:

1. **正确性（Correctness）**：有无重叠、裁切、竖排单字折行、溢出、错位、白屏、状态失真或不可点击控件。
2. **合理性（Rationality）**：侧栏（`420px` / `320px` / 矮窗 `600px`）与 Options（`1280px` / `860px`）响应、弹窗大小与信息架构是否合理。
3. **优雅度（Elegance）**：对齐精度、留白呼吸感、信息密度、分隔线节奏与动效过渡是否克制顺滑。
4. **美观度（Aesthetics）**：浅色/深色双主题 Token 统一性、WCAG 对比度、图标与控件刻度一致性及整体工程质感。

- **Visual Proof**: Embed representative screenshots inline in your reply when supported by the client; in terminal-only CLIs, list their exact file paths.
- **Human-Eye Override**: Any visual defect caught by your own eyes (even when automated DOM checks report `0 findings`) must be surfaced as a real issue.

---

## Quick Commands

```bash
# Phase 1 default: ephemeral mock server + FULL MATRIX across all 6 DuoFlow scenarios
pnpm run verify:ux -- --filmstrip --steps 24

# Phase 1 exercising real LLM credentials from .env
pnpm run verify:ux -- --real --filmstrip --steps 24

# Quick single-scenario baseline walk (opt out of full matrix)
pnpm run verify:ux -- --single --steps 24

# Pin a specific scenario (automatically single-scenario)
node scripts/ux-bigbang.mjs --scenario options-full-matrix --steps 20

# Explicit narrow sidepanel run
pnpm run verify:ux -- --viewport sidepanel-320 --scenario sidepanel-narrow

# Replay a recorded Phase-1 trace
pnpm run verify:ux -- --replay .verify-proofs/bigbang/ux-matrix-123/options-full-matrix/report.json
```

---

## Agent Workflow When Invoked

1. **Ensure Fresh Build**: Confirm `apps/extension/.output/chrome-mv3/manifest.json` exists and is up to date relative to recent CSS/UI changes in `apps/extension/src` or `packages/i18n` (`pnpm --filter @duoflow/extension build` if missing or stale).
2. **Phase 1**: Run `scripts/ux-bigbang.mjs` (default full 6-scenario matrix; `--filmstrip` recommended; add `--real` only when live LLM chat is requested).
3. **Phase 2**: Read `scripts/lib/bigbang-probe.mjs`, inspect recent UI commits + Phase-1 clues, create a flat `.verify-proofs/bigbang/agent-probes/ux-<timestamp>/` folder, write **2–4 disposable freestyle UX probe scripts** (covering new UI surfaces, `zh-CN` vs `en`, Dark vs Light, narrow/short sidepanel edge cases), and run them sequentially via `node <probe-script>.mjs` (keeping scripts, screenshots, and JSON results together).
4. **Parallel Visual Audit**: Read curated `visualReviewScreenshots` from Phase 1's `matrix-report.json` and Phase-2 probe screenshots **in parallel (4–6 images per turn)** using your file/image-reading tool (sampling `--filmstrip` frames only on jank/CLS/animation alerts), apply the 4-dimension Visual & Aesthetic Review Protocol, and embed representative screenshots inline when supported (or provide exact paths in CLI environments).
5. **Report & Fix**: Summarize all automated and visually spotted defects with repro commands (`--replay` or probe script path) and visual proof. **Only when fixing is within the user's request (or confirmed by the user)**, fix the root cause, add permanent assertions/tests when warranted, rebuild (`pnpm --filter @duoflow/extension build`), and re-verify `0 findings`.
