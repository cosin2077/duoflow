# R2 coverage gaps — executable preparation

Prepared from HEAD `b594f43` in `/root/worktrees/r2-coverage-wip`. Initial verification evidence came from `b649edd`. This phase attributes and updates the untracked e2e spec; the real provider timeout scenario is intentionally long and is for Phase D. No browser was used in Phase C.

## (a) Timeout and retry

### Existing coverage and limits

- `apps/extension/e2e/callable-script.spec.ts:305-378`, test `cancels a cooperative callable on ${ending} without a late page write`: configures a callable with `timeoutMs: 300`, approves the call, checks the `call_script` record ends `failed`, waits beyond the script's delay, and verifies the late page write never happened. This is a deterministic callable timeout; it does not exercise a provider request timeout or the message retry affordance.
- `apps/extension/e2e/provider-stream-lifecycle.spec.ts:314-345`, test `settles and cancels an unfinished capped HTTP error without replaying or leaking headers`: exercises a real local provider HTTP error; asserts the run fails, the stream closes, request count stays one, no buffered `page_snapshot` is dispatched, and the fixture header secret is absent from stored messages. It intentionally does not retry.
- `apps/extension/src/features/chat/ChatShell.test.tsx:1283-1306`, test `offers retry, edit-resend, settings and details on the latest failure only`: verifies the latest failure exposes details/settings/retry/edit-resend and that retry invokes `onEdit` with the failed user's message. It is a component test, not a provider-backed browser flow.
- `apps/extension/e2e/r6-ui.spec.ts:243-324`, test `R6 compression persists summary metadata, shows progress/success and warns on short history`: drives a real local summary failure, clicks its `重试` button, then asserts successful compaction. This covers retry for compaction, not retrying a failed provider turn.
- Actual retry semantics: `apps/extension/src/features/chat/MessageList.tsx:769-785` wires an error's `重试` button to `onEdit(lastUserMessage, lastUserMessage.content)`. `apps/extension/src/app/PageAgentApp.tsx:5078-5085` implements that callback with `browserAgentSource.restart(..., { action: "edit", prompt: content })`. This is an immediate resend from history; it does not restore text into the composer. The initial assertion expecting the draft was wrong, not a product defect.
- Fixture support: `apps/extension/e2e/fixtures/provider-server.ts:154-162,1269-1293` allows deterministic `agentResponder` outcomes (`error`, `content`, tool call, or `hold`); `hold` writes optional progress and leaves the response open until the client closes it. `apps/extension/e2e/fixtures/extension.ts:319-335` configures a local provider.

### Still unproven

The in-page UI path from a failed provider turn through immediate retry and successful second response was not covered end-to-end. The existing provider fixture has no short configurable transport-timeout knob: `hold` stays open until cancellation. The updated spec uses its real held HTTP stream with the production stream-idle deadline; that verification takes about 180 seconds and is reserved for Phase D.

### Prepared minimal test

`r2-coverage-gaps.tmp.spec.ts` separates the existing callable timeout from the new HTTP stream timeout. The HTTP timeout case uses the existing `providerServer.agentResponder` `hold` response: its route sends HTTP 200, writes a partial SSE text event, and leaves the body open (`apps/extension/e2e/fixtures/provider-server.ts:1116-1121,1273-1286`). The production Agent's default stream-idle deadline is 180s (`packages/agent-core/src/agent/run-agent.ts:440-460`); timeout aborts the provider attempt (`:567-585`) and after partial output it does not retry (`:635-639`). The spec asserts visible timeout alert/retry action, failed run, one provider request, and server-observed response close. Source review found the generated `stream_idle` / `pre_output` / `response_start` messages were not matched by `presentError`, so they fell through to generic `请求失败`; the minimal classifier fix and three-message unit regression are included. No timeout duration is fabricated.

The retry case now follows the source behavior: after clicking retry it expects the original composer to remain empty, the second provider request to occur automatically, and the successful answer/run completion to appear.

Run only these tests:

```bash
cd /root/worktrees/integrate-r2-options/apps/extension
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 provider timeout"
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 retry"
```

## (b) Side-panel running-task view

### Existing coverage and limits

