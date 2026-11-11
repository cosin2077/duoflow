# R2 coverage gaps — executable preparation

Prepared against `b649edd926388551f3f07459c1b777122a1e6a91` in `/root/worktrees/integrate-r2-options`. No browser was used and the prepared spec was not run. The only new files are this note and `apps/extension/e2e/r2-coverage-gaps.tmp.spec.ts`; both are untracked.

## (a) Timeout and retry

### Existing coverage and limits

- `apps/extension/e2e/callable-script.spec.ts:305-378`, test `cancels a cooperative callable on ${ending} without a late page write`: configures a callable with `timeoutMs: 300`, approves the call, checks the `call_script` record ends `failed`, waits beyond the script's delay, and verifies the late page write never happened. This is a deterministic callable timeout; it does not exercise a provider request timeout or the message retry affordance.
- `apps/extension/e2e/provider-stream-lifecycle.spec.ts:314-345`, test `settles and cancels an unfinished capped HTTP error without replaying or leaking headers`: exercises a real local provider HTTP error; asserts the run fails, the stream closes, request count stays one, no buffered `page_snapshot` is dispatched, and the fixture header secret is absent from stored messages. It intentionally does not retry.
- `apps/extension/src/features/chat/ChatShell.test.tsx:1283-1306`, test `offers retry, edit-resend, settings and details on the latest failure only`: verifies the latest failure exposes details/settings/retry/edit-resend and that retry invokes `onEdit` with the failed user's message. It is a component test, not a provider-backed browser flow.
- `apps/extension/e2e/r6-ui.spec.ts:243-324`, test `R6 compression persists summary metadata, shows progress/success and warns on short history`: drives a real local summary failure, clicks its `重试` button, then asserts successful compaction. This covers retry for compaction, not retrying a failed provider turn.
- Fixture support: `apps/extension/e2e/fixtures/provider-server.ts:154-162,1269-1293` allows deterministic `agentResponder` outcomes (`error`, `content`, tool call, or `hold`); `hold` writes optional progress and leaves the response open until the client closes it. `apps/extension/e2e/fixtures/extension.ts:319-335` configures a local provider.

### Still unproven

The in-page UI path from a failed provider turn to its retry action and successful manual resend is not covered end-to-end. The existing provider fixture has no short configurable transport-timeout knob: `hold` stays open until cancellation. The proposed spec pairs the existing deterministic callable timeout with a provider failure/retry flow; it does **not** claim to prove a timed-out provider HTTP request.

### Prepared minimal test

`r2-coverage-gaps.tmp.spec.ts` has two tests: `R2 timeout: cooperative callable times out without a late page write` reuses the current 300ms callable pattern and adds the visible completed follow-up; `R2 retry: provider failure retry restores the prompt and a manual resend succeeds` uses `agentResponder` to fail once, asserts retry restores the draft without sending, then manually resends and checks exactly two provider requests and completion.

Run only these tests:

```bash
cd /root/worktrees/integrate-r2-options/apps/extension
WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev pnpm exec playwright test e2e/r2-coverage-gaps.tmp.spec.ts --grep "R2 timeout"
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

No current e2e starts a real held in-page run and confirms that the side-panel Tasks view receives and displays that same run as active, with its running status.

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

There is no test that starts with focus on a normal document control outside `[data-web-assist-root]`, presses Tab through the page order, and proves focus enters the page Agent's shadow root.

### Prepared minimal test

The `R2 keyboard` case focuses the fixture's `E2E input`, presses Tab at most 12 times, and checks `host.shadowRoot.activeElement` after each keypress. It asserts that keyboard navigation reaches a real shadow-root control.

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

The spec is prepared only; none of these commands were executed in this phase.
