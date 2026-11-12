# R2 coverage status

The complete R2 source scope is consolidated in 0.86.4. The research armed-state P2 is fixed and confirmed closed by Standards review; the final focused E2E set and native Chrome Side Panel checks passed on the fixed production build. Previous 0.86.3 results remain scoped to that release in [its validation report](validation/r2-0863-closeout-20261112.md). Current evidence and verification boundaries are in [the 0.86.4 closeout report](validation/r2-0864-closeout-20261112.md).

## R2 source scope in 0.86.4

- Options settings and provider field fixes carried forward from 0.86.2, including the recorded 54 clean screenshots; those screenshots were sampled by contact sheets and were not a full field-by-field acceptance.
- In-page running toolbar behavior, stop/send controls, queued side-panel sends, stable idle geometry, and narrow-card research label layout.
- Page-shell mount lifecycle, host style isolation, independent typography, transformed-body viewport containment, and body replacement handling.
- Regression paths for provider stream timeout/manual retry and history retry, side-panel active-run identity, keyboard entry from outside the panel, disabled send state, real input/focus/send hit testing, and classic scrollbar overlays.
- Side-panel settings redesign: six category navigation groups, persistent search, advanced-field navigation, keyboard recovery, saved-state feedback, and persistence after reopening.
- One-shot deep research action in the overflow menu, shared composer draft state, component-local armed state that resets on conversation change, and applying research mode only to the accepted submitted run.
- CSS formatter cleanup for the remaining shared `r11-chat.css` and `tokens.css` diagnostics.

The 0.86.4 closeout records final build/typecheck provenance, closed research toggle P2, active-toolbar evidence, focused E2E results, native Side Panel checks and whole-suite limits.

## Covered paths

- **Provider stream timeout:** the local provider sends HTTP 200 with partial SSE, then holds the response open. The spec waits for the production 180-second stream-idle deadline, checks the run fails, the server observes the close, the prompt was requested once, and the alert offers a manual retry. The test has a 240-second budget; do not wrap it in a shorter outer timeout.
- **History retry:** `MessageList` passes the last user message to `PageAgentApp`, which restarts with the same prompt immediately. The provider fixture confirms a second request for that prompt, the composer stays empty, and the new run completes.
- **Side-panel running detail:** `waiting_model` is a legal active state. The test resolves the prompt's conversation and unique active run ID, opens the side-panel detail for that run, verifies its selected row and target URL, and confirms the held response remains open.
- **Page shell lifecycle and layout:** the shell stays singular across initial mount, reload, and `document.body` replacement. A separate fixture applies transforms, filter, containment and direct-child rules; the test checks host reset styles, typography, single-line chips, and both horizontal and vertical panel bounds in light/dark at 1280/360px. It also checks the composer controls remain inside the viewport, accepts real focus/input, and verifies the enabled send button receives pointer input without submitting a task.
- **Keyboard entry:** from a fixture page input, Tab reaches the fixture iframe and then a control inside the visible in-page panel.
- **Disabled send:** the in-page send button is disabled for an empty draft, enabled for text, then disabled after clearing.
- **Classic scrollbar overlays:** an opt-in fixture removes Playwright's default hidden-scrollbar flag, requires a real 17px gutter, and verifies the viewport root, hovered tooltip, and mouse-selected toolbar against the viewport bounds.

The body-anchor watchdog now defers first mount to WXT `autoMount`, reuses the existing host after body replacement, and avoids appending under `<html>`. Unit tests cover mount-in-progress, late body availability, reattachment, and a document without a body. These checks complement the real-page E2E cases; they do not replace browser verification.

The viewport-sized `.wa-page-root` establishes layout containment so fixed descendants use its dimensions instead of a taller transformed body. The regression fixture exposed a 1027.4375px body against a 900px viewport: the mobile sheet previously placed its bottom at the body's bottom, clipping the composer. Narrow page controls intentionally retain 44px touch targets; the icon-only research button is checked at exactly 44px rather than against the desktop 32px limit. Each theme/width scenario reloads the fixture so desktop geometry is independent of earlier mobile resizing.

The attachment tray intentionally wraps complete chips into multiple rows and scrolls vertically when its bounded height is exceeded. `sidepanel-narrow.spec.ts` therefore checks for no horizontal overflow, a vertically scrollable tray, and that each chip can be brought fully into view; a one-row assertion was stale because it contradicted the existing tray CSS (`flex-wrap: wrap` and `overflow-y: auto`).

## Run the checks

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm --filter @web-assist/extension exec vitest run src/content/page-shell-anchor.test.ts src/features/chat/error-presentation.test.ts
pnpm --filter @web-assist/extension exec wxt build --mode development
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm --filter @web-assist/extension exec playwright test e2e/r2-coverage.spec.ts --workers=1 --reporter=line
```

The provider timeout waits for the real deadline. Preserve the test's timeout and avoid a shorter command-level timeout. Run browser checks only when the browser owner has released the browser and the current phase authorizes E2E.

## Remaining scope

- Preserve the 280px overflow assertion and its negative mutation check. The final active fixture and focused E2E passed.
- Keep the R11 hover assertion intact. The earlier target mismatch was caused by diagnostic tabs becoming active; current diagnostics read through the existing side-panel context.
- Native Chrome Side Panel passed on the final build: six categories, API search, advanced toggle, and persisted 95% preference after reopening.
- The Extension full suite now passes clean end to end: 335 files / 3915 tests, twice on 2026-11-12 after the `model-processing` deadline flake was fixed. The earlier 3897/3901 first-run record stays as history only.
- Historical light 480px send-x `387.41` is explained: it is a 220ms panel width transition intermediate (1/64 subpixel value `387.40625`, panel `476.40625px` instead of `480px`) and it reproduces verbatim with the old helper on dark-480. The settled `391` baseline check passes.
- Repository Biome is clean of errors: 340 errors / 262 warnings became 0 errors / 234 warnings with `pnpm check` exiting 0. Remaining warnings are structural (CSS specificity ordering, deliberate `!important` for host isolation, non-null assertions).
- Do not claim the complete Playwright suite or real LLM/OAuth paths passed; report those boundaries alongside the focused R2 results.