- `apps/extension/e2e/sidepanel-narrow.spec.ts:99-150`, test `native extension page keeps header, attachments, settings and tasks inside five narrow widths`: opens the Tasks view and checks the heading/viewport while it is empty.
- The same test at `apps/extension/e2e/sidepanel-narrow.spec.ts:200-220` starts a held provider run, verifies the progress text at conversation level, then stops it. It does not navigate to Tasks while that run is active.
- `apps/extension/e2e/page-shell.spec.ts:34-51`, test `returns from Side Panel settings to the conversation and keeps tasks reachable`: verifies navigation to an empty Tasks view and back to conversation.
- `apps/extension/src/app/SidePanelApp.test.tsx:150-194`, test `filters runs by clicking summary status chips and highlights '需确认'`, renders mock running/uncertain/completed runs and verifies filter behavior. `:196-243`, test `does not render full MessageList and provides all main operations`, renders a mock running task and verifies detail/open/focus/stop callbacks. These tests use mocked run sources.
- The UI exposes the real active list in `apps/extension/src/app/SidePanelApp.tsx:473-495,550-585`; a row renders status through `apps/extension/src/features/runs/RunList.tsx:63-96`.

### Still unproven

`waiting_model` is a legal active status, not a product failure: it is in `packages/contracts/src/runs.ts:66-77`, in the side-panel `RUNNING_STATUSES` set and filter at `apps/extension/src/app/SidePanelApp.tsx:56,251-259`, and maps to `运行中` in `apps/extension/src/features/runs/RunList.tsx:6-16`. The initial test stopped before opening the task view because its assertion only accepted the literal `running`. The updated spec accepts the observed `waiting_model` phase, then still navigates to the real task page and asserts the active run row/status.

### Prepared minimal test

The `R2 side panel exposes a real in-page run while it is running` case opens the local provider, holds a request from the in-page composer, opens `sidepanel.html` using the existing extension fixture, visits Tasks, selects the Running filter, and asserts the real run row and `运行中` status are visible.

```bash
cd /root/worktrees/integrate-r2-options/apps/extension
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 side panel"
```

## (c) Tab entering the in-page panel from outside the page UI

### Existing coverage and limits

- `apps/extension/e2e/page-shell.spec.ts:438-468`, test `skips CSS-collapsed controls when wrapping a page Dialog`: inserts visible/hidden controls inside a dialog, focuses the visible one, presses Tab, and verifies focus wraps back to it; this tests focus trapping inside a dialog, not entering the panel from page content.
- `apps/extension/e2e/page-shell.spec.ts:54-101`, test `injects one persistent page shell and registers the cross-origin frame executor`: checks page-shell injection, opening, reload persistence, and stale-frame rejection, without a keyboard entry sequence.
- `apps/extension/e2e/fixtures/provider-server.ts:772-775` serves the deterministic `/basic` page with an outside-page `E2E input` and iframe, suitable as a focus starting point.

### Still unproven

The first browser probe did not enter the panel within 12 Tab presses. Source attributes the reachability defect to placement: `apps/extension/entrypoints/content.content/index.ts:71-75` mounted the WXT shadow host as the last child of `<html>` (`anchor: "html"`), outside the page body's sequential focus order. `mount-page-shell.tsx:15-18` marks the WXT host and mounts React but sets no tabindex. WXT's `createIsolatedElement` creates a plain `div` host and open root without `tabindex` or `delegatesFocus` (`node_modules/.pnpm/@webext-core+isolated-element@3.0.0/node_modules/@webext-core/isolated-element/dist/index.mjs:50-62`); WXT's default append places it under the selected anchor (`node_modules/.pnpm/wxt@0.21.4_esbuild@0.28.2_rollup@4.62.4_typescript@7.0.2_vite@7.3.7_@types+node@26.4.0_jiti@2.7.0_tsx@4.23.13_yaml@2.9.1_goz3iw2rjdhu3hqientc5ox5ya/node_modules/wxt/dist/utils/content-script-ui/shared.mjs:27-41`). This is a page-panel keyboard access defect, not an invalid expectation. The minimal fix anchors to `body` and makes the shell watchdog reattach only into `body`; the sequential Tab assertion is updated to check the known order from the fixture input through its iframe to a focused control inside `.wa-page-panel`.

### Prepared minimal test

The `R2 keyboard` case focuses the fixture's `E2E input`, verifies the next Tab reaches the fixture iframe, then verifies the following Tab reaches a focusable control inside the visible `.wa-page-panel` shadow root. The implementation anchors the WXT host under body, makes watchdog reattachment body-only, and adds a unit test for anchor/reattach order; the real Tab behavior remains for Phase D.

```bash
cd /root/worktrees/integrate-r2-options/apps/extension
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 keyboard"
```

