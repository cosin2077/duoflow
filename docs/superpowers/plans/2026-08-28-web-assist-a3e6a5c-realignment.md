# Web Assist 6ce2dc2 Realignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Revalidate complete parity against upstream revision `6ce2dc2`, add drift detection for UI and behavior tests, and align Server `0.7.0` with stronger Chrome-native boundaries.

**Architecture:** Extend the existing deterministic upstream audit instead of copying userscript code. Reproduce new Server behavior at the real HTTP boundary while keeping security logic inside the TypeScript Server's existing storage and fetch modules.

**Tech Stack:** pnpm, strict TypeScript, Node.js, WXT/Chrome MV3, React, Vitest, Node test runner, Biome, Playwright Chromium.

**Spec:** `docs/superpowers/specs/2026-08-28-web-assist-a3e6a5c-realignment-design.md`

## Global Constraints

- Default `<all_urls>` injection remains enabled.
- Do not add GM, `unsafeWindow`, migration compatibility or production dependencies on `archived/`.
- Do not commit, push, deploy or load the user's daily Chrome.
- Preserve `todo.md`, `archived/` and unrelated dirty worktree changes.
- Upstream Server failing its new security test is not permission to weaken the native Server.

---

### Task 1: Pin the complete upstream acceptance corpus

**Files:**
- Modify: `scripts/audit-upstream-alignment.mjs`
- Modify: `scripts/audit-upstream-alignment.test.mjs`

**Interfaces:**
- Extends `auditUpstreamFiles({ clientPath, serverPath, uiReferencePath?, behaviorTestsDirectory?, expected? })`.
- Adds `result.uiReference.sha256`, `result.behaviorTests.count`, and `result.behaviorTests.sha256` when the optional paths are supplied.

- [x] Add a fixture UI file and multiple behavior tests; assert a sorted path/content digest and file count.
- [x] Run `rtk node --test scripts/audit-upstream-alignment.test.mjs` and verify RED because the optional corpus inputs are ignored.
- [x] Implement deterministic SHA-256 manifests without reading unrelated upstream files.
- [x] Add expected-value checks for UI hash, test count and test-corpus hash.
- [x] Pin the current UI and 38-test corpus baseline in `UPSTREAM_BASELINE` and the CLI entrypoint: Server `0.7.0` / `91e410…`, corpus `dad329…`.
- [x] Re-run the script tests and `rtk pnpm audit:upstream` for GREEN.

### Task 2: Enforce the Server 0.7.0 security and fetch contract

**Files:**
- Modify: `apps/server/src/app.test.ts`
- Modify only if RED reveals a gap: `apps/server/src/app.ts`, `apps/server/src/config.ts`, `apps/server/src/storage.ts`, `apps/server/src/http-fetch.ts`, `apps/server/src/index.ts`

**Interfaces:**
- Uses the real HTTP API under `/remote/assist/api`.
- Preserves per-user `storagePaths`, `ServerHttpFetchService` and generic redacted error responses.

- [x] Add integration tests proving an auth configuration file under Server root cannot be reached through `/fs/read` or `/fs/write`.
- [x] Add integration tests proving Alice and Bob cannot observe each other's same-named files.
- [x] Assert successful and unauthorized JSON responses use `Cache-Control: no-store`.
- [x] Add route tests proving `/fetch` rejects loopback, localhost and `169.254.169.254`.
- [x] Add a log-capture test proving file bodies and configuration secrets are absent.
- [x] Add HTTP-fetch tests for exact byte truncation, public redirects, private redirect rejection, IPv6 global-unicast policy, absolute DNS/body deadline and the five-hop redirect ceiling.
- [x] Preserve DNS pinning and re-run URL/DNS/IP validation for every redirect target; do not delegate redirect following to `fetch`.
- [x] Run `rtk pnpm --filter @web-assist/server test` and verify the security contract.
- [x] Make the smallest owning-module fixes and rerun until GREEN.

### Task 3: Update alignment documentation

**Files:**
- Modify: `docs/superpowers/specs/2026-08-28-web-assist-0.23-complete-alignment-design.md`
- Modify: `docs/upstream-capability-matrix.md`
- Modify: `upgrade.md`

**Interfaces:**
- Records current revision provenance without hiding the upstream internal-version warning.
- Adds the new Server security contract as a verified native hardening row.

- [x] Replace stale baseline prose with revision `6ce2dc2` and independently pinned content hashes.
- [x] Record UI/test-corpus drift detection and the Server security boundaries.
- [x] Keep protected-page, source reconstruction and one-shot JavaScript rollback limits explicit.
- [x] Remove stale baseline statements from current alignment docs.

### Task 4: Revalidate behavior and UI

**Files:**
- Modify only files required by failures.

**Interfaces:**
- Produces current focused and full acceptance evidence.

- [x] Run focused Client-parity tests for clip rollback, stale conversations, Inline draft reopen, zero-size pointer fallback and notices.
- [x] Run `rtk pnpm typecheck`, `rtk pnpm check`, `rtk pnpm test`, `rtk pnpm build`, `rtk pnpm audit:repo`, and `rtk git diff --check`.
- [x] Run `rtk pnpm test:e2e` only in disposable headless Chromium.
- [x] Inspect desktop/narrow settings, page Agent, Inline, clips, translation and notification screenshots against both reference images.
- [x] Re-read Client, Server, UI and test-corpus hashes after all verification; restart Task 1 if any drift.

### Task 5: Final review and cleanup

**Files:**
- Modify only files required by review findings.

**Interfaces:**
- Produces separate Standards and Spec conclusions plus resource-cleanup evidence.

- [x] Review the complete implementation against `AGENTS.md`, this spec, the capability matrix and the smell baseline.
- [x] Resolve every Critical/High finding and rerun affected focused and aggregate gates.
- [x] Remove only test-created profiles, Native manifests, Server roots, processes, logs and ad hoc screenshots.
- [x] Confirm no test Chrome/provider/Server/Companion process or test port remains.
- [x] Record final hashes and working-tree status without committing or deleting user files.
