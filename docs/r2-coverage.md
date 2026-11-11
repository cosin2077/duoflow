# R2 coverage status

R2 remains incomplete. This file tracks the focused regression coverage currently included in `apps/extension/e2e/r2-coverage.spec.ts`; it is not an R2 completion claim. The full E2E run is reserved for an explicitly authorized browser phase.

## Covered paths

- **Provider stream timeout:** the local provider sends HTTP 200 with partial SSE, then holds the response open. The spec waits for the production 180-second stream-idle deadline, checks the run fails, the server observes the close, the prompt was requested once, and the alert offers a manual retry. The test has a 240-second budget; do not wrap it in a shorter outer timeout.
- **History retry:** `MessageList` passes the last user message to `PageAgentApp`, which restarts with the same prompt immediately. The provider fixture confirms a second request for that prompt, the composer stays empty, and the new run completes.
- **Side-panel running detail:** `waiting_model` is a legal active state. The test resolves the prompt's conversation and unique active run ID, opens the side-panel detail for that run, verifies its selected row and target URL, and confirms the held response remains open.
- **Page shell lifecycle and layout:** the shell stays singular across initial mount, reload, and `document.body` replacement. A separate fixture applies transforms, filter, containment and direct-child rules; the test checks host reset styles and panel bounds.
- **Keyboard entry:** from a fixture page input, Tab reaches the fixture iframe and then a control inside the visible in-page panel.
- **Disabled send:** the in-page send button is disabled for an empty draft, enabled for text, then disabled after clearing.

The body-anchor watchdog now defers first mount to WXT `autoMount`, reuses the existing host after body replacement, and avoids appending under `<html>`. Unit tests cover mount-in-progress, late body availability, reattachment, and a document without a body. These checks complement the real-page E2E cases; they do not replace browser verification.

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

- The side-panel settings redesign is deferred.
- The separate `feat/r2-research-menu-entry` branch contains the overflow entry and ChatShell-level research state; its inclusion is pending a scope decision.
- The light 480px settled send-x difference remains unexplained.
- Do not mark R2 complete until the deferred decisions and the remaining browser verification are resolved.