## (d) Disabled send in the in-page composer

### Existing coverage and limits

- `apps/extension/e2e/r9-sidepanel.spec.ts:46-107`, test `R9 single-row header, overflow navigation, history, dark mode and screenshots`: at lines 91-98 checks side-panel send is disabled on an empty draft, enabled with text, and disabled again after clearing; later lines 103-107 send a preset and observe the running stop button. It does not exercise the in-page surface.
- `apps/extension/e2e/r11-sidepanel-behavior.spec.ts:98-211`, test `R11 real stream keeps the queue toolbar stable, persists queue items, and stops`: checks a side-panel send button is disabled while running and empty, enables for a queued draft, then disables again after queuing. It is also side-panel only.

### Still unproven

The same empty/filled/cleared disabled-send state has not been asserted against the in-page panel's composer.

### Prepared minimal test

The `R2 disabled send` case opens the in-page composer, asserts send disabled when empty, enabled after entering a draft, and disabled again after clearing it. This follows the existing side-panel assertion pattern without substituting that surface for the page panel.

```bash
cd /root/worktrees/integrate-r2-options/apps/extension
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 disabled send"
```

## Full prepared spec command

```bash
cd /root/worktrees/integrate-r2-options/apps/extension
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts
```

## Phase D verification commands

The provider stream-idle timeout is the production 180-second default and this case sets a 240-second test timeout. Run sequentially with the single worker, preserving traces and screenshots outside the worktree:

```bash
cd /root/worktrees/r2-coverage-wip
pnpm install --frozen-lockfile
pnpm typecheck
cd apps/extension
pnpm exec vitest run src/content/page-shell-anchor.test.ts
pnpm exec wxt build --mode development
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --workers=1 --output=/root/worktrees/t98-shots/t112-D/test-results
```

The five e2e tests are not run during Phase C; the provider HTTP timeout test lasts until the real 180-second stream-idle deadline.

## t114 — body-anchor and run-identity hardening

Base: `8a3454be6ccc42f9b7c19a6a33a21cf2eebb07ff`. E2E remains for I2; this phase runs only typecheck and the focused Vitest.

### Body-anchor mount lifecycle

- The WXT shell uses one host node. The watchdog now skips while WXT `autoMount` owns a mount, while a mount callback is in progress, or while the host is connected. After an established mount is detached by a page body replacement, the watchdog reuses that same host under the new `body`.
- Unit coverage checks first-mount race suppression, host-connected/mount-in-progress suppression, late body availability, same-host reattachment, and a frameset-like document without a body.
- Frameset behavior: `pageShellReattachTarget(document)` returns `null` when there is no body. The watchdog waits and warns once for that unavailable period; it does not append under `documentElement` or throw. When a body becomes available, WXT `autoMount` retains first-mount ownership.
- I2 E2E asserts exactly one `[data-web-assist-root]` after initial open, reload/open, and `document.body` replacement.

### Side-panel task identity and held request

The test resolves the user prompt's conversation from `extension.messages()`, fetches real `run.list` snapshots, and requires exactly one active run for that conversation. It passes that run's ID through the real session-storage side-panel intent, then checks the selected row, running detail, title, and target URL. It also checks exactly one prompt row, `requestCount === 1`, and unchanged `streamCloses` while the detail is visible, proving the held provider response remains open. The normalized 20-character title remains a supplementary assertion.

### Hostile body-style fixture

`apps/extension/e2e/fixtures/pages/r2-body-style-anchor.html` applies `transform: translateZ(0)`, `filter: opacity(1)`, `contain: layout paint`, `body > *`, and `body > div` rules. The E2E checks the opened panel and host remain in the viewport, host reset styles survive, and the panel is not displaced or clipped by the transformed/contained body.

### I2 verification commands

Run the browser commands only in the parent-authorized I2 phase. The full spec includes the real 180-second HTTP stream timeout; do not wrap it in a short outer timeout.

```bash
cd /root/worktrees/t114-cov
pnpm install --frozen-lockfile
pnpm typecheck
cd apps/extension
pnpm exec vitest run src/content/page-shell-anchor.test.ts
pnpm exec wxt build --mode development
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 side panel exposes a real in-page run while it is running" --workers=1
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 page shell has one host after open, reload, and body replacement" --workers=1
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 page shell remains in view under host body and direct-child styles" --workers=1
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --workers=1 --output=/root/worktrees/t98-shots/t114-I2/test-results
```
