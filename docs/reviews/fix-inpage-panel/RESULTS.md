# In-page panel style repair

## Root causes

- The content-script Shadow Root loaded `tokens.css` alone. Side Panel and Options used `surfaces.css`; the Page Agent did not receive those shared component rules.
- Empty-state and quick-start layout rules were scoped to `.wa-extension-shell.is-chat`. The page surface uses `.wa-page-panel > .wa-chat-shell`, so the card buttons fell back to native button display, border and padding. R11 also referenced spacing and size aliases that only existed in `sidepanel-polish.css`.
- Page mode rendered every secondary action inline. `WebAssistIcon` uses SVG without intrinsic dimensions; those actions only received explicit 16px SVG rules inside the action popover, leaving them as near-empty 300×150 SVG boxes in the header.
- Removing the document stylesheet import also removed the `html`, `body`, and `#root` reset from Side Panel and Options documents, leaving browser body margin and page overflow. Options additionally set a fixed light body color inline, which overrode the dark surface token.
- Header tooltip text was rendered both by the `aria-label` pseudo tooltip and the native `title` tooltip. The side-panel run indicator represented run state only and showed “就绪” even when no provider was configured.

## Changes

- Added `src/styles/shared.css` as the shared style entry: it imports `surfaces.css` (and its `tokens.css` import) plus `r11-chat.css`. Side Panel, Options and PageAgentApp now all load it into their Shadow Roots. A source test checks these imports.
- Side Panel and Options also load that same entry at document scope, restoring the document reset while keeping a single stylesheet source. Removed Options' inline body styling so the document background follows the shared light/dark tokens. Playwright checks body margin, document scroll height, root box sizing, computed `--wa-accent`, and actual component rules in each Shadow Root.
- Promoted the R11 size aliases needed by all surfaces into `tokens.css`. Moved the complete empty-state and quick-start card styling to shared `.wa-chat-shell` rules and removed the duplicate `.wa-extension-shell.is-chat` rules from `surfaces.css`.
- Routed page secondary actions through the same nested overflow menu as Side Panel. Removed the unused inline ActionMenu path and its CSS. Shared Header controls use 32px targets and 16px SVGs; unavailable exports, file workspace and compaction actions are disabled. Restored the instant `aria-label` tooltip and removed native `title` bubbles from Header triggers to prevent duplicate tooltips.
- Removed the Side Panel transfer item's duplicate native `title` while retaining its visible menu label; updated selection-toolbar placement comments and test descriptions to match the 12px clearance.
- Removed duplicate R11 aliases from `sidepanel-polish.css`, the unused `--wa-font-greeting` token, duplicate quick-start title rules, and obsolete inline-menu CSS assertions.
- The side-panel status now says “未连接模型” with a warning-colored status dot until a model is configured.
- Increased selection-toolbar clearance from 8px to 12px and updated the placement assertion to reflect that intended spacing.

## Browser screenshots

Captured from the built MV3 extension in the Playwright Chromium fixture:

- `page-empty-320.png`, `page-empty-400.png`, `page-header-320.png`, `page-header-hover-320.png`
- `page-settings.png`, `page-maximized.png`, `page-mini-hud.png`
- `sidepanel-empty-400.png`, `sidepanel-settings.png`, `sidepanel-empty-configured-400.png`, `sidepanel-dark-400.png`, `options-dark.png`
- Related selection-toolbar E2E captures are emitted to Playwright `test-results/`.

## Verification

- `pnpm install --frozen-lockfile`: passed.
- `pnpm typecheck`: passed.
- Full `pnpm build`: passed; final `@web-assist/extension build` and `wxt build -m development` also passed.
- `pnpm test:scripts`: 68/68 passed.
- Focused PageAgentApp/ChatShell/side-panel-layout Vitest: 282/282 passed.
- Full Extension Vitest: 3851/3851 passed with two workers. Agent Core Vitest: 313/313 passed.
- Playwright in-page/side-panel style tests: 2/2 passed against production and development; selection-toolbar tests: 2/2 passed against development. Screenshots cover 320px, 400px, maximized layout, Mini HUD, page/side-panel settings, and dark Side Panel/Options documents.
- Final follow-up Playwright `page-shell.spec.ts` and `selection-toolbar.spec.ts`: 14/14 passed against the development build.
- DOM checks confirm document body margin is 0, document scrollHeight equals clientHeight, root box sizing is border-box, all three Shadow Roots resolve `--wa-accent`, and their styles contain shared component rules. Dark document backgrounds are checked in the dark range.
- `check-style-tokens.mjs`: passed. `check-button-accessible-names.mjs`: passed (365 buttons). Biome exited 0 on changed files; it reports existing warnings in shared CSS and one existing ChatShell warning.
- `git diff --check`: passed.
